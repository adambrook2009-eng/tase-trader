import { useEffect, useMemo, useState } from 'react';
import type { Instrument, Order, OrderPreview, OrderRequest, OrderType, Quote, SessionState, Side } from '../../shared/types';
import { decimalsForTick, fmtIls, fmtQty, PHASE_LABEL } from '../lib/format';
import type { Response } from '../lib/useTaseStream';

interface Props {
  instrument: Instrument | undefined;
  quote: Quote | undefined;
  session: SessionState | null;
  buyingPower: number;
  positionQty: number;
  taxRate: number;
  request: <T>(msg: { type: 'previewOrder' | 'placeOrder'; order: OrderRequest }) => Promise<Response<T>>;
  onResult: (ok: boolean, message: string) => void;
}

const TYPES: { id: OrderType; label: string }[] = [
  { id: 'MARKET', label: 'Market' },
  { id: 'LIMIT', label: 'Limit' },
  { id: 'STOP', label: 'Stop' },
  { id: 'STOP_LIMIT', label: 'Stop-Limit' },
  { id: 'TAL', label: 'TAL (at close)' },
];

export function OrderTicket({ instrument, quote, session, buyingPower, positionQty, taxRate, request, onResult }: Props) {
  const [side, setSide] = useState<Side>('BUY');
  const [type, setType] = useState<OrderType>('LIMIT');
  const [qty, setQty] = useState('100');
  const [limit, setLimit] = useState('');
  const [stop, setStop] = useState('');
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [busy, setBusy] = useState(false);

  const symbol = instrument?.symbol ?? '';
  const dec = instrument ? decimalsForTick(instrument.tickSize) : 2;
  const needsLimit = type === 'LIMIT' || type === 'STOP_LIMIT';
  const needsStop = type === 'STOP' || type === 'STOP_LIMIT';

  // Seed prices from the market when the instrument or order type changes.
  useEffect(() => {
    if (!quote) return;
    const ref = quote.closingPrice ?? quote.indicativePrice ?? quote.last;
    setLimit(ref.toFixed(dec));
    const tick = instrument?.tickSize ?? 0.01;
    const offset = Math.max(tick, Math.round((ref * 0.02) / tick) * tick);
    setStop((side === 'BUY' ? ref + offset : ref - offset).toFixed(dec));
    // Intentionally keyed on symbol/type only: live quote changes must not overwrite user input.
  }, [symbol, type]);

  // Auto-select TAL-friendly defaults when the TAL phase starts.
  useEffect(() => {
    if (session?.phase === 'TAL' && (type === 'STOP' || type === 'STOP_LIMIT')) setType('TAL');
  }, [session?.phase, type]);

  const req: OrderRequest = useMemo(
    () => ({
      symbol,
      side,
      type,
      quantity: Number(qty),
      ...(needsLimit && limit !== '' ? { limitPrice: Number(limit) } : {}),
      ...(needsStop && stop !== '' ? { stopPrice: Number(stop) } : {}),
    }),
    [symbol, side, type, qty, limit, stop, needsLimit, needsStop],
  );

  // Live pre-trade validation (debounced, refreshed periodically as the market moves).
  const phase = session?.phase;
  useEffect(() => {
    if (!symbol) return undefined;
    let cancelled = false;
    const run = () =>
      request<OrderPreview>({ type: 'previewOrder', order: req }).then((r) => {
        if (!cancelled && r.ok && r.data) setPreview(r.data);
      });
    const t = setTimeout(run, 150);
    const iv = setInterval(run, 2000);
    return () => {
      cancelled = true;
      clearTimeout(t);
      clearInterval(iv);
    };
  }, [req, symbol, phase, request]);

  const submit = async () => {
    setBusy(true);
    const r = await request<Order>({ type: 'placeOrder', order: req });
    setBusy(false);
    const o = r.data;
    if (r.ok && o) onResult(true, `${o.side} ${fmtQty(o.quantity)} ${o.symbol} ${o.type} → ${o.status}${o.statusReason ? ` (${o.statusReason})` : ''}`);
    else onResult(false, r.error ?? 'Order rejected');
  };

  if (!instrument) return <section className="panel ticket muted">Select an instrument</section>;

  return (
    <section className="panel ticket">
      <div className="panel-head">
        <h2>Order ticket</h2>
        <span className="muted small">{session ? PHASE_LABEL[session.phase] : ''}</span>
      </div>

      <div className="ticket-symbol">
        <b>{instrument.symbol}</b> <span className="muted small">{instrument.name}</span>
      </div>

      <div className="side-toggle">
        <button className={`side-btn buy ${side === 'BUY' ? 'active' : ''}`} onClick={() => setSide('BUY')}>Buy</button>
        <button className={`side-btn sell ${side === 'SELL' ? 'active' : ''}`} onClick={() => setSide('SELL')}>Sell</button>
      </div>

      <label className="field">
        <span>Order type</span>
        <select value={type} onChange={(e) => setType(e.target.value as OrderType)}>
          {TYPES.map((t) => (
            <option key={t.id} value={t.id}>{t.label}</option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Quantity {instrument.lotSize > 1 ? `(lot ${instrument.lotSize})` : ''}</span>
        <input type="number" min={instrument.lotSize} step={instrument.lotSize} value={qty} onChange={(e) => setQty(e.target.value)} />
      </label>
      <div className="quick-qty">
        {[10, 100, 500, 1000].map((q) => (
          <button key={q} className="btn-ghost tiny" onClick={() => setQty(String(q))}>{q}</button>
        ))}
        {side === 'SELL' && positionQty > 0 && (
          <button className="btn-ghost tiny" onClick={() => setQty(String(positionQty))}>All ({fmtQty(positionQty)})</button>
        )}
      </div>

      {needsStop && (
        <label className="field">
          <span>Stop price</span>
          <input type="number" step={instrument.tickSize} value={stop} onChange={(e) => setStop(e.target.value)} />
        </label>
      )}
      {needsLimit && (
        <label className="field">
          <span>Limit price</span>
          <input type="number" step={instrument.tickSize} value={limit} onChange={(e) => setLimit(e.target.value)} />
        </label>
      )}

      <div className="ticket-summary">
        <div className="kv"><span className="muted">Ref. price</span><span className="mono">{preview?.referencePrice != null ? preview.referencePrice.toFixed(dec) : '—'}</span></div>
        <div className="kv"><span className="muted">Est. notional</span><span className="mono">{fmtIls(preview?.estNotional)}</span></div>
        <div className="kv"><span className="muted">Est. commission</span><span className="mono">{fmtIls(preview?.estFees)}</span></div>
        <div className="kv"><span className="muted">{side === 'BUY' ? 'Est. total cost' : 'Est. net proceeds'}</span><span className="mono bold">{fmtIls(preview?.estTotal)}</span></div>
        {side === 'SELL' && preview?.taxImpact && (
          <>
            <div className="kv"><span className="muted">Est. realised gain</span><span className="mono">{fmtIls(preview.taxImpact.estRealizedGain)}</span></div>
            <div className="kv" title="Marginal Israeli capital-gains tax estimate (net of this year's losses). Not tax advice.">
              <span className="muted">Est. tax impact ({Math.round(taxRate * 100)}%)</span>
              <span className="mono">{fmtIls(preview.taxImpact.estTax)}</span>
            </div>
          </>
        )}
        <div className="kv"><span className="muted">Buying power</span><span className="mono">{fmtIls(buyingPower)}</span></div>
        <div className="kv"><span className="muted">Position</span><span className="mono">{fmtQty(positionQty)}</span></div>
      </div>

      {preview && (
        <div className="checks">
          {preview.check.errors.map((e) => (
            <div key={e} className="check err">✖ {e}</div>
          ))}
          {preview.check.warnings.map((w) => (
            <div key={w} className="check warn">⚠ {w}</div>
          ))}
          {preview.check.ok && preview.check.warnings.length === 0 && <div className="check ok">✔ Pre-trade checks passed</div>}
        </div>
      )}

      <button className={`submit ${side === 'BUY' ? 'buy' : 'sell'}`} disabled={busy || !preview?.check.ok} onClick={submit}>
        {busy ? 'Sending…' : `${side === 'BUY' ? 'Buy' : 'Sell'} ${instrument.symbol}`}
      </button>
    </section>
  );
}
