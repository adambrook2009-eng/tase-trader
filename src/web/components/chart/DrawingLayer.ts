/**
 * Drawings rendered INSIDE the chart (lightweight-charts series primitive), so they move with the
 * chart on every frame — pan, zoom, price-scale drag and autoscale — with crisp device-pixel lines,
 * price/time axis labels and hover/selection feedback. Also owns hit testing for the interaction code.
 */
import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import { distToSegment, extendLine, FIB_COLORS, FIB_LEVELS, fibPrice, type Anchor, type Drawing, type XY } from './drawings';

type Target = Parameters<IPrimitivePaneRenderer['draw']>[0];

/** Coordinate conversion provided by the chart component (media / CSS pixels). */
export interface Geo {
  timeToX(time: number): number | null;
  priceToY(price: number): number | null;
  fmtPrice(price: number): string;
  fmtPriceDelta(delta: number): string;
  fmtTime(time: number): string;
  /** Fractional bar index of a time (for bar counts) */
  barIndex(time: number): number | null;
}

export interface LayerState {
  drawings: Drawing[];
  draft: Drawing | null;
  selected: string | null;
  hovered: string | null;
  hidden: boolean;
  /** Snapped cursor position while a drawing tool is active (magnet feedback) */
  snap: XY | null;
  /** Cursor mode: the library shows move/grab cursors over drawings */
  interactive: boolean;
}

export interface Hit {
  id: string;
  /** Index of the grabbed point, or null for the whole shape */
  handle: number | null;
  dist: number;
}

const UP = '#22c55e';
const DOWN = '#ef4444';
const FONT = 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const HANDLE_R = 5;
const HIT_TOL = 6;

function textColorOn(bg: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(bg);
  if (!m) return '#fff';
  const n = parseInt(m[1]!, 16);
  const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 160 ? '#0b0f17' : '#fff';
}

function alpha(hex: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1]!, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Drawing in bitmap space with media-pixel inputs; axis-aligned lines are pixel-snapped. */
class Pen {
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly h: number,
    readonly v: number,
  ) {}
  lw(w: number) {
    return Math.max(1, Math.round(w * this.h));
  }
  private crisp(p: number, lw: number) {
    return Math.round(p) + (lw % 2 ? 0.5 : 0);
  }
  line(a: XY, b: XY, color: string, w: number, dash: number[] = []) {
    const c = this.ctx;
    const lw = this.lw(w);
    let ax = a.x * this.h;
    let ay = a.y * this.v;
    let bx = b.x * this.h;
    let by = b.y * this.v;
    if (Math.abs(ay - by) < 0.01) ay = by = this.crisp(ay, lw);
    if (Math.abs(ax - bx) < 0.01) ax = bx = this.crisp(ax, lw);
    c.beginPath();
    c.lineWidth = lw;
    c.strokeStyle = color;
    c.lineCap = 'round';
    c.setLineDash(dash.map((s) => s * this.h));
    c.moveTo(ax, ay);
    c.lineTo(bx, by);
    c.stroke();
    c.setLineDash([]);
  }
  rect(x: number, y: number, w: number, hgt: number, stroke: string | null, fill: string | null, lineW = 1) {
    const c = this.ctx;
    const lw = this.lw(lineW);
    const x0 = this.crisp(x * this.h, lw);
    const y0 = this.crisp(y * this.v, lw);
    const x1 = this.crisp((x + w) * this.h, lw);
    const y1 = this.crisp((y + hgt) * this.v, lw);
    if (fill) {
      c.fillStyle = fill;
      c.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    if (stroke) {
      c.lineWidth = lw;
      c.strokeStyle = stroke;
      c.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }
  }
  circle(p: XY, r: number, fill: string, stroke: string, lineW = 1.5) {
    const c = this.ctx;
    c.beginPath();
    c.arc(p.x * this.h, p.y * this.v, r * this.h, 0, Math.PI * 2);
    c.fillStyle = fill;
    c.fill();
    c.lineWidth = lineW * this.h;
    c.strokeStyle = stroke;
    c.stroke();
  }
  arrowHead(from: XY, to: XY, color: string, size: number) {
    const ang = Math.atan2(to.y - from.y, to.x - from.x);
    const c = this.ctx;
    const s = size * this.h;
    const tx = to.x * this.h;
    const ty = to.y * this.v;
    c.beginPath();
    c.moveTo(tx, ty);
    c.lineTo(tx - s * Math.cos(ang - 0.45), ty - s * Math.sin(ang - 0.45));
    c.lineTo(tx - s * Math.cos(ang + 0.45), ty - s * Math.sin(ang + 0.45));
    c.closePath();
    c.fillStyle = color;
    c.fill();
  }
  /** Smooth stroke through points (quadratic curves via midpoints) */
  smooth(points: XY[], color: string, w: number) {
    if (points.length < 2) return;
    const c = this.ctx;
    c.beginPath();
    c.lineWidth = this.lw(w);
    c.strokeStyle = color;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    const P = points.map((p) => ({ x: p.x * this.h, y: p.y * this.v }));
    c.moveTo(P[0]!.x, P[0]!.y);
    for (let i = 1; i < P.length - 1; i++) {
      const mx = (P[i]!.x + P[i + 1]!.x) / 2;
      const my = (P[i]!.y + P[i + 1]!.y) / 2;
      c.quadraticCurveTo(P[i]!.x, P[i]!.y, mx, my);
    }
    c.lineTo(P[P.length - 1]!.x, P[P.length - 1]!.y);
    c.stroke();
  }
  font(size: number, weight = 500) {
    this.ctx.font = `${weight} ${Math.round(size * this.v)}px ${FONT}`;
  }
  textWidth(t: string) {
    return this.ctx.measureText(t).width / this.h;
  }
  text(t: string, x: number, y: number, color: string, align: CanvasTextAlign = 'left', halo = true) {
    const c = this.ctx;
    c.textAlign = align;
    c.textBaseline = 'middle';
    if (halo) {
      c.lineWidth = 3 * this.h;
      c.strokeStyle = 'rgba(15,21,34,0.85)';
      c.lineJoin = 'round';
      c.strokeText(t, x * this.h, y * this.v);
    }
    c.fillStyle = color;
    c.fillText(t, x * this.h, y * this.v);
  }
  /** Rounded label box centred at (cx, cy) with one or more lines */
  label(lines: string[], cx: number, cy: number, bg: string, fg: string, size = 12) {
    const c = this.ctx;
    this.font(size, 600);
    const pad = 7;
    const lh = size + 4;
    const w = Math.max(...lines.map((l) => this.textWidth(l))) + pad * 2;
    const hgt = lines.length * lh + pad;
    const x = cx - w / 2;
    const y = cy - hgt / 2;
    c.beginPath();
    c.roundRect(x * this.h, y * this.v, w * this.h, hgt * this.v, 4 * this.h);
    c.fillStyle = bg;
    c.fill();
    lines.forEach((l, i) => this.text(l, cx, y + pad / 2 + lh * (i + 0.5), fg, 'center', false));
    return { x, y, w, h: hgt };
  }
}

class AxisLabel implements ISeriesPrimitiveAxisView {
  constructor(
    private readonly pos: () => number | null,
    private readonly txt: () => string,
    private readonly color: string,
  ) {}
  coordinate() {
    return this.pos() ?? -1000;
  }
  text() {
    return this.txt();
  }
  textColor() {
    return textColorOn(this.color);
  }
  backColor() {
    return this.color;
  }
  visible() {
    return this.pos() !== null;
  }
  tickVisible() {
    return true;
  }
}

export class DrawingLayer implements ISeriesPrimitive<Time> {
  private requestUpdate: (() => void) | null = null;
  private geo: Geo | null = null;
  private size = { w: 0, h: 0 };
  state: LayerState = { drawings: [], draft: null, selected: null, hovered: null, hidden: false, snap: null, interactive: true };
  private priceViews: AxisLabel[] = [];
  private timeViews: AxisLabel[] = [];
  private readonly view: IPrimitivePaneView;

  constructor() {
    const renderer: IPrimitivePaneRenderer = { draw: (t) => this.draw(t) };
    this.view = { renderer: () => renderer, zOrder: () => 'top' };
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.requestUpdate = p.requestUpdate;
  }
  detached() {
    this.requestUpdate = null;
  }

  setGeo(geo: Geo) {
    this.geo = geo;
    this.rebuildAxisViews();
    this.requestUpdate?.();
  }

  set(patch: Partial<LayerState>) {
    const prev = this.state;
    this.state = { ...prev, ...patch };
    if (patch.drawings !== undefined || patch.selected !== undefined || patch.draft !== undefined || patch.hidden !== undefined) this.rebuildAxisViews();
    this.requestUpdate?.();
  }

  paneViews() {
    return [this.view];
  }
  priceAxisViews() {
    return this.priceViews;
  }
  timeAxisViews() {
    return this.timeViews;
  }

  /** Library hit test: gives move / grab cursors over drawings in cursor mode */
  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    if (!this.state.interactive) return null;
    const h = this.hit({ x, y });
    if (!h) return null;
    return { externalId: h.id, zOrder: 'top', cursorStyle: h.handle !== null ? 'grab' : 'move', distance: h.dist, hitTestPriority: h.handle !== null ? 2 : 1 };
  }

  private visibleDrawings(): Drawing[] {
    const s = this.state;
    if (!s.hidden) return s.drawings;
    return s.drawings.filter((d) => d.id === s.selected);
  }

  private rebuildAxisViews() {
    const g = this.geo;
    const s = this.state;
    const pv: AxisLabel[] = [];
    const tv: AxisLabel[] = [];
    if (g) {
      const focus = [s.draft, s.drawings.find((d) => d.id === s.selected)].filter((d): d is Drawing => !!d);
      const addPrice = (a: Anchor, color: string) =>
        pv.push(new AxisLabel(() => g.priceToY(a.price), () => g.fmtPrice(a.price), color));
      const addTime = (a: Anchor, color: string) => tv.push(new AxisLabel(() => g.timeToX(a.time), () => g.fmtTime(a.time), color));
      for (const d of this.visibleDrawings()) {
        if (d.tool === 'hline' || d.tool === 'hray') addPrice(d.points[0]!, d.color);
        if (d.tool === 'vline') addTime(d.points[0]!, d.color);
      }
      for (const d of focus) {
        if (d.tool === 'brush' || d.tool === 'text') continue;
        for (const a of d.points) {
          if (d.tool !== 'hline' && d.tool !== 'hray' && d.tool !== 'vline') addPrice(a, d.color);
          if (d.tool !== 'hline' && d.tool !== 'vline') addTime(a, d.color);
        }
      }
    }
    this.priceViews = pv;
    this.timeViews = tv;
  }

  // ── Geometry ───────────────────────────────────────────────────────────
  private screen(d: Drawing): XY[] | null {
    const g = this.geo;
    if (!g) return null;
    const out: XY[] = [];
    for (const a of d.points) {
      const x = g.timeToX(a.time);
      const y = g.priceToY(a.price);
      if (x === null || y === null) return null;
      out.push({ x, y });
    }
    return out;
  }

  private textBox(d: Drawing, p: XY) {
    const w = Math.max(20, (d.text?.length ?? 1) * 8.2);
    return { x: p.x - 2, y: p.y - 11, w: w + 4, h: 22 };
  }

  /** Top-most drawing (or handle of the selected/hovered one) under the cursor */
  hit(p: XY): Hit | null {
    const s = this.state;
    const W = this.size.w;
    const H = this.size.h;
    const list = this.visibleDrawings();
    const sel = list.find((d) => d.id === s.selected);
    if (sel && sel.tool !== 'brush') {
      const P = this.screen(sel);
      if (P) {
        const handles = this.handlePoints(sel, P, W);
        for (let i = 0; i < handles.length; i++) {
          const dd = Math.hypot(p.x - handles[i]!.x, p.y - handles[i]!.y);
          if (dd <= HANDLE_R + 3) return { id: sel.id, handle: i, dist: dd };
        }
      }
    }
    for (let k = list.length - 1; k >= 0; k--) {
      const d = list[k]!;
      const P = this.screen(d);
      if (!P) continue;
      const dist = this.distance(d, P, p, W, H);
      if (dist <= HIT_TOL) return { id: d.id, handle: null, dist };
    }
    return null;
  }

  private handlePoints(d: Drawing, P: XY[], W: number): XY[] {
    if (d.tool === 'hline') return [{ x: W / 2, y: P[0]!.y }];
    if (d.tool === 'vline') return [{ x: P[0]!.x, y: this.size.h / 2 }];
    return P;
  }

  private distance(d: Drawing, P: XY[], p: XY, W: number, H: number): number {
    const [a, b] = P;
    switch (d.tool) {
      case 'trend':
      case 'arrow':
        return distToSegment(p, a!, b!);
      case 'ray':
      case 'extended': {
        const e = extendLine(a!, b!, W, H, d.tool === 'extended');
        return distToSegment(p, e.a, e.b);
      }
      case 'hline':
        return Math.abs(p.y - a!.y);
      case 'hray':
        return p.x >= a!.x - HIT_TOL ? Math.abs(p.y - a!.y) : Infinity;
      case 'vline':
        return Math.abs(p.x - a!.x);
      case 'rect':
      case 'measure':
      case 'fib': {
        const x0 = Math.min(a!.x, b!.x);
        const x1 = Math.max(a!.x, b!.x);
        const y0 = Math.min(a!.y, b!.y);
        const y1 = Math.max(a!.y, b!.y);
        const inside = p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
        if (inside) return d.tool === 'rect' ? Math.min(p.x - x0, x1 - p.x, p.y - y0, y1 - p.y, HIT_TOL) : 0;
        const dx = Math.max(x0 - p.x, 0, p.x - x1);
        const dy = Math.max(y0 - p.y, 0, p.y - y1);
        return Math.hypot(dx, dy);
      }
      case 'text': {
        const r = this.textBox(d, a!);
        return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h ? 0 : Infinity;
      }
      case 'brush': {
        let best = Infinity;
        for (let i = 1; i < P.length; i++) best = Math.min(best, distToSegment(p, P[i - 1]!, P[i]!));
        return best;
      }
    }
  }

  // ── Rendering ──────────────────────────────────────────────────────────
  private draw(target: Target) {
    target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio: h, verticalPixelRatio: v }) => {
      this.size = { w: bitmapSize.width / h, h: bitmapSize.height / v };
      const pen = new Pen(context, h, v);
      const s = this.state;
      context.save();
      for (const d of this.visibleDrawings()) this.drawOne(pen, d, d.id === s.selected, d.id === s.hovered && d.id !== s.selected);
      if (s.draft) this.drawOne(pen, s.draft, true, false);
      if (s.snap) pen.circle(s.snap, 3.5, 'rgba(255,255,255,0.9)', '#0f1522', 1);
      context.restore();
    });
  }

  private drawOne(pen: Pen, d: Drawing, selected: boolean, hovered: boolean) {
    const P = this.screen(d);
    const g = this.geo;
    if (!P || !g) return;
    const W = this.size.w;
    const H = this.size.h;
    const w = d.width + (hovered ? 1 : 0);
    const [a, b] = P;
    switch (d.tool) {
      case 'trend':
        pen.line(a!, b!, d.color, w);
        break;
      case 'arrow':
        pen.line(a!, b!, d.color, w);
        pen.arrowHead(a!, b!, d.color, 9 + d.width * 2.5);
        break;
      case 'ray':
      case 'extended': {
        const e = extendLine(a!, b!, W, H, d.tool === 'extended');
        pen.line(e.a, e.b, d.color, w);
        break;
      }
      case 'hline':
        pen.line({ x: 0, y: a!.y }, { x: W, y: a!.y }, d.color, w);
        break;
      case 'hray':
        pen.line(a!, { x: W, y: a!.y }, d.color, w);
        break;
      case 'vline':
        pen.line({ x: a!.x, y: 0 }, { x: a!.x, y: H }, d.color, w);
        break;
      case 'rect': {
        const x = Math.min(a!.x, b!.x);
        const y = Math.min(a!.y, b!.y);
        pen.rect(x, y, Math.abs(b!.x - a!.x), Math.abs(b!.y - a!.y), d.color, alpha(d.color, hovered || selected ? 0.22 : 0.15), w);
        break;
      }
      case 'fib': {
        const p0 = d.points[0]!.price;
        const p1 = d.points[1]!.price;
        const x0 = Math.min(a!.x, b!.x);
        const x1 = Math.max(a!.x, b!.x);
        const ys = FIB_LEVELS.map((lv) => g.priceToY(fibPrice(p0, p1, lv)));
        for (let i = 1; i < FIB_LEVELS.length; i++) {
          const ya = ys[i - 1];
          const yb = ys[i];
          if (ya == null || yb == null) continue;
          pen.rect(x0, Math.min(ya, yb), x1 - x0, Math.abs(yb - ya), null, alpha(FIB_COLORS[i]!, 0.1));
        }
        pen.font(11, 500);
        FIB_LEVELS.forEach((lv, i) => {
          const y = ys[i];
          if (y == null) return;
          pen.line({ x: x0, y }, { x: x1, y }, FIB_COLORS[i]!, 1 + (hovered ? 0.5 : 0));
          pen.text(`${lv} (${g.fmtPrice(fibPrice(p0, p1, lv))})`, x0 - 6, y, FIB_COLORS[i]!, 'right');
        });
        pen.line(a!, b!, d.color, 1, [4, 4]);
        break;
      }
      case 'measure': {
        const p0 = d.points[0]!.price;
        const p1 = d.points[1]!.price;
        const up = p1 >= p0;
        const col = up ? UP : DOWN;
        const x0 = Math.min(a!.x, b!.x);
        const x1 = Math.max(a!.x, b!.x);
        const y0 = Math.min(a!.y, b!.y);
        const y1 = Math.max(a!.y, b!.y);
        pen.rect(x0, y0, x1 - x0, y1 - y0, null, alpha(col, 0.16));
        const mx = (x0 + x1) / 2;
        const my = (y0 + y1) / 2;
        pen.line({ x: mx, y: a!.y }, { x: mx, y: b!.y }, col, 1);
        pen.line({ x: a!.x, y: my }, { x: b!.x, y: my }, col, 1);
        if (Math.abs(b!.y - a!.y) > 8) pen.arrowHead({ x: mx, y: a!.y }, { x: mx, y: b!.y }, col, 8);
        if (Math.abs(b!.x - a!.x) > 8) pen.arrowHead({ x: a!.x, y: my }, { x: b!.x, y: my }, col, 8);
        const i0 = g.barIndex(d.points[0]!.time);
        const i1 = g.barIndex(d.points[1]!.time);
        const bars = i0 !== null && i1 !== null ? Math.round(i1 - i0) : 0;
        const secs = Math.abs(d.points[1]!.time - d.points[0]!.time);
        const span = secs >= 86_400 ? `${Math.round(secs / 86_400)}d` : secs >= 3600 ? `${Math.floor(secs / 3600)}h ${Math.round((secs % 3600) / 60)}m` : `${Math.round(secs / 60)}m`;
        const pct = p0 ? ((p1 / p0 - 1) * 100).toFixed(2) : '0.00';
        const lines = [`${up ? '+' : ''}${g.fmtPriceDelta(p1 - p0)} (${up ? '+' : ''}${pct}%)`, `${bars} bars, ${span}`];
        pen.label(lines, mx, up ? y0 - 24 : y1 + 24, col, '#fff');
        break;
      }
      case 'text': {
        pen.font(14, 600);
        pen.text(d.text ?? '', a!.x, a!.y, d.color, 'left');
        if (selected || hovered) {
          const r = this.textBox(d, a!);
          pen.line({ x: r.x, y: r.y + r.h }, { x: r.x + Math.max(r.w, pen.textWidth(d.text ?? '') + 4), y: r.y + r.h }, alpha(d.color, 0.7), 1, [3, 3]);
        }
        break;
      }
      case 'brush':
        pen.smooth(P, d.color, w);
        break;
    }
    if ((selected || hovered) && d.tool !== 'brush' && d.tool !== 'text') {
      for (const h of this.handlePoints(d, P, W)) pen.circle(h, selected ? HANDLE_R : HANDLE_R - 1, selected ? '#0f1522' : 'rgba(15,21,34,0.6)', d.color, selected ? 2 : 1.5);
    }
  }
}
