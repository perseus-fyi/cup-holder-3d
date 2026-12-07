// Смоук-тест моделирования без браузера: геометрия строится во всех режимах,
// текст по дуге раскладывается, экспортеры дают валидные байты.
// Запуск: npm run smoke
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import Module from 'manifold-3d';
import { buildCoasterWith } from '../src/modeling.ts';
import { strokeToShapes } from '../src/stroke.ts';
import { registerFont, buildTextContours } from '../src/text.ts';
import { build3mf, buildBinaryStl } from '../src/exporters.ts';
import { defaultParams, type Contour } from '../src/types.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error('ASSERT: ' + msg);
}

async function run() {
  const wasm = await Module();
  wasm.setup();
  console.log('✓ manifold setup');

  const fontBuf = readFileSync(join(root, 'public/fonts/PTSans-Bold.ttf'));
  const ab = fontBuf.buffer.slice(fontBuf.byteOffset, fontBuf.byteOffset + fontBuf.byteLength) as ArrayBuffer;
  const fe = registerFont('test', 'test', ab);
  console.log('✓ font loaded, unitsPerEm =', fe.font.unitsPerEm);

  const textContours: Contour[] = buildTextContours(fe.font, {
    text: '2026',
    size: 6,
    radius: 38,
    centerAngleDeg: 270,
    letterSpacing: 0.5,
    flip: false,
  });
  assert(textContours.length > 0, 'есть контуры текста');
  console.log('✓ text contours:', textContours.length);

  {
    const ornament = defaultParams();
    ornament.feet.enabled = false;
    const disk = buildCoasterWith(wasm, ornament);
    ornament.hangingHole.enabled = true;
    const drilled = buildCoasterWith(wasm, ornament);
    const radius = ornament.hangingHole.diameter / 2;
    const expected = Math.PI * radius ** 2 * ornament.thickness;
    assert(Math.abs(disk.volume - drilled.volume - expected) < expected * 0.01, 'сквозное отверстие под подвес');
    ornament.logo = {
      regions: [{ id: 'dot', shapes: [{ outer: [[0, 0], [1, 0], [1, 1], [0, 1]], holes: [] }],
        color: '#ffffff', enabled: true, label: 'Точка' }],
      srcWidth: 1, srcHeight: 1, fitDiameter: 1, rotation: 0, offsetX: 0,
      offsetY: ornament.diameter / 2 - ornament.hangingHole.edgeGap - radius,
      mirror: false, mode: 'emboss', depth: 1,
    };
    ornament.bottomLogo = { ...ornament.logo, side: 'bottom' };
    assert(buildCoasterWith(wasm, ornament).parts.length === 1, 'обе стороны отверстия свободны от рельефа');
  }

  const params = defaultParams();
  params.logo = {
    regions: [
      {
        id: 'a',
        shapes: [
          {
            outer: [ [0, 0], [40, 0], [40, 40], [0, 40] ],
            holes: [ [ [10, 10], [30, 10], [30, 30], [10, 30] ] ], // дырка
          },
        ],
        color: '#ff0000',
        enabled: true,
        label: 'Цвет 1',
      },
      {
        id: 'b',
        shapes: [ { outer: [ [15, 15], [25, 15], [25, 25], [15, 25] ], holes: [] } ],
        color: '#00aa55',
        enabled: true,
        label: 'Цвет 2',
      },
    ],
    srcWidth: 40,
    srcHeight: 40,
    fitDiameter: 50,
    rotation: 0,
    offsetX: 0,
    offsetY: 0,
    mirror: false,
    mode: 'inlay',
    depth: 0.8,
  };

  for (const mode of ['inlay', 'emboss', 'engrave'] as const) {
    params.logo!.mode = mode;
    const res = buildCoasterWith(wasm, params, { bottomTextContours: textContours });
    const tris = res.parts.reduce((s, p) => s + p.indices.length / 3, 0);
    for (const p of res.parts) {
      assert(p.positions.length > 0 && p.indices.length > 0, `непустая часть ${p.name} (${mode})`);
    }
    assert(res.volume > 0, `объём > 0 (${mode})`);
    console.log(`✓ mode=${mode}: parts=${res.parts.length} tris=${tris} vol=${(res.volume / 1000).toFixed(1)}cm3 warns=${res.warnings.length}`);
  }

  // Логотип из обводки (SVG без заливки): контур-рамка + открытая ломаная
  {
    const frame = strokeToShapes(
      [ [0, 0], [40, 0], [40, 40], [0, 40], [0, 0] ],
      { width: 4, join: 'miter', cap: 'butt', miterLimit: 4 }
    );
    const line = strokeToShapes(
      [ [8, 20], [20, 8], [32, 20] ],
      { width: 3, join: 'round', cap: 'round', miterLimit: 4 }
    );
    assert(frame.length >= 8, 'у замкнутой обводки есть сегменты и стыки');
    assert(line.length >= 4, 'у открытой обводки есть сегменты, стык и колпачки');

    const pp = defaultParams();
    pp.logo = {
      regions: [
        { id: 's1', shapes: frame, color: '#2244ff', enabled: true, label: 'Цвет 1' },
        { id: 's2', shapes: line, color: '#ffaa00', enabled: true, label: 'Цвет 2' },
      ],
      srcWidth: 40,
      srcHeight: 40,
      minStrokeWidth: 3,
      fitDiameter: 50,
      rotation: 0,
      offsetX: 0,
      offsetY: 0,
      mirror: false,
      mode: 'inlay',
      depth: 0.8,
    };
    const res = buildCoasterWith(wasm, pp, {});
    assert(res.parts.length === 3, 'база + два цвета обводки');
    for (const p of res.parts) assert(p.indices.length > 0, `непустая часть ${p.name}`);
    console.log(`✓ stroke logo: shapes=${frame.length + line.length} parts=${res.parts.length}`);

    // Логотип на нижней грани: свой слот, зеркалится по X и уходит вниз от z = 0
    pp.bottomLogo = { ...structuredClone(pp.logo), side: 'bottom' };
    pp.logo = null;
    pp.feet.enabled = false;
    for (const mode of ['inlay', 'emboss', 'engrave'] as const) {
      pp.bottomLogo.mode = mode;
      const bottomRes = buildCoasterWith(wasm, pp, {});
      const logoParts = bottomRes.parts.filter((p) => p.name.startsWith('logo_'));
      for (const p of logoParts) {
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (let i = 2; i < p.positions.length; i += 3) {
          minZ = Math.min(minZ, p.positions[i]);
          maxZ = Math.max(maxZ, p.positions[i]);
        }
        assert(maxZ <= pp.thickness / 2, `логотип снизу: ${p.name} в нижней половине (maxZ=${maxZ})`);
        if (mode === 'emboss') assert(minZ < 0, 'рельеф снизу выступает ниже z=0');
      }
      assert(bottomRes.volume > 0, `объём > 0 (снизу, ${mode})`);
      console.log(`✓ логотип снизу mode=${mode}: parts=${bottomRes.parts.length}`);
    }

    // Пересечение с ножками — предупреждение
    pp.bottomLogo.mode = 'engrave';
    pp.feet.enabled = true;
    pp.feet.bcd = 20;
    pp.bottomLogo.fitDiameter = 60;
    const clash = buildCoasterWith(wasm, pp, {});
    assert(clash.warnings.some((w) => w.includes('пересекается')), 'предупреждение о пересечении снизу');
    console.log('✓ collision warning:', clash.warnings.find((w) => w.includes('пересекается')));
    pp.feet.enabled = false;

    // Два разных логотипа одновременно: свой сверху, свой снизу
    pp.logo = {
      regions: [{ id: 't1', shapes: line, color: '#00aa55', enabled: true, label: 'Цвет 1' }],
      srcWidth: 40,
      srcHeight: 40,
      fitDiameter: 40,
      rotation: 0,
      offsetX: 0,
      offsetY: 0,
      mirror: false,
      mode: 'emboss',
      side: 'top',
      depth: 0.8,
    };
    pp.bottomLogo.mode = 'emboss';
    pp.bottomLogo.fitDiameter = 50;
    const both = buildCoasterWith(wasm, pp, {});
    const names = both.parts.map((p) => p.name);
    assert(names.some((n) => n.startsWith('logo_top_')), 'есть части логотипа сверху');
    assert(names.some((n) => n.startsWith('logo_bottom_')), 'есть части логотипа снизу');
    console.log('✓ два логотипа:', names.join(', '));

    // Контур снизу: от заливки остаётся только обводка силуэта
    {
      const op = structuredClone(pp);
      op.logo = null;
      op.feet.enabled = false;
      op.bottomText.enabled = false;
      op.bottomText2.enabled = false;
      op.bottomLogo = {
        regions: [
          { id: 'o1', shapes: [{ outer: [[0, 0], [40, 0], [40, 40], [0, 40]], holes: [] }], color: '#2244ff', enabled: true, label: 'Цвет 1' },
        ],
        srcWidth: 40,
        srcHeight: 40,
        fitDiameter: 50,
        rotation: 0,
        offsetX: 0,
        offsetY: 0,
        mirror: false,
        mode: 'emboss',
        side: 'bottom',
        depth: 0.8,
      };
      const partVolume = (logoOutline: boolean, width = 1.5) => {
        op.bottomLogo!.outline = logoOutline;
        op.bottomLogo!.outlineWidth = width;
        const res = buildCoasterWith(wasm, op, {});
        const part = res.parts.find((p) => p.name.startsWith('logo_bottom_'));
        assert(part && part.indices.length > 0, `непустая часть логотипа (outline=${logoOutline})`);
        return { res, tris: part!.indices.length / 3 };
      };
      const filled = partVolume(false);
      const outlined = partVolume(true);
      // У квадрата 50×50 мм контур 1.5 мм — это рамка: площадь много меньше заливки,
      // а границ (и треугольников) больше.
      assert(outlined.tris > filled.tris, 'у контура больше граней, чем у сплошной заливки');

      // Гравировка контуром выбирает меньше материала, чем гравировка заливкой
      op.bottomLogo.mode = 'engrave';
      op.bottomLogo.outline = false;
      const volFill = buildCoasterWith(wasm, op, {}).volume;
      op.bottomLogo.outline = true;
      const volOutline = buildCoasterWith(wasm, op, {}).volume;
      assert(volOutline > volFill, 'контур выбирает меньше материала, чем заливка');
      console.log(
        `✓ контур снизу: трис ${filled.tris}→${outlined.tris}, объём гравировки ${volFill.toFixed(0)}→${volOutline.toFixed(0)} мм³`
      );

      // Слишком тонкий контур — предупреждение
      op.bottomLogo.outlineWidth = 0.5;
      const thinOutline = buildCoasterWith(wasm, op, {});
      assert(
        thinOutline.warnings.some((w) => w.includes('Контур логотипа снизу тоньше')),
        'предупреждение о тонком контуре'
      );

      // Контур толще половины фигуры — кольцо вырождается в сплошную заливку
      op.bottomLogo.outlineWidth = 40;
      const fat = buildCoasterWith(wasm, op, {});
      assert(fat.volume <= volFill + 1e-6, 'очень толстый контур не тоньше заливки');
      console.log('✓ контур: тонкая линия предупреждает, толстая вырождается в заливку');
    }

    // Тонкие линии на малом размере — предупреждение
    pp.logo = null;
    pp.bottomLogo.fitDiameter = 10;
    const thin = buildCoasterWith(wasm, pp, {});
    assert(thin.warnings.some((w) => w.includes('тоньше')), 'предупреждение о тонких линиях');
    console.log('✓ thin-line warning:', thin.warnings.find((w) => w.includes('тоньше')));

    // Утолщение линий: снимает предупреждение о тонких линиях
    pp.bottomLogo.grow = 0.6;
    const grown = buildCoasterWith(wasm, pp, {});
    assert(!grown.warnings.some((w) => w.includes('тоньше')), 'утолщение снимает предупреждение');

    // ...и расширяет вырезаемую гравировкой канавку
    pp.bottomLogo.mode = 'engrave';
    pp.bottomLogo.fitDiameter = 50;
    const volAt = (g: number) => {
      pp.bottomLogo!.grow = g;
      return buildCoasterWith(wasm, pp, {}).volume;
    };
    const [vMinus, v0, vPlus] = [volAt(-0.5), volAt(0), volAt(0.6)];
    assert(vPlus < v0 && v0 < vMinus, 'больше утолщение — больше выбрано материала');
    console.log(
      `✓ grow: гравировка при −0.5/0/+0.6 мм → объём ${vMinus.toFixed(0)}/${v0.toFixed(0)}/${vPlus.toFixed(0)} мм³`
    );
    pp.bottomLogo.grow = 0;
  }

  // Обводка по периметру верхней грани
  {
    const pp = defaultParams();
    pp.feet.enabled = false;
    pp.bottomText.enabled = false;
    const plain = buildCoasterWith(wasm, pp, {}).volume;

    pp.rim.enabled = true;
    pp.rim.mode = 'engrave';
    const engraved = buildCoasterWith(wasm, pp, {});
    assert(engraved.volume < plain, 'гравированная обводка выбирает материал');
    assert(!engraved.parts.some((p) => p.name === 'rim'), 'у гравировки нет отдельной части');

    for (const mode of ['inlay', 'emboss'] as const) {
      pp.rim.mode = mode;
      const res = buildCoasterWith(wasm, pp, {});
      const ring = res.parts.find((p) => p.name === 'rim');
      assert(ring && ring.indices.length > 0, `есть непустое кольцо обводки (${mode})`);
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 2; i < ring!.positions.length; i += 3) {
        minZ = Math.min(minZ, ring!.positions[i]);
        maxZ = Math.max(maxZ, ring!.positions[i]);
      }
      const top = pp.thickness;
      if (mode === 'inlay') {
        assert(Math.abs(maxZ - top) < 1e-3, 'заподлицо: верх кольца вровень с гранью');
        assert(minZ > top - pp.rim.depth - 1e-3, 'заподлицо: кольцо не глубже своей глубины');
      } else {
        assert(minZ >= top - 1e-3 && maxZ > top, 'рельеф: кольцо выступает над гранью');
      }
      console.log(`✓ обводка mode=${mode}: parts=${res.parts.length} z=[${minZ.toFixed(2)}, ${maxZ.toFixed(2)}]`);
    }

    // Заезд на фаску и слишком тонкая линия — предупреждения
    pp.rim.mode = 'engrave';
    pp.rim.inset = 0;
    const onChamfer = buildCoasterWith(wasm, pp, {});
    assert(onChamfer.warnings.some((w) => w.includes('фаску')), 'предупреждение о заезде на фаску');
    pp.rim.inset = 3;
    pp.rim.width = 0.5;
    const thinRim = buildCoasterWith(wasm, pp, {});
    assert(thinRim.warnings.some((w) => w.includes('Обводка по периметру тоньше')), 'предупреждение о тонкой обводке');
    pp.rim.width = 2;

    // Пересечение обводки с логотипом сверху
    pp.logo = {
      regions: [{ id: 'r1', shapes: [{ outer: [[0, 0], [40, 0], [40, 40], [0, 40]], holes: [] }], color: '#2244ff', enabled: true, label: 'Цвет 1' }],
      srcWidth: 40,
      srcHeight: 40,
      fitDiameter: pp.diameter - 2,
      rotation: 0,
      offsetX: 0,
      offsetY: 0,
      mirror: false,
      mode: 'engrave',
      side: 'top',
      depth: 0.8,
    };
    const clashRim = buildCoasterWith(wasm, pp, {});
    assert(
      clashRim.warnings.some((w) => w.includes('пересекается с обводкой')),
      'предупреждение о пересечении логотипа с обводкой'
    );
    console.log('✓ rim warnings:', clashRim.warnings.find((w) => w.includes('пересекается с обводкой')));
  }

  // Проверка предупреждений: слишком глубокие ножки
  {
    const pp = defaultParams();
    pp.feet.holeDepth = pp.thickness; // насквозь
    const res = buildCoasterWith(wasm, pp, {});
    assert(res.warnings.length > 0, 'предупреждение о тонкой стенке');
    console.log('✓ warnings triggered:', res.warnings.length);
  }

  // Экспорт
  params.logo!.mode = 'inlay';
  const res = buildCoasterWith(wasm, params, { bottomTextContours: textContours });
  const stl = buildBinaryStl(res.parts);
  const mf = build3mf(res.parts);
  assert(stl.byteLength === 84 + (res.parts.reduce((s, p) => s + p.indices.length / 3, 0)) * 50, 'размер STL соответствует заголовку');
  assert(mf.byteLength > 1000, '3MF непустой');
  const out = tmpdir();
  writeFileSync(join(out, 'coaster-smoke.stl'), stl);
  writeFileSync(join(out, 'coaster-smoke.3mf'), mf);
  console.log(`✓ exports: STL=${stl.byteLength}B 3MF=${mf.byteLength}B → ${out}`);

  console.log('\nALL OK');
}

run().catch((e) => {
  console.error('SMOKE FAILED:', e);
  process.exit(1);
});
