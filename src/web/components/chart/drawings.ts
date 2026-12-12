/**
 * Chart drawings: model + persistence. Anchors are stored in chart time (Israel wall-clock seconds)
 * and ILS prices, so drawings survive timeframe and price-unit changes.
 */
export type DrawTool = 'trend' | 'ray' | 'extended' | 'arrow' | 'hline' | 'hray' | 'vline' | 'rect' | 'fib' | 'measure' | 'text' | 'brush';
export type ToolId = 'cursor' | DrawTool;

export interface Anchor {
  time: number;
  price: number;
}

export interface Drawing {
  id: string;
  tool: DrawTool;
  points: Anchor[];
  color: string;
  width: number;
  text?: string;
}

export const TOOLS: { id: ToolId; icon: string; label: string; group: number }[] = [
  { id: 'cursor', icon: '↖', label: 'Cursor — select, move, delete (Del)', group: 0 },
  { id: 'trend', icon: '╱', label: 'Trend line (hold Shift for horizontal)', group: 1 },
  { id: 'ray', icon: '↗', label: 'Ray', group: 1 },
  { id: 'extended', icon: '⟷', label: 'Extended line', group: 1 },
  { id: 'arrow', icon: '➚', label: 'Arrow', group: 1 },
  { id: 'hline', icon: '―', label: 'Horizontal line (price level)', group: 2 },
  { id: 'hray', icon: '⊢', label: 'Horizontal ray', group: 2 },
  { id: 'vline', icon: '│', label: 'Vertical line', group: 2 },
  { id: 'rect', icon: '▭', label: 'Rectangle', group: 3 },
  { id: 'fib', icon: 'φ', label: 'Fibonacci retracement', group: 3 },
  { id: 'measure', icon: '⇕', label: 'Measure (price change, %, bars, time)', group: 3 },
  { id: 'text', icon: 'T', label: 'Text note', group: 4 },
  { id: 'brush', icon: '✎', label: 'Brush (free drawing)', group: 4 },
];

/** Number of points a tool needs (brush = drag) */
export const POINTS_NEEDED: Record<DrawTool, number> = {
  trend: 2,
  ray: 2,
  extended: 2,
  arrow: 2,
  hline: 1,
  hray: 1,
  vline: 1,
  rect: 2,
  fib: 2,
  measure: 2,
  text: 1,
  brush: 0,
};

export const COLORS = ['#3b82f6', '#f59e0b', '#22c55e', '#ef4444', '#a78bfa', '#e5e7eb'];
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export const FIB_COLORS = ['#94a3b8', '#ef4444', '#f59e0b', '#22c55e', '#14b8a6', '#3b82f6', '#94a3b8'];

const key = (symbol: string) => `tase-drawings:${symbol}`;

export function loadDrawings(symbol: string): Drawing[] {
  try {
    const raw = localStorage.getItem(key(symbol));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as Drawing[]).filter((d) => d && Array.isArray(d.points) && d.points.length > 0) : [];
  } catch {
    return [];
  }
}

export function saveDrawings(symbol: string, drawings: Drawing[]): void {
  try {
    if (drawings.length) localStorage.setItem(key(symbol), JSON.stringify(drawings));
    else localStorage.removeItem(key(symbol));
  } catch {
    /* storage unavailable (private mode) — drawings live for this session only */
  }
}

let seq = 0;
export const newId = () => `d${Date.now().toString(36)}${(++seq).toString(36)}`;

export interface XY {
  x: number;
  y: number;
}

/** Extend the segment p→q to the edges of [0,w]×[0,h]: one side (ray) or both (extended). */
export function extendLine(p: XY, q: XY, w: number, h: number, both: boolean) {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return { a: p, b: q };
  const big = (w + h) * 4;
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  return {
    a: both ? { x: p.x - ux * big, y: p.y - uy * big } : p,
    b: { x: q.x + ux * big, y: q.y + uy * big },
  };
}

/** Distance from point p to segment a–b */
export function distToSegment(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Fibonacci level price: level 0 at the second point, 1 at the first (as drawn from swing to swing). */
export const fibPrice = (p0: number, p1: number, level: number) => p1 + (p0 - p1) * level;
