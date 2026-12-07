import type { ManifoldToplevel, Manifold, CrossSection } from 'manifold-3d';
import type {
  BuildResult,
  CircleTextSettings,
  Contour,
  CoasterParams,
  LogoSettings,
  ModelPart,
  Vec2,
} from './types';

/** Доп. вход для сборки (контуры текста уже разложены по дуге в мм, y вверх). */
export interface BuildInput {
  /** Контуры первой нижней надписи (финальные XY, мм, центр = 0,0). */
  bottomTextContours?: Contour[];
  /** Контуры второй нижней надписи (финальные XY, мм, центр = 0,0). */
  bottomText2Contours?: Contour[];
}

/** Учёт WASM-объектов для последующего освобождения памяти. */
class Trash {
  private items: { delete(): void }[] = [];
  keep<T extends { delete(): void }>(x: T): T {
    this.items.push(x);
    return x;
  }
  dispose() {
    for (const i of this.items) {
      try {
        i.delete();
      } catch {
        /* уже удалён */
      }
    }
    this.items = [];
  }
}

const EPS = 0.05;
/** Ширина элемента (мм), ниже которой печать линии перестаёт быть надёжной. */
const THIN_LINE = 0.8;
/** Угол (°), с которого ребро считается острым при расчёте нормалей для рендера. */
const SHARP_EDGE = 30;

function meshToPart(m: Manifold, name: string, color: string): ModelPart {
  // Нормали считает manifold: рёбра острее SHARP_EDGE остаются резкими, круглые
  // поверхности — гладкими (three усреднил бы всё и замылил фаски и гравировку).
  const mesh = m.calculateNormals(0, SHARP_EDGE).getMesh();
  const numProp = mesh.numProp;
  const vp = mesh.vertProperties;
  const n = mesh.numVert;
  let positions: Float32Array;
  let normals: Float32Array | undefined;
  if (numProp === 3) {
    positions = new Float32Array(vp);
  } else {
    positions = new Float32Array(n * 3);
    normals = numProp >= 6 ? new Float32Array(n * 3) : undefined;
    for (let i = 0; i < n; i++) {
      positions[i * 3] = vp[i * numProp];
      positions[i * 3 + 1] = vp[i * numProp + 1];
      positions[i * 3 + 2] = vp[i * numProp + 2];
      if (normals) {
        normals[i * 3] = vp[i * numProp + 3];
        normals[i * 3 + 1] = vp[i * numProp + 4];
        normals[i * 3 + 2] = vp[i * numProp + 5];
      }
    }
  }
  const indices = new Uint32Array(mesh.triVerts);
  return { name, color, positions, indices, normals };
}

/** Фаска, реально построенная на кромке: заказанная, но не больше радиуса и толщины. */
function effectiveChamfer(R: number, t: number, chamfer: number): number {
  return Math.max(0, Math.min(chamfer, Math.min(R, t) - 0.2));
}

/** Профиль диска (revolve вокруг Y): x = радиус, y = высота. С верхней фаской. */
function diskProfile(R: number, t: number, chamfer: number): Vec2[] {
  const c = effectiveChamfer(R, t, chamfer);
  if (c <= 0) {
    return [
      [0, 0],
      [R, 0],
      [R, t],
      [0, t],
    ];
  }
  return [
    [0, 0],
    [R, 0],
    [R, t - c],
    [R - c, t],
    [0, t],
  ];
}

/** Масштаб логотипа: contain — по большей стороне; stretch — заполнить квадрат fitDiameter. */
function logoScale(logo: LogoSettings): Vec2 {
  const w = logo.srcWidth || 1;
  const h = logo.srcHeight || 1;
  if (logo.stretch) return [logo.fitDiameter / w, logo.fitDiameter / h];
  const s = logo.fitDiameter / Math.max(w, h);
  return [s, s];
}

/** Функция преобразования точки логотипа из координат SVG (y вниз) в XY мм (y вверх). */
function logoPointTransform(logo: LogoSettings): (p: Vec2) => Vec2 {
  const w = logo.srcWidth || 1;
  const h = logo.srcHeight || 1;
  const [scaleX, scaleY] = logoScale(logo);
  const cx = w / 2;
  const cy = h / 2;
  const rot = (logo.rotation * Math.PI) / 180;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  // Снизу рисунок зеркалим: смотрим на грань с обратной стороны.
  const sx = (logo.mirror ? -1 : 1) * (logo.side === 'bottom' ? -1 : 1);

  return ([x, y]: Vec2): Vec2 => {
    const px = (x - cx) * scaleX * sx; // центрируем, масштабируем, зеркало
    const py = -(y - cy) * scaleY; // SVG y-вниз → модель y-вверх
    const rx = px * cosR - py * sinR;
    const ry = px * sinR + py * cosR;
    return [rx + logo.offsetX, ry + logo.offsetY];
  };
}

/** Уже занятые области нижней грани: отверстия под ножки и контуры надписей. */
function bottomOccupied(
  wasm: ManifoldToplevel,
  trash: Trash,
  params: CoasterParams,
  input: BuildInput,
  segments: number
): CrossSection[] {
  const { CrossSection } = wasm;
  const out: CrossSection[] = [];
  const f = params.feet;
  if (f.enabled) {
    for (let i = 0; i < f.count; i++) {
      const a = ((f.angleOffset + (i * 360) / f.count) * Math.PI) / 180;
      const circle = CrossSection.circle(f.holeDiameter / 2, Math.max(24, segments / 4));
      out.push(trash.keep(circle.translate([(f.bcd / 2) * Math.cos(a), (f.bcd / 2) * Math.sin(a)])));
    }
  }
  const texts: [Contour[] | undefined, CircleTextSettings][] = [
    [input.bottomTextContours, params.bottomText],
    [input.bottomText2Contours, params.bottomText2],
  ];
  for (const [contours, settings] of texts) {
    if (settings.enabled && contours?.length) {
      out.push(trash.keep(new CrossSection(contours as Vec2[][], 'EvenOdd')));
    }
  }
  return out;
}

/** Главная сборка модели. wasm должен быть уже инициализирован (setup вызван). */
export function buildCoasterWith(
  wasm: ManifoldToplevel,
  params: CoasterParams,
  input: BuildInput = {}
): BuildResult {
  const { Manifold, CrossSection } = wasm;
  const trash = new Trash();
  const warnings: string[] = [];

  const R = params.diameter / 2;
  const t = params.thickness;
  const segments = Math.max(24, Math.round(params.segments));
  wasm.setCircularSegments(segments);

  try {
    // --- База (диск с верхней фаской) ---
    const profile = diskProfile(R, t, params.topChamfer);
    let base = trash.keep(Manifold.revolve(profile as Vec2[], segments));

    // --- Глухие отверстия под ножки ---
    if (params.feet.enabled && params.feet.count > 0) {
      const f = params.feet;
      const holeR = f.holeDiameter / 2;
      const ringR = f.bcd / 2;
      if (f.holeDepth >= t - 0.4) {
        warnings.push('Глубина отверстий под ножки близка к толщине — стенка тонкая.');
      }
      if (ringR + holeR > R - 0.8) {
        warnings.push('Отверстия под ножки выходят за край костера.');
      }
      const cutters: Manifold[] = [];
      for (let i = 0; i < f.count; i++) {
        const a = ((f.angleOffset + (i * 360) / f.count) * Math.PI) / 180;
        const cx = ringR * Math.cos(a);
        const cy = ringR * Math.sin(a);
        const hole = trash.keep(
          Manifold.cylinder(f.holeDepth + EPS, holeR, holeR, Math.max(24, segments / 4))
            .translate([cx, cy, -EPS])
        );
        cutters.push(hole);
      }
      if (cutters.length) {
        const allHoles = trash.keep(Manifold.union(cutters));
        base = trash.keep(base.subtract(allHoles));
      }
    }

    const parts: ModelPart[] = [];
    const hole = params.hangingHole;
    let holeCutter: Manifold | undefined;
    if (hole?.enabled) {
      const radius = hole.diameter / 2;
      const cylinder = trash.keep(Manifold.cylinder(3 * t, radius, radius, Math.max(32, Math.ceil(segments / 4))));
      holeCutter = trash.keep(cylinder.translate([0, R - radius - hole.edgeGap, -t]));
      base = trash.keep(base.subtract(holeCutter));
    }
    function addPart(solid: Manifold, name: string, color: string) {
      const cut = holeCutter ? trash.keep(solid.subtract(holeCutter)) : solid;
      if (!cut.isEmpty()) parts.push(meshToPart(cut, name, color));
    }

    // --- Обводка по периметру верхней грани (кольцо) ---
    // Сечение считаем до логотипов: по нему проверяем пересечение с логотипом сверху.
    const rim = params.rim;
    let rimCS: CrossSection | null = null;
    if (rim && rim.enabled && rim.width > 0) {
      const outerR = R - Math.max(0, rim.inset);
      const innerR = outerR - rim.width;
      if (innerR <= 0) {
        warnings.push('Обводка по периметру шире отступа от края — не построена.');
      } else {
        const flatR = R - effectiveChamfer(R, t, params.topChamfer);
        if (outerR > flatR + 1e-6) {
          warnings.push('Обводка заходит на фаску верхней кромки — увеличьте отступ от края.');
        }
        if (rim.width < THIN_LINE) {
          warnings.push(`Обводка по периметру тоньше ${THIN_LINE} мм — линия может не пропечататься.`);
        }
        const outer = trash.keep(CrossSection.circle(outerR, segments));
        const inner = trash.keep(CrossSection.circle(innerR, segments));
        rimCS = trash.keep(outer.subtract(inner));
      }
    }

    // --- Логотипы (свой SVG на каждой грани) ---
    const applyLogo = (logo: LogoSettings) => {
      const bottom = logo.side === 'bottom';
      const where = bottom ? 'снизу' : 'сверху';
      const depth = Math.min(logo.depth, t - 0.4);
      if (logo.depth >= t) {
        warnings.push(`Глубина логотипа ${where} больше толщины — уменьшена.`);
      }
      const grow = logo.grow ?? 0;
      if (logo.minStrokeWidth) {
        const [sx, sy] = logoScale(logo);
        const lineMm = logo.minStrokeWidth * Math.min(sx, sy) + grow;
        if (lineMm < THIN_LINE) {
          warnings.push(
            `Линии логотипа ${where} тоньше ${THIN_LINE} мм (${lineMm.toFixed(2)} мм) — увеличьте размер или «Утолщение».`
          );
        }
      }
      const clipR = R - 0.6;
      const clip = trash.keep(CrossSection.circle(clipR, segments));
      const tf = logoPointTransform(logo);

      // 2D cross-section для каждого включённого региона:
      // регион = объединение его фигур; каждая фигура — EvenOdd (внешний контур + дырки).
      const regionCS: { cs: CrossSection; color: string; name: string }[] = [];
      const activeRegions = logo.regions.filter((r) => r.enabled);
      for (const reg of activeRegions) {
        const shapeCS: CrossSection[] = [];
        for (const sh of reg.shapes) {
          if (!sh.outer.length) continue;
          const contours: Vec2[][] = [sh.outer.map(tf), ...sh.holes.map((h) => h.map(tf))];
          shapeCS.push(trash.keep(new CrossSection(contours, 'EvenOdd')));
        }
        if (!shapeCS.length) continue;
        let cs = trash.keep(CrossSection.union(shapeCS));
        if (grow) {
          const grown = trash.keep(cs.offset(grow / 2, 'Round', 2, Math.max(16, segments / 8)));
          cs = trash.keep(grown.simplify(0.002));
        }
        cs = trash.keep(cs.intersect(clip));
        if (cs.isEmpty()) continue;
        regionCS.push({ cs, color: reg.color, name: `logo_${bottom ? 'bottom' : 'top'}_${reg.label}` });
      }

      // Контур: вместо заливки — линия внутрь от края силуэта. Кольцо строим по
      // объединению регионов и режем им каждый регион, чтобы цвета сохранились.
      if (logo.outline && regionCS.length) {
        const w = Math.max(0.05, logo.outlineWidth ?? 1.5);
        if (w < THIN_LINE) {
          warnings.push(`Контур логотипа ${where} тоньше ${THIN_LINE} мм — линия может не пропечататься.`);
        }
        const silhouette = trash.keep(CrossSection.union(regionCS.map((r) => r.cs)));
        const inner = trash.keep(silhouette.offset(-w, 'Round', 2, Math.max(16, segments / 8)));
        const ring = trash.keep(silhouette.subtract(inner));
        const outlined = regionCS
          .map((r) => ({ ...r, cs: trash.keep(r.cs.intersect(ring)) }))
          .filter((r) => !r.cs.isEmpty());
        if (!outlined.length) {
          warnings.push(`Контур логотипа ${where} не построился — уменьшите толщину контура.`);
        }
        regionCS.length = 0;
        regionCS.push(...outlined);
      }

      if (regionCS.length) {
        // Полное «пятно» логотипа (для кармана inlay и для гравировки).
        const footprint = trash.keep(CrossSection.union(regionCS.map((r) => r.cs)));

        if (bottom) {
          const occupied = bottomOccupied(wasm, trash, params, input, segments);
          if (occupied.length) {
            const busy = trash.keep(CrossSection.union(occupied));
            if (!trash.keep(footprint.intersect(busy)).isEmpty()) {
              warnings.push('Логотип на нижней грани пересекается с ножками или надписью.');
            }
          }
        } else if (rimCS && !trash.keep(footprint.intersect(rimCS)).isEmpty()) {
          warnings.push('Логотип на верхней грани пересекается с обводкой по периметру.');
        }
        // z нижней границы выдавливания: карман/резак, заливка заподлицо, рельеф наружу.
        const pocketZ = bottom ? -EPS : t - depth;
        const flushZ = bottom ? 0 : t - depth;
        const embossZ = bottom ? -depth : t;

        // Композиция наложенных слоёв: верхний (нарисованный позже) выигрывает.
        // effective[i] = region[i] − объединение всех слоёв выше него.
        const n = regionCS.length;
        const effective: { cs: CrossSection; color: string; name: string }[] = [];
        for (let i = 0; i < n; i++) {
          let cs = regionCS[i].cs;
          if (i < n - 1) {
            const above = trash.keep(CrossSection.union(regionCS.slice(i + 1).map((r) => r.cs)));
            cs = trash.keep(regionCS[i].cs.subtract(above));
          }
          if (!cs.isEmpty()) effective.push({ cs, color: regionCS[i].color, name: regionCS[i].name });
        }

        if (logo.mode === 'inlay') {
          const pocket = trash.keep(footprint.extrude(depth + EPS).translate([0, 0, pocketZ]));
          base = trash.keep(base.subtract(pocket));
          for (const r of effective) {
            const solid = trash.keep(r.cs.extrude(depth).translate([0, 0, flushZ]));
            addPart(solid, r.name, r.color);
          }
        } else if (logo.mode === 'emboss') {
          for (const r of effective) {
            const solid = trash.keep(r.cs.extrude(depth).translate([0, 0, embossZ]));
            addPart(solid, r.name, r.color);
          }
        } else {
          // engrave — гравировка всего пятна логотипа, один цвет базы
          const cutter = trash.keep(footprint.extrude(depth + EPS).translate([0, 0, pocketZ]));
          base = trash.keep(base.subtract(cutter));
        }
      }
    };

    for (const logo of [params.logo, params.bottomLogo]) {
      if (logo && logo.regions.some((r) => r.enabled)) applyLogo(logo);
    }

    if (rimCS && rim) {
      const depth = Math.min(rim.depth, t - 0.4);
      if (rim.depth >= t) {
        warnings.push('Глубина обводки по периметру больше толщины — уменьшена.');
      }
      if (rim.mode === 'emboss') {
        const solid = trash.keep(rimCS.extrude(depth).translate([0, 0, t]));
        addPart(solid, 'rim', rim.color);
      } else {
        const pocket = trash.keep(rimCS.extrude(depth + EPS).translate([0, 0, t - depth]));
        base = trash.keep(base.subtract(pocket));
        if (rim.mode === 'inlay') {
          const solid = trash.keep(rimCS.extrude(depth).translate([0, 0, t - depth]));
          addPart(solid, 'rim', rim.color);
        }
      }
    }

    // --- Надписи по окружности (обе на нижней грани) ---
    const applyBottomText = (
      contours: Contour[] | undefined,
      settings: typeof params.bottomText,
      name: string
    ) => {
      if (!settings.enabled || !contours || !contours.length) return;
      const depth = Math.min(settings.depth, t - 0.4);
      const cs = trash.keep(new CrossSection(contours as Vec2[][], 'EvenOdd'));
      if (cs.isEmpty()) return;
      if (settings.mode === 'engrave') {
        const cutter = trash.keep(cs.extrude(depth + EPS).translate([0, 0, -EPS]));
        base = trash.keep(base.subtract(cutter));
      } else {
        // emboss — рельеф снизу (выступает вниз)
        const solid = trash.keep(cs.extrude(depth).translate([0, 0, -depth]));
        addPart(solid, name, settings.color);
      }
    };
    applyBottomText(input.bottomTextContours, params.bottomText, 'bottom_text');
    applyBottomText(input.bottomText2Contours, params.bottomText2, 'bottom_text2');

    // База — всегда первая часть
    const basePart = meshToPart(base, 'base', params.baseColor);
    const volume = base.volume();

    return {
      parts: [basePart, ...parts],
      volume,
      warnings,
    };
  } finally {
    trash.dispose();
  }
}
