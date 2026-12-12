/**
 * Pro chart: candles / bars / line / area / Heikin-Ashi, timeframes 1m–1W, volume, indicators
 * (SMA, EMA, Bollinger, VWAP, RSI, MACD) and drawing tools. Drawings are rendered inside the chart
 * canvas (DrawingLayer primitive) so they stay glued to candles while panning/zooming/scaling.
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
  type SeriesType,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Bar, BarsResponse, Instrument, Quote, SessionState } from '../../../shared/types';
import { buildCandles, chartDay, isIntraday, TF_SECONDS, TIMEFRAMES, type ChartBar, type Timeframe } from '../../lib/bars';
import { displayDecimals, displayStep, fmtCompact, fmtPct, fmtPrice, getPriceUnit, toDisplay } from '../../lib/format';
import { bollinger, ema, heikinAshi, macd, rsi, sma, vwap, type Series } from '../../lib/indicators';
import type { Response } from '../../lib/useTaseStream';
import { DrawingLayer, type Geo } from './DrawingLayer';
import { COLORS, loadDrawings, newId, POINTS_NEEDED, saveDrawings, TOOLS, type Anchor, type DrawTool, type Drawing, type ToolId, type XY } from './drawings';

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

const UP = '#26a69a';
const DOWN = '#ef5350';
const VOL_UP = 'rgba(38,166,154,0.28)';
const VOL_DOWN = 'rgba(239,83,80,0.28)';
/** Candles shown when a chart opens (fewer = wider, more readable candles) */
const INITIAL_BARS = 110;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SCROLL_ON = { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true };
const SCROLL_DRAWING = { mouseWheel: true, pressedMouseMove: false, horzTouchDrag: false, vertTouchDrag: false };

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

interface Doc {
  symbol: string;
  list: Drawing[];
}

export function TradingChart({ instrument, quote, session, request }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainRef = useRef<ISeriesApi<SeriesType> | null>(null);
  const extraRef = useRef<ISeriesApi<SeriesType>[]>([]);
  const layer = useMemo(() => new DrawingLayer(), []);

  const [tf, setTf] = useState<Timeframe>(() => loadPref('tf', '5m'));
  const [chartType, setChartType] = useState<ChartType>(() => loadPref('type', 'candles'));
  const [indicators, setIndicators] = useState<IndicatorId[]>(() => loadPref('ind', ['volume', 'sma20']));
  const [menu, setMenu] = useState<'none' | 'ind'>('none');
  const [tool, setTool] = useState<ToolId>('cursor');
  const [color, setColor] = useState<string>(() => loadPref('color', COLORS[0]!));
  const [width, setWidth] = useState<number>(() => loadPref('width', 2));
  const [magnet, setMagnet] = useState<boolean>(() => loadPref('magnet', false));
  const [keepTool, setKeepTool] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [doc, setDoc] = useState<Doc>(() => ({ symbol: instrument.symbol, list: loadDrawings(instrument.symbol) }));
  const [undo, setUndo] = useState<Drawing[][]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [editor, setEditor] = useState<{ x: number; y: number; anchor: Anchor; id: string | null; text: string } | null>(null);
  const [legend, setLegend] = useState<ChartBar | null>(null);
  const [raw, setRaw] = useState<{ symbol: string; intraday: Bar[]; daily: Bar[] } | null>(null);
  const rawRef = useRef(raw);
  rawRef.current = raw;

  const symbol = instrument.symbol;
  const unit = getPriceUnit();
  const d = useCallback((p: number) => toDisplay(p, instrument), [instrument, unit]);
  const drawings = doc.symbol === symbol ? doc.list : [];

  // ── Data: full load per symbol, then incremental polling ────────────────
  useEffect(() => {
    let cancelled = false;
    setRaw(null);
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

  // Drawings belong to a symbol: load on switch, save only the symbol they belong to.
  useEffect(() => {
    if (doc.symbol !== symbol) {
      setDoc({ symbol, list: loadDrawings(symbol) });
      setUndo([]);
      setSelected(null);
      cancelDraft();
    }
  }, [symbol]);
  useEffect(() => saveDrawings(doc.symbol, doc.list), [doc]);
  useEffect(() => savePref('tf', tf), [tf]);
  useEffect(() => savePref('type', chartType), [chartType]);
  useEffect(() => savePref('ind', indicators), [indicators]);
  useEffect(() => savePref('color', color), [color]);
  useEffect(() => savePref('width', width), [width]);
  useEffect(() => savePref('magnet', magnet), [magnet]);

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
      grid: { vertLines: { color: 'rgba(42,52,75,0.35)' }, horzLines: { color: 'rgba(42,52,75,0.55)' } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: '#64748b', labelBackgroundColor: '#334155' }, horzLine: { color: '#64748b', labelBackgroundColor: '#334155' } },
      rightPriceScale: { borderColor: '#232d42' },
      timeScale: { borderColor: '#232d42', timeVisible: true, secondsVisible: false, rightOffset: 8, minBarSpacing: 2 },
    });
    chartRef.current = chart;
    chart.subscribeCrosshairMove((p) => {
      const t = p.time === undefined ? null : Number(p.time);
      setLegend(t === null ? null : (shownRef.current.find((b) => b.t === t) ?? null));
    });
    return () => {
      chart.remove();
      chartRef.current = null;
      mainRef.current = null;
      extraRef.current = [];
    };
  }, []);

  const shownRef = useRef(shown);
  shownRef.current = shown;

  // ── Series setup (type / indicators / unit / symbol) ────────────────────
  const structureKey = `${symbol}|${tf}|${chartType}|${indicators.join(',')}|${unit}`;
  const appliedRef = useRef({ key: '', len: 0, firstT: 0 });

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    for (const s of extraRef.current) chart.removeSeries(s);
    extraRef.current = [];
    if (mainRef.current) {
      mainRef.current.detachPrimitive(layer);
      chart.removeSeries(mainRef.current);
    }

    const priceFormat = { type: 'price' as const, precision: displayDecimals(instrument), minMove: displayStep(instrument) };
    let main: ISeriesApi<SeriesType>;
    if (chartType === 'bars') main = chart.addSeries(BarSeries, { upColor: UP, downColor: DOWN, thinBars: false, priceFormat });
    else if (chartType === 'line') main = chart.addSeries(LineSeries, { color: '#3b82f6', lineWidth: 2, lineType: 2, lastPriceAnimation: 1, priceFormat });
    else if (chartType === 'area')
      main = chart.addSeries(AreaSeries, { lineColor: '#3b82f6', lineWidth: 2, lineType: 2, topColor: 'rgba(59,130,246,0.32)', bottomColor: 'rgba(59,130,246,0.01)', lastPriceAnimation: 1, priceFormat });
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
    main.attachPrimitive(layer);
    // Keep the lower part of the pane for the volume histogram, so candles and volume never overlap
    main.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: indicators.includes('volume') ? 0.24 : 0.06 } });
    mainRef.current = main;
    appliedRef.current = { key: '', len: 0, firstT: 0 };

    const extra: ISeriesApi<SeriesType>[] = [];
    const overlay = (c: string, style = LineStyle.Solid) =>
      chart.addSeries(LineSeries, { color: c, lineWidth: 1, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat });
    if (indicators.includes('volume')) {
      const v = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
      v.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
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
        chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - INITIAL_BARS), to: n + 8 });
      }
    } else {
      for (let i = Math.max(0, applied.len - 1); i < shown.length; i++) main.update(toMain(shown[i]!));
    }
    appliedRef.current = { key: structureKey, len: shown.length, firstT: shown[0]?.t ?? 0 };

    const closes = candles.map((b) => b.c);
    const line = (s: ISeriesApi<SeriesType> | undefined, vals: Series, scale = true) =>
      s?.setData(candles.map((b, i) => (vals[i] == null ? { time: t(b) } : { time: t(b), value: scale ? d(vals[i]!) : vals[i]! })));
    let k = 0;
    const next = () => extraRef.current[k++];
    if (indicators.includes('volume'))
      next()?.setData(candles.map((b) => ({ time: t(b), value: b.v, color: b.c >= b.o ? VOL_UP : VOL_DOWN })));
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
  }, [shown, candles, structureKey]);

  // ── Coordinates: chart time ↔ logical index ↔ pixels ────────────────────
  const times = useMemo(() => shown.map((b) => b.t), [shown]);
  const barSec = TF_SECONDS[tf];
  const dec = displayDecimals(instrument);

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

  const fmtTime = useCallback(
    (t: number) => {
      const x = new Date(t * 1000);
      const day = `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]} '${String(x.getUTCFullYear()).slice(2)}`;
      return isIntraday(tf) ? `${day}  ${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')}` : day;
    },
    [tf],
  );

  // Hand the current geometry to the drawing layer (re-rendered inside the chart frame).
  useEffect(() => {
    const geo: Geo = {
      timeToX: (time) => {
        const l = timeToLogical(time);
        const c = chartRef.current;
        return l === null || !c ? null : c.timeScale().logicalToCoordinate(l as Logical);
      },
      priceToY: (price) => mainRef.current?.priceToCoordinate(d(price)) ?? null,
      fmtPrice: (p) => fmtPrice(d(p), dec),
      fmtPriceDelta: (dp) => fmtPrice(d(dp), dec),
      fmtTime,
      barIndex: timeToLogical,
    };
    layer.setGeo(geo);
  }, [layer, timeToLogical, d, dec, fmtTime, structureKey]);

  // Push drawing state into the layer
  useEffect(() => {
    layer.set({ drawings, selected, hidden, interactive: tool === 'cursor' });
  }, [layer, drawings, selected, hidden, tool]);

  // ── Pixel → anchor (bar-snapped time, optional magnet to O/H/L/C) ───────
  const toAnchor = useCallback(
    (p: XY, opts: { snapBar: boolean; magnet: boolean }): Anchor | null => {
      const chart = chartRef.current;
      const main = mainRef.current;
      if (!chart || !main || !times.length) return null;
      const l = chart.timeScale().coordinateToLogical(p.x);
      const pr = main.coordinateToPrice(p.y);
      if (l === null || pr === null) return null;
      let logical = Number(l);
      let price = Number(pr) / (d(1) || 1);
      if (opts.snapBar || opts.magnet) logical = Math.round(logical);
      if (opts.magnet) {
        const i = Math.min(times.length - 1, Math.max(0, logical));
        if (logical === i) {
          const b = shown[i]!;
          let best = price;
          let bestDist = Infinity;
          for (const v of [b.o, b.h, b.l, b.c]) {
            const y = main.priceToCoordinate(d(v));
            if (y === null) continue;
            const dist = Math.abs(y - p.y);
            if (dist < bestDist) {
              bestDist = dist;
              best = v;
            }
          }
          if (bestDist < 40) price = best;
        }
      }
      return { time: logicalToTime(logical), price };
    },
    [times, shown, d, logicalToTime],
  );

  // ── Editing operations ──────────────────────────────────────────────────
  const docRef = useRef(doc);
  docRef.current = doc;
  const commitList = useCallback(
    (list: Drawing[], before: Drawing[] = docRef.current.list) => {
      setUndo((u) => [...u.slice(-79), before]);
      setDoc({ symbol: docRef.current.symbol, list });
    },
    [],
  );
  const undoLast = useCallback(() => {
    setUndo((u) => {
      if (!u.length) return u;
      setDoc({ symbol: docRef.current.symbol, list: u[u.length - 1]! });
      return u.slice(0, -1);
    });
  }, []);

  // Interaction state kept in refs so mouse moves never re-render React
  const live = useRef<{
    draft: Drawing | null;
    downAt: XY | null;
    brush: Drawing | null;
    drag: { id: string; handle: number | null; start: Anchor; startL: number; orig: Anchor[]; before: Drawing[]; moved: boolean; list?: Drawing[] } | null;
  }>({ draft: null, downAt: null, brush: null, drag: null });

  function cancelDraft() {
    live.current.draft = null;
    live.current.brush = null;
    live.current.downAt = null;
    layer.set({ draft: null, snap: null });
    setDrafting(false);
  }

  const opts = useRef({ tool, color, width, magnet, keepTool });
  opts.current = { tool, color, width, magnet, keepTool };

  const finishDrawing = useCallback(
    (dr: Drawing) => {
      commitList([...docRef.current.list, dr]);
      setSelected(dr.id);
      live.current.draft = null;
      live.current.downAt = null;
      layer.set({ draft: null });
      setDrafting(false);
      if (!opts.current.keepTool) setTool('cursor');
    },
    [commitList, layer],
  );

  // Chart panning is disabled while a drawing tool is active (wheel zoom still works)
  useEffect(() => {
    chartRef.current?.applyOptions({ handleScroll: tool === 'cursor' ? SCROLL_ON : SCROLL_DRAWING });
    if (tool === 'cursor') layer.set({ snap: null });
    cancelDraft();
  }, [tool]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const local = (e: PointerEvent | MouseEvent): XY => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const inPlot = (p: XY) => {
      const c = chartRef.current;
      if (!c) return false;
      return p.x >= 0 && p.y >= 0 && p.x <= c.timeScale().width() && p.y <= (c.panes()[0]?.getHeight() ?? 0);
    };
    const L = live.current;

    const pointFor = (p: XY, e: PointerEvent | MouseEvent, first?: Anchor): Anchor | null => {
      const a = toAnchor(p, { snapBar: true, magnet: opts.current.magnet || e.ctrlKey });
      if (a && first && e.shiftKey) a.price = first.price; // Shift: horizontal
      return a;
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const p = local(e);
      if (!inPlot(p)) return;
      const o = opts.current;
      if (o.tool === 'cursor') {
        const hit = layer.hit(p);
        if (!hit) {
          setSelected(null);
          return;
        }
        const dr = docRef.current.list.find((x) => x.id === hit.id);
        const start = toAnchor(p, { snapBar: false, magnet: false });
        if (!dr || !start) return;
        setSelected(hit.id);
        chartRef.current?.applyOptions({ handleScroll: SCROLL_DRAWING });
        L.drag = { id: hit.id, handle: hit.handle, start, startL: timeToLogical(start.time) ?? 0, orig: dr.points.map((x) => ({ ...x })), before: docRef.current.list, moved: false };
        e.preventDefault();
        return;
      }
      e.preventDefault();
      const tool = o.tool as DrawTool;
      if (tool === 'brush') {
        const a = toAnchor(p, { snapBar: false, magnet: false });
        if (!a) return;
        L.brush = { id: newId(), tool: 'brush', points: [a], color: o.color, width: o.width };
        layer.set({ draft: L.brush });
        return;
      }
      if (tool === 'text') {
        const a = toAnchor(p, { snapBar: false, magnet: false });
        if (a) setEditor({ x: p.x, y: p.y, anchor: a, id: null, text: '' });
        return;
      }
      const a = pointFor(p, e, L.draft?.points[0]);
      if (!a) return;
      if (POINTS_NEEDED[tool] === 1) {
        finishDrawing({ id: newId(), tool, points: [a], color: o.color, width: o.width });
        return;
      }
      if (!L.draft) {
        L.draft = { id: newId(), tool, points: [a, { ...a }], color: o.color, width: o.width };
        L.downAt = p;
        layer.set({ draft: L.draft });
        setDrafting(true);
      } else {
        finishDrawing({ ...L.draft, points: [L.draft.points[0]!, a] });
      }
    };

    const onMove = (e: PointerEvent) => {
      const p = local(e);
      const o = opts.current;
      if (L.drag) {
        const g = L.drag;
        const now = g.handle !== null ? pointFor(p, e) : toAnchor(p, { snapBar: false, magnet: false });
        if (!now) return;
        g.moved = true;
        const dL = Math.round((timeToLogical(now.time) ?? 0) - g.startL);
        const dP = now.price - g.start.price;
        const list = g.before.map((dr) => {
          if (dr.id !== g.id) return dr;
          if (g.handle !== null) return { ...dr, points: dr.points.map((x, i) => (i === g.handle ? now : x)) };
          return {
            ...dr,
            points: g.orig.map((x) => ({ time: logicalToTime((timeToLogical(x.time) ?? 0) + dL), price: x.price + dP })),
          };
        });
        g.list = list;
        layer.set({ drawings: list });
        return;
      }
      if (L.brush) {
        const a = toAnchor(p, { snapBar: false, magnet: false });
        if (!a) return;
        L.brush = { ...L.brush, points: [...L.brush.points, a] };
        layer.set({ draft: L.brush });
        return;
      }
      if (o.tool === 'cursor') {
        if (e.buttons === 0 && inPlot(p)) {
          const h = layer.hit(p)?.id ?? null;
          if (h !== layer.state.hovered) layer.set({ hovered: h });
        }
        return;
      }
      if (!inPlot(p)) {
        layer.set({ snap: null });
        return;
      }
      const a = pointFor(p, e, L.draft?.points[0]);
      if (!a) return;
      const sx = layer.state;
      const snapXY = { x: chartRef.current?.timeScale().logicalToCoordinate((timeToLogical(a.time) ?? 0) as Logical) ?? p.x, y: mainRef.current?.priceToCoordinate(d(a.price)) ?? p.y };
      if (L.draft) {
        L.draft = { ...L.draft, points: [L.draft.points[0]!, a] };
        layer.set({ draft: L.draft, snap: snapXY });
      } else if (o.tool !== 'brush' && o.tool !== 'text') {
        if (!sx.snap || sx.snap.x !== snapXY.x || sx.snap.y !== snapXY.y) layer.set({ snap: snapXY });
      }
    };

    const onUp = (e: PointerEvent) => {
      const p = local(e);
      if (L.drag) {
        const g = L.drag;
        L.drag = null;
        if (opts.current.tool === 'cursor') chartRef.current?.applyOptions({ handleScroll: SCROLL_ON });
        if (g.moved && g.list) commitList(g.list, g.before);
        return;
      }
      if (L.brush) {
        const b = L.brush;
        L.brush = null;
        layer.set({ draft: null });
        if (b.points.length > 2) finishDrawing(b);
        return;
      }
      // Press-drag-release also draws a 2-point shape (click-click works too)
      if (L.draft && L.downAt && Math.hypot(p.x - L.downAt.x, p.y - L.downAt.y) > 6) {
        const a = pointFor(p, e, L.draft.points[0]);
        if (a) finishDrawing({ ...L.draft, points: [L.draft.points[0]!, a] });
      }
      L.downAt = null;
    };

    const onDbl = (e: MouseEvent) => {
      if (opts.current.tool !== 'cursor') return;
      const p = local(e);
      const hit = layer.hit(p);
      const dr = hit && docRef.current.list.find((x) => x.id === hit.id);
      if (dr?.tool === 'text') setEditor({ x: p.x, y: p.y, anchor: dr.points[0]!, id: dr.id, text: dr.text ?? '' });
    };

    const onLeave = () => {
      if (layer.state.hovered) layer.set({ hovered: null });
      if (layer.state.snap && !L.draft) layer.set({ snap: null });
    };

    el.addEventListener('pointerdown', onDown, true);
    el.addEventListener('dblclick', onDbl);
    el.addEventListener('pointerleave', onLeave);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      el.removeEventListener('pointerdown', onDown, true);
      el.removeEventListener('dblclick', onDbl);
      el.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [layer, toAnchor, timeToLogical, logicalToTime, d, commitList, finishDrawing]);

  // Keyboard: Delete, Escape, Ctrl+Z
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
        commitList(docRef.current.list.filter((x) => x.id !== selected));
        setSelected(null);
      } else if (e.key === 'Escape') {
        cancelDraft();
        setSelected(null);
        setTool('cursor');
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undoLast();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, commitList, undoLast]);

  const commitText = (text: string) => {
    const ed = editor;
    setEditor(null);
    if (!ed) return;
    const t = text.trim();
    if (ed.id) {
      commitList(t ? docRef.current.list.map((x) => (x.id === ed.id ? { ...x, text: t } : x)) : docRef.current.list.filter((x) => x.id !== ed.id));
    } else if (t) {
      finishDrawing({ id: newId(), tool: 'text', points: [ed.anchor], color, width, text: t });
    }
  };

  // ── Toolbar actions ─────────────────────────────────────────────────────
  const screenshot = () => {
    const chart = chartRef.current;
    if (!chart) return;
    const canvas = chart.takeScreenshot(); // drawings are part of the chart canvas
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
  const recolor = (c: string) => {
    setColor(c);
    if (selected) commitList(docRef.current.list.map((x) => (x.id === selected ? { ...x, color: c } : x)));
  };
  const rewidth = (w: number) => {
    setWidth(w);
    if (selected) commitList(docRef.current.list.map((x) => (x.id === selected ? { ...x, width: w } : x)));
  };

  const fmt = (p: number) => fmtPrice(d(p), dec);
  const lg = legend ?? shown[shown.length - 1] ?? null;
  const prevOf = (b: ChartBar) => {
    const i = shown.indexOf(b);
    return i > 0 ? shown[i - 1]!.c : b.o;
  };
  const drawing = tool !== 'cursor';
  const selDrawing = drawings.find((x) => x.id === selected) ?? null;
  let group = 0;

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
            <button key={c} className={`swatch ${color === c ? 'active' : ''}`} style={{ background: c }} onClick={() => recolor(c)} />
          ))}
        </div>
        <select value={width} title="Line width (also applies to the selected drawing)" onChange={(e) => rewidth(Number(e.target.value))}>
          {[1, 2, 3, 4].map((w) => (
            <option key={w} value={w}>{w}px</option>
          ))}
        </select>
        <button className="btn-ghost small" onClick={screenshot} title="Save chart as PNG">PNG</button>
        <button className="btn-ghost small" onClick={fullscreen} title="Full screen">⛶</button>
      </div>

      <div className="chart-body">
        <div className="draw-toolbar">
          {TOOLS.map((t) => {
            const sep = t.group !== group;
            group = t.group;
            return (
              <div key={t.id} className="tool-cell">
                {sep && <div className="tool-sep" />}
                <button
                  className={`tool-btn ${tool === t.id ? 'active' : ''}`}
                  title={t.label}
                  onClick={() => {
                    setTool(t.id === tool && t.id !== 'cursor' ? 'cursor' : t.id);
                    setSelected(null);
                  }}
                >
                  {t.icon}
                </button>
              </div>
            );
          })}
          <div className="tool-sep" />
          <button className={`tool-btn ${magnet ? 'active' : ''}`} title="Magnet: snap points to open / high / low / close (hold Ctrl for a one-off snap)" onClick={() => setMagnet(!magnet)}>🧲</button>
          <button className={`tool-btn ${keepTool ? 'active' : ''}`} title="Keep drawing mode (draw several shapes in a row)" onClick={() => setKeepTool(!keepTool)}>🔒</button>
          <button className={`tool-btn ${hidden ? 'active' : ''}`} title={hidden ? 'Show drawings' : 'Hide drawings'} onClick={() => setHidden(!hidden)}>{hidden ? '🙈' : '👁'}</button>
          <button className="tool-btn" title="Undo (Ctrl+Z)" disabled={!undo.length} onClick={undoLast}>↶</button>
          <button className="tool-btn" title="Remove all drawings on this symbol" disabled={!drawings.length} onClick={() => window.confirm('Remove all drawings on this chart?') && commitList([])}>🗑</button>
        </div>

        <div className={`chart-area ${drawing ? 'drawing' : ''}`}>
          <div className="chart-box" ref={boxRef} />
          {lg && (
            <div className="chart-legend mono small">
              <b>{symbol}</b> · {tf} ·{' '}
              <span className="muted">O</span> {fmt(lg.o)} <span className="muted">H</span> {fmt(lg.h)} <span className="muted">L</span> {fmt(lg.l)}{' '}
              <span className="muted">C</span> <span className={lg.c >= prevOf(lg) ? 'up' : 'down'}>{fmt(lg.c)} ({fmtPct((lg.c / prevOf(lg) - 1) * 100)})</span>{' '}
              <span className="muted">Vol</span> {fmtCompact(lg.v)}
            </div>
          )}
          {selDrawing && !drawing && (
            <div className="float-bar">
              {COLORS.map((c) => (
                <button key={c} className={`swatch ${selDrawing.color === c ? 'active' : ''}`} style={{ background: c }} title="Colour" onClick={() => recolor(c)} />
              ))}
              <select value={selDrawing.width} title="Line width" onChange={(e) => rewidth(Number(e.target.value))}>
                {[1, 2, 3, 4].map((w) => (
                  <option key={w} value={w}>{w}px</option>
                ))}
              </select>
              <button
                className="tool-btn"
                title="Duplicate"
                onClick={() => {
                  const copy = { ...selDrawing, id: newId(), points: selDrawing.points.map((x) => ({ time: x.time + barSec * 5, price: x.price })) };
                  commitList([...docRef.current.list, copy]);
                  setSelected(copy.id);
                }}
              >
                ⧉
              </button>
              <button
                className="tool-btn"
                title="Delete (Del)"
                onClick={() => {
                  commitList(docRef.current.list.filter((x) => x.id !== selDrawing.id));
                  setSelected(null);
                }}
              >
                🗑
              </button>
            </div>
          )}
          {editor && (
            <input
              className="text-editor"
              style={{ left: editor.x, top: editor.y - 14, color }}
              autoFocus
              defaultValue={editor.text}
              placeholder="Type a note, Enter to place"
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitText(e.currentTarget.value);
                else if (e.key === 'Escape') setEditor(null);
              }}
              onBlur={(e) => commitText(e.currentTarget.value)}
            />
          )}
          {!raw && <div className="chart-loading muted">Loading candles…</div>}
        </div>
      </div>
      <div className="chart-foot muted tiny">
        {drawing
          ? `${TOOLS.find((t) => t.id === tool)?.label}: ${
              tool === 'brush'
                ? 'hold the mouse button and draw'
                : tool === 'text'
                  ? 'click where the note should go'
                  : POINTS_NEEDED[tool as DrawTool] === 2
                    ? drafting
                      ? 'click the second point'
                      : 'click and drag, or click two points'
                    : 'click on the chart'
            } · points snap to candles${magnet ? ' and O/H/L/C (magnet)' : ''} · Shift = horizontal · Esc to cancel`
          : 'Wheel = zoom · drag = pan · click a drawing to select, drag to move, drag a point to reshape · double-click a note to edit · Del / Ctrl+Z'}
        {' · '}History before the simulator start is synthetic.
      </div>
    </div>
  );
}
