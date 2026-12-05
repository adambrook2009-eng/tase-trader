/**
 * Chart drawings: model + persistence. Anchors are stored in chart time (Israel wall-clock seconds)
 * and ILS prices, so drawings survive timeframe and price-unit changes.
 */
export type DrawTool = 'trend' | 'ray' | 'extended' | 'hline' | 'vline' | 'rect' | 'fib' | 'measure' | 'text' | 'brush';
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

export const TOOLS: { id: ToolId; icon: string; label: string }[] = [
  { id: 'cursor', icon: '↖', label: 'Cursor — select, move, delete (Del)' },
  { id: 'trend', icon: '╱', label: 'Trend line' },
  { id: 'ray', icon: '↗', label: 'Ray' },
  { id: 'extended', icon: '⟷', label: 'Extended line' },
  { id: 'hline', icon: '―', label: 'Horizontal line (price level)' },
  { id: 'vline', icon: '│', label: 'Vertical line' },
  { id: 'rect', icon: '▭', label: 'Rectangle' },
  { id: 'fib', icon: 'φ', label: 'Fibonacci retracement' },
  { id: 'measure', icon: '⇕', label: 'Measure (price change, %, bars)' },
  { id: 'text', icon: 'T', label: 'Text note' },
  { id: 'brush', icon: '✎', label: 'Brush (free drawing)' },
];

/** Number of clicks a tool needs (brush = drag) */
export const POINTS_NEEDED: Record<DrawTool, number> = {
  trend: 2,
  ray: 2,
  extended: 2,
  hline: 1,
  vline: 1,
  rect: 2,
  fib: 2,
  measure: 2,
  text: 1,
  brush: 0,
};

export const COLORS = ['#60a5fa', '#f59e0b', '#22c55e', '#ef4444', '#a78bfa', '#e5e7eb'];
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

const key = (symbol: string) => `tase-drawings:${symbol}`;

export function loadDrawings(symbol: string): Drawing[] {
  try {
    const raw = localStorage.getItem(key(symbol));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as Drawing[]) : [];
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

/** Extend the segment p→q to the edges of [0,w]×[0,h]: one side (ray) or both (extended). */
export function extendLine(p: { x: number; y: number }, q: { x: number; y: number }, w: number, h: number, both: boolean) {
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
