import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { TickPoint } from '../../shared/types';
import { fmtHm, fmtPrice, fmtTime } from '../lib/format';

interface Props {
  points: TickPoint[];
  prevClose: number | null;
  decimals: number;
  height?: number;
}

const PAD = { l: 8, r: 64, t: 12, b: 22 };

/** Lightweight live SVG price chart: trade line + dashed auction (indicative) segments. */
export function PriceChart({ points, prevClose, decimals, height = 280 }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(200, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    if (points.length === 0) return null;
    const t0 = points[0]!.t;
    const t1 = Math.max(points[points.length - 1]!.t, t0 + 60_000);
    let lo = Math.min(...points.map((p) => p.p));
    let hi = Math.max(...points.map((p) => p.p));
    if (prevClose) {
      lo = Math.min(lo, prevClose);
      hi = Math.max(hi, prevClose);
    }
    const pad = (hi - lo) * 0.08 || hi * 0.002 || 1;
    lo -= pad;
    hi += pad;
    const w = width - PAD.l - PAD.r;
    const h = height - PAD.t - PAD.b;
    const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0)) * w;
    const y = (p: number) => PAD.t + (1 - (p - lo) / (hi - lo)) * h;

    // Split into contiguous trade / auction segments
    const segs: { auction: boolean; d: string }[] = [];
    let cur: { auction: boolean; pts: TickPoint[] } | null = null;
    for (const p of points) {
      const a = !!p.a;
      if (!cur || cur.auction !== a) {
        if (cur) segs.push({ auction: cur.auction, d: cur.pts.map((q, i) => `${i ? 'L' : 'M'}${x(q.t).toFixed(1)},${y(q.p).toFixed(1)}`).join('') });
        cur = { auction: a, pts: cur ? [cur.pts[cur.pts.length - 1]!, p] : [p] };
      } else cur.pts.push(p);
    }
    if (cur) segs.push({ auction: cur.auction, d: cur.pts.map((q, i) => `${i ? 'L' : 'M'}${x(q.t).toFixed(1)},${y(q.p).toFixed(1)}`).join('') });

    const trade = points.filter((p) => !p.a);
    const area =
      trade.length > 1
        ? `M${x(trade[0]!.t)},${PAD.t + h}` + trade.map((p) => `L${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`).join('') + `L${x(trade[trade.length - 1]!.t)},${PAD.t + h}Z`
        : '';
    const yTicks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
    const xTicks = Array.from({ length: 5 }, (_, i) => t0 + ((t1 - t0) * i) / 4);
    return { x, y, segs, area, yTicks, xTicks, w, h, t0, t1 };
  }, [points, prevClose, width, height]);

  const last = points[points.length - 1];
  const up = last && prevClose ? last.p >= prevClose : true;
  const hovered = hover !== null ? points[hover] : undefined;

  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    if (!geo || points.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const t = geo.t0 + ((e.clientX - rect.left - PAD.l) / geo.w) * (geo.t1 - geo.t0);
    let best = 0;
    for (let i = 0; i < points.length; i++) if (Math.abs(points[i]!.t - t) < Math.abs(points[best]!.t - t)) best = i;
    setHover(best);
  };

  return (
    <div ref={ref} className="chart">
      {!geo ? (
        <div className="chart-empty muted">Waiting for the session — the chart fills as ticks arrive.</div>
      ) : (
        <svg width={width} height={height} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
          <defs>
            <linearGradient id="area" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={up ? 'var(--up)' : 'var(--down)'} stopOpacity="0.28" />
              <stop offset="100%" stopColor={up ? 'var(--up)' : 'var(--down)'} stopOpacity="0" />
            </linearGradient>
          </defs>
          {geo.yTicks.map((v) => (
            <g key={v}>
              <line x1={PAD.l} x2={PAD.l + geo.w} y1={geo.y(v)} y2={geo.y(v)} className="grid-line" />
              <text x={PAD.l + geo.w + 6} y={geo.y(v) + 4} className="axis">{fmtPrice(v, decimals)}</text>
            </g>
          ))}
          {geo.xTicks.map((t) => (
            <text key={t} x={geo.x(t)} y={height - 6} className="axis" textAnchor="middle">{fmtHm(t)}</text>
          ))}
          {prevClose && (
            <g>
              <line x1={PAD.l} x2={PAD.l + geo.w} y1={geo.y(prevClose)} y2={geo.y(prevClose)} className="prev-close" />
              <text x={PAD.l + 4} y={geo.y(prevClose) - 4} className="axis">prev close {fmtPrice(prevClose, decimals)}</text>
            </g>
          )}
          {geo.area && <path d={geo.area} fill="url(#area)" />}
          {geo.segs.map((s, i) => (
            <path key={i} d={s.d} className={s.auction ? 'line-auction' : up ? 'line-up' : 'line-down'} fill="none" />
          ))}
          {last && (
            <g>
              <line x1={PAD.l} x2={PAD.l + geo.w} y1={geo.y(last.p)} y2={geo.y(last.p)} className="last-line" />
              <rect x={PAD.l + geo.w + 2} y={geo.y(last.p) - 9} width={PAD.r - 4} height={18} rx={3} className={up ? 'last-tag-up' : 'last-tag-down'} />
              <text x={PAD.l + geo.w + 6} y={geo.y(last.p) + 4} className="last-tag-text">{fmtPrice(last.p, decimals)}</text>
            </g>
          )}
          {hovered && (
            <g>
              <line x1={geo.x(hovered.t)} x2={geo.x(hovered.t)} y1={PAD.t} y2={PAD.t + geo.h} className="crosshair" />
              <circle cx={geo.x(hovered.t)} cy={geo.y(hovered.p)} r={3.5} className="hover-dot" />
              <g transform={`translate(${Math.min(geo.x(hovered.t) + 8, width - 170)},${PAD.t + 4})`}>
                <rect width={160} height={36} rx={4} className="tooltip-bg" />
                <text x={8} y={15} className="tooltip-text">{fmtTime(hovered.t)} IST{hovered.a ? ' · indicative' : ''}</text>
                <text x={8} y={29} className="tooltip-text bold">{fmtPrice(hovered.p, decimals)}</text>
              </g>
            </g>
          )}
        </svg>
      )}
    </div>
  );
}
