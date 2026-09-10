import type { Contour, LogoShape, Vec2 } from './types';

/** Параметры обводки SVG (толщина — в единицах исходного SVG). */
export interface StrokeStyle {
  width: number;
  join: 'miter' | 'round' | 'bevel';
  cap: 'butt' | 'round' | 'square';
  miterLimit: number;
}

const ROUND_SEGMENTS = 16;
/** Синус угла поворота, ниже которого стык не строим: зазор тоньше точности печати. */
const MIN_TURN = 0.02;

/**
 * Переводит обводку ломаной в набор заливаемых фигур: прямоугольник на каждый
 * сегмент плюс стыки и колпачки. Фигуры намеренно перекрываются — итоговый
 * контур получается их объединением (регион логотипа собирается через
 * CrossSection.union), что снимает вопрос самопересечений.
 */
export function strokeToShapes(points: Vec2[], style: StrokeStyle): LogoShape[] {
  const h = style.width / 2;
  if (!(h > 0)) return [];
  const eps = Math.max(h * 1e-3, 1e-9);
  const pts = dedupe(points, eps);
  if (!pts.length) return [];

  const shapes: LogoShape[] = [];
  const push = (c: Contour) => {
    if (c.length >= 3) shapes.push({ outer: c, holes: [] });
  };

  let closed = false;
  if (pts.length > 2 && near(pts[0], pts[pts.length - 1], eps)) {
    pts.pop();
    closed = true;
  }

  const n = pts.length;
  if (n < 2) {
    // Вырожденный подпуть: по спецификации рисуется только колпачком.
    const [x, y] = pts[0];
    if (style.cap === 'round') push(circle(pts[0], h));
    else if (style.cap === 'square') {
      push([[x - h, y - h], [x + h, y - h], [x + h, y + h], [x - h, y + h]]);
    }
    return shapes;
  }

  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const d = direction(a, b);
    if (d) push(band(a, b, d, h));
  }

  const firstJoin = closed ? 0 : 1;
  const lastJoin = closed ? n - 1 : n - 2;
  for (let i = firstJoin; i <= lastJoin; i++) {
    const v = pts[i];
    const d0 = direction(pts[(i - 1 + n) % n], v);
    const d1 = direction(v, pts[(i + 1) % n]);
    if (!d0 || !d1) continue;

    const cross = d0[0] * d1[1] - d0[1] * d1[0];
    if (Math.abs(cross) < MIN_TURN) {
      // Разворот на 180°: сегменты стыкуются остриём, дыру закрывает только круг.
      if (d0[0] * d1[0] + d0[1] * d1[1] < 0) push(circle(v, h));
      continue;
    }
    if (style.join === 'round') {
      push(circle(v, h));
      continue;
    }
    // Внешняя сторона поворота — та, с которой сегменты расходятся.
    const s = cross > 0 ? -h : h;
    const a: Vec2 = [v[0] - d0[1] * s, v[1] + d0[0] * s];
    const b: Vec2 = [v[0] - d1[1] * s, v[1] + d1[0] * s];
    const m = style.join === 'miter' ? miterPoint(v, a, b, h, style.miterLimit) : null;
    push(m ? [v, a, m, b] : [v, a, b]);
  }

  if (!closed) {
    addCap(pts[0], direction(pts[1], pts[0]));
    addCap(pts[n - 1], direction(pts[n - 2], pts[n - 1]));
  }

  return shapes;

  function addCap(p: Vec2, out: Vec2 | null) {
    if (style.cap === 'round') push(circle(p, h));
    else if (style.cap === 'square' && out) {
      push(band(p, [p[0] + out[0] * h, p[1] + out[1] * h], out, h));
    }
  }
}

/** Точка острого стыка или null, если он длиннее miter-limit (тогда — фаска). */
function miterPoint(v: Vec2, a: Vec2, b: Vec2, h: number, limit: number): Vec2 | null {
  const bx = a[0] + b[0] - 2 * v[0];
  const by = a[1] + b[1] - 2 * v[1];
  const len = Math.hypot(bx, by);
  if (len < 1e-12) return null;
  const dirX = bx / len;
  const dirY = by / len;
  const cosHalf = ((a[0] - v[0]) * dirX + (a[1] - v[1]) * dirY) / h;
  if (cosHalf < 1e-6 || 1 / cosHalf > limit) return null;
  const miter = h / cosHalf;
  return [v[0] + dirX * miter, v[1] + dirY * miter];
}

/** Прямоугольник шириной 2h вдоль отрезка a→b с единичным направлением d. */
function band(a: Vec2, b: Vec2, d: Vec2, h: number): Contour {
  const nx = -d[1] * h;
  const ny = d[0] * h;
  return [
    [a[0] - nx, a[1] - ny],
    [b[0] - nx, b[1] - ny],
    [b[0] + nx, b[1] + ny],
    [a[0] + nx, a[1] + ny],
  ];
}

function circle(c: Vec2, r: number): Contour {
  const out: Contour = [];
  for (let i = 0; i < ROUND_SEGMENTS; i++) {
    const a = (i / ROUND_SEGMENTS) * Math.PI * 2;
    out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
  return out;
}

function direction(a: Vec2, b: Vec2): Vec2 | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-12) return null;
  return [dx / len, dy / len];
}

function near(a: Vec2, b: Vec2, eps: number): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= eps;
}

function dedupe(points: Vec2[], eps: number): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || !near(p, last, eps)) out.push([p[0], p[1]]);
  }
  return out;
}
