import { useEffect, useMemo, useState } from 'react';
import type { Instrument, Order, OrderPreview, OrderRequest, OrderType, Quote, SessionState, Side } from '../../shared/types';
import { phaseOrderPolicy, tickSizeFor } from '../../shared/tase-rules';
import { displayDecimals, displayStep, fmtIls, fmtQty, fromDisplay, getPriceUnit, PHASE_LABEL, toDisplay, unitLabel } from '../lib/format';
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
  { id: 'LIMIT', label: 'Limit (LMT)' },
  { id: 'MARKET', label: 'Market (MKT) / at the opening' },
  { id: 'STOP', label: 'Stop (STL)' },
  { id: 'STOP_LIMIT', label: 'Stop-Limit' },
  { id: 'TAL', label: 'TAL — at the closing price' },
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
  const needsLimit = type === 'LIMIT' || type === 'STOP_LIMIT';
  const needsStop = type === 'STOP' || type === 'STOP_LIMIT';
  const unit = getPriceUnit();
  const phase = quote?.phase ?? session?.phase;
  const refIls = quote ? (quote.closingPrice ?? quote.indicativePrice ?? quote.last) : 0;
  const tick = instrument ? tickSizeFor(refIls || 1, instrument.assetClass) : 0.01;
  const dec = instrument ? displayDecimals(instrument, tick) : 2;
  const step = instrument ? displayStep(instrument, tick) : 0.01;

  // Seed prices (in the display unit) when the instrument, order type or unit changes.
  useEffect(() => {
    if (!quote || !instrument) return;
    const offset = Math.max(tick, Math.round((refIls * 0.02) / tick) * tick);
    setLimit(toDisplay(refIls, instrument).toFixed(dec));
    setStop(toDisplay(side === 'BUY' ? refIls + offset : refIls - offset, instrument).toFixed(dec));
    // Intentionally keyed on symbol/type/unit only: live quote changes must not overwrite user input.
  }, [symbol, type, unit]);

  // Keep the selected type valid for the instrument's phase (pre-closing: LMT/TAL; TAL: TAL only).
  useEffect(() => {
    if (!phase || phaseOrderPolicy(type, phase).allowed) return;
    const fallback = (['LIMIT', 'TAL', 'MARKET'] as const).find((t) => phaseOrderPolicy(t, phase).allowed);
    if (fallback) setType(fallback);
  }, [phase, type]);

  const req: OrderRequest = useMemo(
    () => ({
      symbol,
      side,
      type,
      quantity: Number(qty),
      ...(needsLimit && limit !== '' && instrument ? { limitPrice: fromDisplay(Number(limit), instrument) } : {}),
      ...(needsStop && stop !== '' && instrument ? { stopPrice: fromDisplay(Number(stop), instrument) } : {}),
    }),
    [symbol, side, type, qty, limit, stop, needsLimit, needsStop, instrument, unit],
  );

  // Live pre-trade validation (debounced, refreshed periodically as the market moves).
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
        <span className="muted small">{phase ? PHASE_LABEL[phase] : ''}</span>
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
          {TYPES.map((t) => {
            const allowed = !phase || phaseOrderPolicy(t.id, phase).allowed;
            return (
              <option key={t.id} value={t.id} disabled={!allowed}>
                {t.label}
                {allowed ? '' : ' — not accepted in this phase'}
              </option>
            );
          })}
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
          <span>Stop price ({unitLabel(instrument)})</span>
          <input type="number" step={step} value={stop} onChange={(e) => setStop(e.target.value)} />
        </label>
      )}
      {needsLimit && (
        <label className="field">
          <span>Limit price ({unitLabel(instrument)}, tick {step})</span>
          <input type="number" step={step} value={limit} onChange={(e) => setLimit(e.target.value)} />
        </label>
      )}

      <div className="ticket-summary">
        <div className="kv">
          <span className="muted">Ref. price ({unitLabel(instrument)})</span>
          <span className="mono">{preview?.referencePrice != null ? toDisplay(preview.referencePrice, instrument).toFixed(dec) : '—'}</span>
        </div>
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
