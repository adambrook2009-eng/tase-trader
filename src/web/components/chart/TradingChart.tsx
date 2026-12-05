/**
 * Pro chart: candles / bars / line / area / Heikin-Ashi, timeframes 1m–1W, volume, indicators
 * (SMA, EMA, Bollinger, VWAP, RSI, MACD) and drawing tools (trend lines, rays, levels, rectangles,
 * Fibonacci, measure, text, brush) with selection, dragging, undo and per-symbol persistence.
 * Rendering uses TradingView's open-source lightweight-charts (Apache-2.0; attribution logo kept).
 */
import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type Logical,
  type MouseEventParams,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Bar, BarsResponse, Instrument, Quote, SessionState } from '../../../shared/types';
import { buildCandles, chartDay, isIntraday, TF_SECONDS, TIMEFRAMES, type ChartBar, type Timeframe } from '../../lib/bars';
import { displayDecimals, displayStep, fmtCompact, fmtPct, fmtPrice, getPriceUnit, toDisplay } from '../../lib/format';
import { bollinger, ema, heikinAshi, macd, rsi, sma, vwap, type Series } from '../../lib/indicators';
import type { Response } from '../../lib/useTaseStream';
import { COLORS, extendLine, FIB_LEVELS, loadDrawings, newId, POINTS_NEEDED, saveDrawings, TOOLS, type Anchor, type DrawTool, type Drawing, type ToolId } from './drawings';

type ChartType = 'candles' | 'hollow' | 'heikin' | 'bars' | 'line' | 'area';
type IndicatorId = 'volume' | 'sma20' | 'sma50' | 'ema20' | 'bb' | 'vwap' | 'rsi' | 'macd';

const CHART_TYPES: { id: ChartType; label: string }[] = [
  { id: 'candles', label: 'Candles' },
  { id: 'hollow', label: 'Hollow candles' },
  { id: 'heikin', label: 'Heikin-Ashi' },
  { id: 'bars', label: 'OHLC bars' },
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
];

const INDICATORS: { id: IndicatorId; label: string }[] = [
  { id: 'volume', label: 'Volume' },
  { id: 'sma20', label: 'SMA 20' },
  { id: 'sma50', label: 'SMA 50' },
  { id: 'ema20', label: 'EMA 20' },
  { id: 'bb', label: 'Bollinger Bands (20, 2)' },
  { id: 'vwap', label: 'VWAP (intraday)' },
  { id: 'rsi', label: 'RSI 14' },
  { id: 'macd', label: 'MACD (12, 26, 9)' },
];

const UP = '#22c55e';
const DOWN = '#ef4444';

function loadPref<T>(k: string, def: T): T {
  try {
    const v = localStorage.getItem(`tase-chart:${k}`);
    return v ? (JSON.parse(v) as T) : def;
  } catch {
    return def;
  }
}
function savePref(k: string, v: unknown): void {
  try {
    localStorage.setItem(`tase-chart:${k}`, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

interface Props {
  instrument: Instrument;
  quote: Quote;
  session: SessionState | null;
  request: <T>(msg: { type: 'getBars'; symbol: string; since?: number }) => Promise<Response<T>>;
}

interface XY {
  x: number;
  y: number;
}

export function TradingChart({ instrument, quote, session, request }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainRef = useRef<ISeriesApi<SeriesType> | null>(null);
  const extraRef = useRef<ISeriesApi<SeriesType>[]>([]);

  const [tf, setTf] = useState<Timeframe>(() => loadPref('tf', '5m'));
  const [chartType, setChartType] = useState<ChartType>(() => loadPref('type', 'candles'));
  const [indicators, setIndicators] = useState<IndicatorId[]>(() => loadPref('ind', ['volume', 'sma20']));
  const [menu, setMenu] = useState<'none' | 'ind'>('none');
  const [tool, setTool] = useState<ToolId>('cursor');
  const [color, setColor] = useState(COLORS[0]!);
  const [width, setWidth] = useState(2);
  const [magnet, setMagnet] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [drawings, setDrawings] = useState<Drawing[]>(() => loadDrawings(instrument.symbol));
  const [undo, setUndo] = useState<Drawing[][]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Drawing | null>(null);
  const [legend, setLegend] = useState<ChartBar | null>(null);
  const [raw, setRaw] = useState<{ symbol: string; intraday: Bar[]; daily: Bar[] } | null>(null);
  const rawRef = useRef(raw);
  rawRef.current = raw;
  const [, setFrame] = useState(0);
  const bump = useCallback(() => setFrame((f) => (f + 1) % 1_000_000), []);

  const symbol = instrument.symbol;
  const unit = getPriceUnit();
  const d = useCallback((p: number) => toDisplay(p, instrument), [instrument, unit]);

  // ── Data: full load per symbol, then incremental polling ────────────────
  useEffect(() => {
    let cancelled = false;
    setRaw(null);
    setDrawings(loadDrawings(symbol));
    setUndo([]);
    setSelected(null);
    setDraft(null);
    request<BarsResponse>({ type: 'getBars', symbol }).then((r) => {
      if (!cancelled && r.ok && r.data) setRaw({ symbol, intraday: r.data.intraday, daily: r.data.daily ?? [] });
    });
    const iv = setInterval(() => {
      const cur = rawRef.current;
      if (!cur || cur.symbol !== symbol) return;
      const since = cur.intraday[cur.intraday.length - 1]?.t ?? 0;
      request<BarsResponse>({ type: 'getBars', symbol, since }).then((r) => {
        if (cancelled || !r.ok || !r.data) return;
        const fresh = r.data.intraday;
        if (!fresh.length) return;
        setRaw((c) => (c && c.symbol === symbol ? { ...c, intraday: [...c.intraday.filter((b) => b.t < fresh[0]!.t), ...fresh] } : c));
      });
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(iv);
    };
  }, [symbol, request, session?.localDate]);

  useEffect(() => saveDrawings(symbol, drawings), [symbol, drawings]);
  useEffect(() => savePref('tf', tf), [tf]);
  useEffect(() => savePref('type', chartType), [chartType]);
  useEffect(() => savePref('ind', indicators), [indicators]);

  const candles = useMemo(() => {
    if (!raw || raw.symbol !== symbol) return [];
    return buildCandles(tf, raw.intraday, raw.daily, quote, session?.localDate ?? null);
  }, [raw, symbol, tf, quote, session?.localDate]);
  const shown = useMemo(() => (chartType === 'heikin' ? heikinAshi(candles) : candles), [candles, chartType]);

  // ── Chart creation ──────────────────────────────────────────────────────
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#0f1522' },
        textColor: '#9aa4b2',
        fontSize: 11,
        panes: { separatorColor: '#232d42', separatorHoverColor: '#2f3b55', enableResize: true },
      },
      grid: { vertLines: { color: '#1a2235' }, horzLines: { color: '#1a2235' } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#232d42' },
      timeScale: { borderColor: '#232d42', timeVisible: true, secondsVisible: false, rightOffset: 6 },
    });
    chartRef.current = chart;
    chart.timeScale().subscribeVisibleLogicalRangeChange(bump);
    chart.subscribeCrosshairMove((p) => handlers.current.crosshair(p));
    chart.subscribeClick((p) => handlers.current.click(p));
    const ro = new ResizeObserver(bump);
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      mainRef.current = null;
      extraRef.current = [];
    };
  }, [bump]);

  // ── Series setup (type / indicators / unit / symbol) ────────────────────
  const structureKey = `${symbol}|${tf}|${chartType}|${indicators.join(',')}|${unit}`;
  const appliedRef = useRef({ key: '', len: 0, firstT: 0 });

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    for (const s of extraRef.current) chart.removeSeries(s);
    extraRef.current = [];
    if (mainRef.current) chart.removeSeries(mainRef.current);

    const priceFormat = { type: 'price' as const, precision: displayDecimals(instrument), minMove: displayStep(instrument) };
    let main: ISeriesApi<SeriesType>;
    if (chartType === 'bars') main = chart.addSeries(BarSeries, { upColor: UP, downColor: DOWN, priceFormat });
    else if (chartType === 'line') main = chart.addSeries(LineSeries, { color: '#60a5fa', lineWidth: 2, priceFormat });
    else if (chartType === 'area')
      main = chart.addSeries(AreaSeries, { lineColor: '#60a5fa', topColor: 'rgba(96,165,250,0.35)', bottomColor: 'rgba(96,165,250,0.02)', priceFormat });
    else
      main = chart.addSeries(CandlestickSeries, {
        upColor: chartType === 'hollow' ? 'rgba(0,0,0,0)' : UP,
        downColor: DOWN,
        borderUpColor: UP,
        borderDownColor: DOWN,
        wickUpColor: UP,
        wickDownColor: DOWN,
        priceFormat,
      });
    mainRef.current = main;
    appliedRef.current = { key: '', len: 0, firstT: 0 };

    const extra: ISeriesApi<SeriesType>[] = [];
    const overlay = (c: string, style = LineStyle.Solid) =>
      chart.addSeries(LineSeries, { color: c, lineWidth: 1, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat });
    if (indicators.includes('volume')) {
      const v = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
      v.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      extra.push(v);
    }
    if (indicators.includes('sma20')) extra.push(overlay('#f59e0b'));
    if (indicators.includes('sma50')) extra.push(overlay('#a78bfa'));
    if (indicators.includes('ema20')) extra.push(overlay('#22d3ee'));
    if (indicators.includes('bb')) extra.push(overlay('#94a3b8', LineStyle.Dotted), overlay('#64748b'), overlay('#64748b'));
    if (indicators.includes('vwap')) extra.push(overlay('#f472b6', LineStyle.Dashed));
    let pane = 1;
    if (indicators.includes('rsi')) {
      const r = chart.addSeries(LineSeries, { color: '#c084fc', lineWidth: 1, priceLineVisible: false, priceFormat: { type: 'price', precision: 1, minMove: 0.1 } }, pane);
      r.createPriceLine({ price: 70, color: '#475569', lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: '' });
      r.createPriceLine({ price: 30, color: '#475569', lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: '' });
      extra.push(r);
      pane++;
    }
    if (indicators.includes('macd')) {
      const pf = { type: 'price' as const, precision: 3, minMove: 0.001 };
      extra.push(
        chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false, priceFormat: pf }, pane),
        chart.addSeries(LineSeries, { color: '#60a5fa', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, priceFormat: pf }, pane),
        chart.addSeries(LineSeries, { color: '#f59e0b', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, priceFormat: pf }, pane),
      );
    }
    extraRef.current = extra;
    const panes = chart.panes();
    for (let i = 1; i < panes.length; i++) panes[i]!.setHeight(90);
  }, [structureKey]);

  // ── Data push (full on structure change, incremental otherwise) ─────────
  useEffect(() => {
    const chart = chartRef.current;
    const main = mainRef.current;
    if (!chart || !main) return;
    const t = (b: ChartBar) => b.t as UTCTimestamp;
    const toMain = (b: ChartBar) =>
      chartType === 'line' || chartType === 'area' ? { time: t(b), value: d(b.c) } : { time: t(b), open: d(b.o), high: d(b.h), low: d(b.l), close: d(b.c) };

    const applied = appliedRef.current;
    const full = applied.key !== structureKey || shown.length < applied.len || (shown.length > 0 && shown[0]!.t !== applied.firstT);
    if (full) {
      main.setData(shown.map(toMain));
      if (shown.length) {
        const n = shown.length;
        chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 150), to: n + 6 });
      }
    } else {
      for (let i = Math.max(0, applied.len - 1); i < shown.length; i++) main.update(toMain(shown[i]!));
    }
    appliedRef.current = { key: structureKey, len: shown.length, firstT: shown[0]?.t ?? 0 };

    // Indicators (recomputed on every update — cheap for a few thousand candles)
    const closes = candles.map((b) => b.c);
    const line = (s: ISeriesApi<SeriesType> | undefined, vals: Series, scale = true) =>
      s?.setData(candles.map((b, i) => (vals[i] == null ? { time: t(b) } : { time: t(b), value: scale ? d(vals[i]!) : vals[i]! })));
    let k = 0;
    const next = () => extraRef.current[k++];
    if (indicators.includes('volume'))
      next()?.setData(candles.map((b) => ({ time: t(b), value: b.v, color: b.c >= b.o ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)' })));
    if (indicators.includes('sma20')) line(next(), sma(closes, 20));
    if (indicators.includes('sma50')) line(next(), sma(closes, 50));
    if (indicators.includes('ema20')) line(next(), ema(closes, 20));
    if (indicators.includes('bb')) {
      const bb = bollinger(closes, 20, 2);
      line(next(), bb.mid);
      line(next(), bb.upper);
      line(next(), bb.lower);
    }
    if (indicators.includes('vwap')) line(next(), isIntraday(tf) ? vwap(candles, chartDay) : candles.map(() => null));
    if (indicators.includes('rsi')) line(next(), rsi(closes, 14), false);
    if (indicators.includes('macd')) {
      const m = macd(closes.map(d));
      const h = next();
      h?.setData(candles.map((b, i) => (m.hist[i] == null ? { time: t(b) } : { time: t(b), value: m.hist[i]!, color: m.hist[i]! >= 0 ? 'rgba(34,197,94,0.5)' : 'rgba(239,68,68,0.5)' })));
      line(next(), m.macd, false);
      line(next(), m.signal, false);
    }
    bump();
  }, [shown, candles, structureKey]);

  // ── Coordinates: chart time ↔ x via (fractional) logical indices ────────
  const times = useMemo(() => shown.map((b) => b.t), [shown]);
  const barSec = TF_SECONDS[tf];

  const timeToLogical = useCallback(
    (time: number): number | null => {
      const n = times.length;
      if (!n) return null;
      if (time <= times[0]!) return (time - times[0]!) / barSec;
      if (time >= times[n - 1]!) return n - 1 + (time - times[n - 1]!) / barSec;
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (times[mid]! <= time) lo = mid;
        else hi = mid;
      }
      return lo + (time - times[lo]!) / (times[hi]! - times[lo]!);
    },
    [times, barSec],
  );

  const logicalToTime = useCallback(
    (l: number): number => {
      const n = times.length;
      if (!n) return 0;
      if (l <= 0) return times[0]! + l * barSec;
      if (l >= n - 1) return times[n - 1]! + (l - (n - 1)) * barSec;
      const i = Math.floor(l);
      return times[i]! + (l - i) * (times[i + 1]! - times[i]!);
    },
    [times, barSec],
  );

  const project = useCallback(
    (a: Anchor): XY | null => {
      const chart = chartRef.current;
      const main = mainRef.current;
      if (!chart || !main) return null;
      const l = timeToLogical(a.time);
      if (l === null) return null;
      const x = chart.timeScale().logicalToCoordinate(l as Logical);
      const y = main.priceToCoordinate(d(a.price));
      return x === null || y === null ? null : { x, y };
    },
    [timeToLogical, d],
  );

  const unproject = useCallback(
    (x: number, y: number, snap: boolean): Anchor | null => {
      const chart = chartRef.current;
      const main = mainRef.current;
      if (!chart || !main || !times.length) return null;
      const l = chart.timeScale().coordinateToLogical(x);
      const p = main.coordinateToPrice(y);
      if (l === null || p === null) return null;
      let price = Number(p) / (d(1) || 1);
      let logical = Number(l);
      if (snap) {
        const i = Math.min(times.length - 1, Math.max(0, Math.round(logical)));
        const b = shown[i]!;
        price = [b.o, b.h, b.l, b.c].reduce((best, v) => (Math.abs(v - price) < Math.abs(best - price) ? v : best), b.c);
        logical = i;
      }
      return { time: logicalToTime(logical), price };
    },
    [times, shown, d, logicalToTime],
  );

  // ── Drawing interaction ─────────────────────────────────────────────────
  const commit = useCallback(
    (dr: Drawing) => {
      setUndo((u) => [...u.slice(-49), drawings]);
      setDrawings((ds) => [...ds, dr]);
      setDraft(null);
      setTool('cursor');
      setSelected(dr.id);
    },
    [drawings],
  );

  const mutate = useCallback(
    (fn: (ds: Drawing[]) => Drawing[]) => {
      setUndo((u) => [...u.slice(-49), drawings]);
      setDrawings(fn);
    },
    [drawings],
  );

  const handlers = useRef({
    click: (_p: MouseEventParams<Time>) => {},
    crosshair: (_p: MouseEventParams<Time>) => {},
  });
  handlers.current.crosshair = (p) => {
    const main = mainRef.current;
    const data = main && p.seriesData.get(main);
    if (p.time !== undefined && data) {
      const bar = shown.find((b) => b.t === Number(p.time));
      setLegend(bar ?? null);
    } else setLegend(null);
    if (draft && p.point && POINTS_NEEDED[draft.tool] === 2) {
      const a = unproject(p.point.x, p.point.y, magnet);
      if (a) setDraft({ ...draft, points: [draft.points[0]!, a] });
    }
  };
  handlers.current.click = (p) => {
    if (tool === 'cursor' || tool === 'brush' || !p.point) {
      if (tool === 'cursor') setSelected(null);
      return;
    }
    const a = unproject(p.point.x, p.point.y, magnet);
    if (!a) return;
    const need = POINTS_NEEDED[tool];
    if (need === 1) {
      if (tool === 'text') {
        const text = window.prompt('Text note:');
        if (!text) return;
        commit({ id: newId(), tool, points: [a], color, width, text });
      } else commit({ id: newId(), tool, points: [a], color, width });
      return;
    }
    if (!draft) setDraft({ id: newId(), tool, points: [a, a], color, width });
    else commit({ ...draft, points: [draft.points[0]!, a] });
  };

  // Brush: free drawing with the pointer held down
  const onOverlayDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (tool !== 'brush') return;
    const r = e.currentTarget.getBoundingClientRect();
    const a = unproject(e.clientX - r.left, e.clientY - r.top, false);
    if (!a) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft({ id: newId(), tool: 'brush', points: [a], color, width });
  };

  // Dragging a selected drawing (whole shape or one handle)
  const drag = useRef<{ id: string; handle: number | null; start: Anchor; orig: Anchor[] } | null>(null);
  const onShapeDown = (e: ReactPointerEvent, id: string, handle: number | null) => {
    if (tool !== 'cursor') return;
    e.stopPropagation();
    const svg = (e.currentTarget as Element).closest('svg')!;
    const r = svg.getBoundingClientRect();
    const start = unproject(e.clientX - r.left, e.clientY - r.top, false);
    const dr = drawings.find((x) => x.id === id);
    if (!start || !dr) return;
    setSelected(id);
    setUndo((u) => [...u.slice(-49), drawings]);
    drag.current = { id, handle, start, orig: dr.points.map((p) => ({ ...p })) };
    svg.setPointerCapture(e.pointerId);
  };

  const onOverlayMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (draft?.tool === 'brush') {
      const a = unproject(x, y, false);
      if (a) setDraft({ ...draft, points: [...draft.points, a] });
      return;
    }
    const g = drag.current;
    if (!g) return;
    const now = unproject(x, y, magnet && g.handle !== null);
    if (!now) return;
    const l0 = timeToLogical(g.start.time) ?? 0;
    const l1 = timeToLogical(now.time) ?? 0;
    const dPrice = now.price - g.start.price;
    setDrawings((ds) =>
      ds.map((dr) => {
        if (dr.id !== g.id) return dr;
        if (g.handle !== null) return { ...dr, points: dr.points.map((p, i) => (i === g.handle ? now : p)) };
        return {
          ...dr,
          points: g.orig.map((p) => ({ time: logicalToTime((timeToLogical(p.time) ?? 0) + (l1 - l0)), price: p.price + dPrice })),
        };
      }),
    );
  };

  const onOverlayUp = () => {
    if (draft?.tool === 'brush') {
      if (draft.points.length > 1) commit(draft);
      else setDraft(null);
    }
    drag.current = null;
  };

  // Keyboard: Delete, Escape, Ctrl+Z
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
        mutate((ds) => ds.filter((x) => x.id !== selected));
        setSelected(null);
      } else if (e.key === 'Escape') {
        setDraft(null);
        setSelected(null);
        setTool('cursor');
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && undo.length) {
        setDrawings(undo[undo.length - 1]!);
        setUndo((u) => u.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, undo, mutate]);

  // ── Toolbar actions ─────────────────────────────────────────────────────
  const screenshot = async () => {
    const chart = chartRef.current;
    const svg = wrapRef.current?.querySelector('svg.draw-layer') as SVGSVGElement | null;
    if (!chart) return;
    const canvas = chart.takeScreenshot();
    if (svg) {
      const img = new Image();
      const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
      await new Promise<void>((res) => {
        img.onload = () => res();
        img.onerror = () => res();
        img.src = url;
      });
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
    }
    const a = document.createElement('a');
    a.download = `${symbol}-${tf}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
  };

  const fullscreen = () => {
    const el = wrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  };

  const toggleIndicator = (id: IndicatorId) => setIndicators((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  // ── Overlay rendering ───────────────────────────────────────────────────
  const chart = chartRef.current;
  const plotW = chart ? chart.timeScale().width() : 0;
  const plotH = chart ? (chart.panes()[0]?.getHeight() ?? 0) : 0;
  const dec = displayDecimals(instrument);
  const fmt = (p: number) => fmtPrice(d(p), dec);

  const renderDrawing = (dr: Drawing, isDraft = false) => {
    const pts = dr.points.map(project);
    if (pts.some((p) => p === null)) return null;
    const P = pts as XY[];
    const sel = !isDraft && selected === dr.id;
    const stroke = { stroke: dr.color, strokeWidth: dr.width, fill: 'none' };
    const hit = (props: Record<string, unknown>, el: 'line' | 'rect' | 'polyline' = 'line') => {
      const common = { stroke: 'transparent', strokeWidth: 12, fill: el === 'rect' ? 'transparent' : 'none', style: { pointerEvents: tool === 'cursor' ? ('all' as const) : ('none' as const), cursor: 'move' }, onPointerDown: (e: ReactPointerEvent) => onShapeDown(e, dr.id, null) };
      if (el === 'rect') return <rect {...(props as object)} {...common} />;
      if (el === 'polyline') return <polyline {...(props as object)} {...common} />;
      return <line {...(props as object)} {...common} />;
    };
    let body: JSX.Element | null = null;
    const [a, b] = P;
    switch (dr.tool) {
      case 'trend':
        body = (
          <>
            <line x1={a!.x} y1={a!.y} x2={b!.x} y2={b!.y} {...stroke} />
            {hit({ x1: a!.x, y1: a!.y, x2: b!.x, y2: b!.y })}
          </>
        );
        break;
      case 'ray':
      case 'extended': {
        const e = extendLine(a!, b!, plotW, plotH, dr.tool === 'extended');
        body = (
          <>
            <line x1={e.a.x} y1={e.a.y} x2={e.b.x} y2={e.b.y} {...stroke} />
            {hit({ x1: e.a.x, y1: e.a.y, x2: e.b.x, y2: e.b.y })}
          </>
        );
        break;
      }
      case 'hline':
        body = (
          <>
            <line x1={0} y1={a!.y} x2={plotW} y2={a!.y} {...stroke} />
            <text x={plotW - 6} y={a!.y - 4} textAnchor="end" className="draw-label" fill={dr.color}>{fmt(dr.points[0]!.price)}</text>
            {hit({ x1: 0, y1: a!.y, x2: plotW, y2: a!.y })}
          </>
        );
        break;
      case 'vline':
        body = (
          <>
            <line x1={a!.x} y1={0} x2={a!.x} y2={plotH} {...stroke} />
            {hit({ x1: a!.x, y1: 0, x2: a!.x, y2: plotH })}
          </>
        );
        break;
      case 'rect':
      case 'measure': {
        const x = Math.min(a!.x, b!.x);
        const y = Math.min(a!.y, b!.y);
        const w = Math.abs(b!.x - a!.x);
        const h = Math.abs(b!.y - a!.y);
        const p0 = dr.points[0]!.price;
        const p1 = dr.points[1]!.price;
        const up = p1 >= p0;
        const fill = dr.tool === 'measure' ? (up ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)') : `${dr.color}22`;
        const bars = Math.round(Math.abs((timeToLogical(dr.points[1]!.time) ?? 0) - (timeToLogical(dr.points[0]!.time) ?? 0)));
        body = (
          <>
            <rect x={x} y={y} width={w} height={h} stroke={dr.tool === 'measure' ? (up ? UP : DOWN) : dr.color} strokeWidth={dr.width} fill={fill} />
            {dr.tool === 'measure' && (
              <text x={x + w / 2} y={up ? y - 6 : y + h + 14} textAnchor="middle" className="draw-label" fill={up ? UP : DOWN}>
                {`${p1 >= p0 ? '+' : ''}${fmtPrice(d(p1) - d(p0), dec)} (${fmtPct((p1 / p0 - 1) * 100)}) · ${bars} bars`}
              </text>
            )}
            {hit({ x, y, width: w, height: h }, 'rect')}
          </>
        );
        break;
      }
      case 'fib': {
        const p0 = dr.points[0]!.price;
        const p1 = dr.points[1]!.price;
        const x0 = Math.min(a!.x, b!.x);
        const x1 = Math.max(a!.x, b!.x);
        body = (
          <>
            {FIB_LEVELS.map((lv) => {
              const price = p1 + (p0 - p1) * lv;
              const y = project({ time: dr.points[0]!.time, price })?.y ?? 0;
              return (
                <g key={lv}>
                  <line x1={x0} y1={y} x2={x1} y2={y} stroke={dr.color} strokeWidth={1} opacity={lv === 0 || lv === 1 ? 1 : 0.7} />
                  <text x={x0 + 4} y={y - 3} className="draw-label" fill={dr.color}>{`${lv} (${fmt(price)})`}</text>
                </g>
              );
            })}
            <line x1={a!.x} y1={a!.y} x2={b!.x} y2={b!.y} stroke={dr.color} strokeWidth={1} strokeDasharray="4 4" />
            {hit({ x: x0, y: Math.min(a!.y, b!.y), width: x1 - x0, height: Math.abs(b!.y - a!.y) }, 'rect')}
          </>
        );
        break;
      }
      case 'text':
        body = (
          <>
            <text x={a!.x} y={a!.y} className="draw-text" fill={dr.color}>{dr.text}</text>
            {hit({ x: a!.x - 4, y: a!.y - 16, width: Math.max(30, (dr.text?.length ?? 1) * 8), height: 22 }, 'rect')}
          </>
        );
        break;
      case 'brush': {
        const pointsAttr = P.map((p) => `${p.x},${p.y}`).join(' ');
        body = (
          <>
            <polyline points={pointsAttr} {...stroke} strokeLinejoin="round" strokeLinecap="round" />
            {hit({ points: pointsAttr }, 'polyline')}
          </>
        );
        break;
      }
    }
    return (
      <g key={dr.id} opacity={isDraft ? 0.7 : 1}>
        {body}
        {sel &&
          dr.tool !== 'brush' &&
          P.map((p, i) => (
            <circle
              key={i}
              cx={p.x}
              cy={p.y}
              r={5}
              className="draw-handle"
              style={{ pointerEvents: 'all', cursor: 'grab' }}
              onPointerDown={(e) => onShapeDown(e, dr.id, i)}
            />
          ))}
      </g>
    );
  };

  const lg = legend ?? shown[shown.length - 1] ?? null;
  const prevOf = (b: ChartBar) => {
    const i = shown.indexOf(b);
    return i > 0 ? shown[i - 1]!.c : b.o;
  };
  const drawing = tool !== 'cursor';

  return (
    <div className="pro-chart" ref={wrapRef}>
      <div className="chart-toolbar">
        <div className="tf-group">
          {TIMEFRAMES.map((x) => (
            <button key={x} className={`chip ${tf === x ? 'active' : ''}`} onClick={() => setTf(x)}>{x}</button>
          ))}
        </div>
        <select value={chartType} onChange={(e) => setChartType(e.target.value as ChartType)} title="Chart type">
          {CHART_TYPES.map((c) => (
            <option key={c.id} value={c.id}>{c.label}</option>
          ))}
        </select>
        <div className="menu-wrap">
          <button className="btn-ghost small" onClick={() => setMenu(menu === 'ind' ? 'none' : 'ind')}>ƒx Indicators ▾</button>
          {menu === 'ind' && (
            <div className="menu" onMouseLeave={() => setMenu('none')}>
              {INDICATORS.map((i) => (
                <label key={i.id} className="menu-item">
                  <input type="checkbox" checked={indicators.includes(i.id)} onChange={() => toggleIndicator(i.id)} /> {i.label}
                </label>
              ))}
            </div>
          )}
        </div>
        <span className="spacer" />
        <div className="swatches" title="Drawing colour (also recolours the selected drawing)">
          {COLORS.map((c) => (
            <button
              key={c}
              className={`swatch ${color === c ? 'active' : ''}`}
              style={{ background: c }}
              onClick={() => {
                setColor(c);
                if (selected) mutate((ds) => ds.map((x) => (x.id === selected ? { ...x, color: c } : x)));
              }}
            />
          ))}
        </div>
        <select
          value={width}
          title="Line width (also applies to the selected drawing)"
          onChange={(e) => {
            const w = Number(e.target.value);
            setWidth(w);
            if (selected) mutate((ds) => ds.map((x) => (x.id === selected ? { ...x, width: w } : x)));
          }}
        >
          {[1, 2, 3, 4].map((w) => (
            <option key={w} value={w}>{w}px</option>
          ))}
        </select>
        <button className="btn-ghost small" onClick={() => void screenshot()} title="Save chart as PNG">📷</button>
        <button className="btn-ghost small" onClick={fullscreen} title="Full screen">⛶</button>
      </div>

      <div className="chart-body">
        <div className="draw-toolbar">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              className={`tool-btn ${tool === t.id ? 'active' : ''}`}
              title={t.label}
              onClick={() => {
                setTool(t.id);
                setDraft(null);
              }}
            >
              {t.icon}
            </button>
          ))}
          <div className="tool-sep" />
          <button className={`tool-btn ${magnet ? 'active' : ''}`} title="Magnet: snap to open/high/low/close" onClick={() => setMagnet(!magnet)}>🧲</button>
          <button className={`tool-btn ${hidden ? 'active' : ''}`} title={hidden ? 'Show drawings' : 'Hide drawings'} onClick={() => setHidden(!hidden)}>{hidden ? '🙈' : '👁'}</button>
          <button
            className="tool-btn"
            title="Undo (Ctrl+Z)"
            disabled={!undo.length}
            onClick={() => {
              setDrawings(undo[undo.length - 1]!);
              setUndo((u) => u.slice(0, -1));
            }}
          >
            ↶
          </button>
          <button
            className="tool-btn"
            title="Delete selected (Del)"
            disabled={!selected}
            onClick={() => {
              mutate((ds) => ds.filter((x) => x.id !== selected));
              setSelected(null);
            }}
          >
            ⌫
          </button>
          <button className="tool-btn" title="Remove all drawings on this symbol" disabled={!drawings.length} onClick={() => window.confirm('Remove all drawings on this chart?') && mutate(() => [])}>
            🗑
          </button>
        </div>

        <div className="chart-area">
          <div className="chart-box" ref={boxRef} />
          {lg && (
            <div className="chart-legend mono small">
              <b>{symbol}</b> · {tf} ·{' '}
              <span className="muted">O</span> {fmt(lg.o)} <span className="muted">H</span> {fmt(lg.h)} <span className="muted">L</span> {fmt(lg.l)}{' '}
              <span className="muted">C</span> <span className={lg.c >= prevOf(lg) ? 'up' : 'down'}>{fmt(lg.c)} ({fmtPct((lg.c / prevOf(lg) - 1) * 100)})</span>{' '}
              <span className="muted">Vol</span> {fmtCompact(lg.v)}
            </div>
          )}
          {!raw && <div className="chart-loading muted">Loading candles…</div>}
          <svg
            className={`draw-layer ${drawing ? 'drawing' : ''}`}
            width={plotW}
            height={plotH}
            style={{ pointerEvents: tool === 'brush' ? 'all' : 'none' }}
            onPointerDown={onOverlayDown}
            onPointerMove={onOverlayMove}
            onPointerUp={onOverlayUp}
          >
            {!hidden && drawings.map((dr) => renderDrawing(dr))}
            {draft && renderDrawing(draft, true)}
          </svg>
        </div>
      </div>
      <div className="chart-foot muted tiny">
        {drawing ? `${TOOLS.find((t) => t.id === tool)?.label}: ${tool === 'brush' ? 'hold the mouse button and draw' : POINTS_NEEDED[tool as DrawTool] === 2 ? (draft ? 'click the second point' : 'click the first point') : 'click on the chart'} · Esc to cancel` : 'Scroll to zoom · drag to pan · pick a tool on the left to draw · click a drawing to select it, drag to move'}
        {' · '}History before the simulator start is synthetic.
      </div>
    </div>
  );
}
