import { useMemo, useState } from 'react';
import type { Fill, Instrument, Order, PortfolioSnapshot } from '../../shared/types';
import { TERMINAL_STATUSES } from '../../shared/types';
import { fmtIls, fmtPct, fmtPrice, fmtQty, fmtSignedIls, fmtTime, LIQUIDITY_LABEL, pxFormatter, signClass, STATUS_CLASS } from '../lib/format';

type Tab = 'positions' | 'open' | 'history' | 'fills' | 'tax';

interface Props {
  orders: Record<string, Order>;
  fills: Fill[];
  portfolio: PortfolioSnapshot | null;
  instruments: Instrument[];
  onCancel: (orderId: string) => void;
  onSelect: (symbol: string) => void;
}

export function Blotter({ orders, fills, portfolio, instruments, onCancel, onSelect }: Props) {
  const [tab, setTab] = useState<Tab>('positions');
  const byId = useMemo(() => new Map(instruments.map((i) => [i.symbol, i])), [instruments]);
  /** Price in the instrument's display unit (agorot / ₪ / per ₪100 nominal) */
  const px = (s: string, p: number) => {
    const inst = byId.get(s);
    return inst ? pxFormatter(inst)(p) : fmtPrice(p);
  };

  const all = Object.values(orders).sort((a, b) => b.createdAt - a.createdAt);
  const open = all.filter((o) => !TERMINAL_STATUSES.includes(o.status));
  const done = all.filter((o) => TERMINAL_STATUSES.includes(o.status));
  const tape = [...fills].reverse();
  const p = portfolio;

  const tabs: { id: Tab; label: string }[] = [
    { id: 'positions', label: `Positions (${p?.positions.filter((x) => x.qty > 0).length ?? 0})` },
    { id: 'open', label: `Open orders (${open.length})` },
    { id: 'history', label: `Order history (${done.length})` },
    { id: 'fills', label: `Executions (${fills.length})` },
    { id: 'tax', label: 'P&L & Tax' },
  ];

  return (
    <section className="panel blotter">
      {p && (
        <div className="account">
          <Stat label="Equity" value={fmtIls(p.equity)} />
          <Stat label="Cash" value={fmtIls(p.cash)} />
          <Stat label="Reserved" value={fmtIls(p.reservedCash)} />
          <Stat label="Buying power" value={fmtIls(p.buyingPower)} />
          <Stat label="Unrealised P&L" value={fmtSignedIls(p.unrealizedPnl)} cls={signClass(p.unrealizedPnl)} />
          <Stat label="Realised P&L" value={fmtSignedIls(p.realizedPnl)} cls={signClass(p.realizedPnl)} />
          <Stat label="Fees paid" value={fmtIls(p.totalFees)} />
          <Stat label={`Est. CGT ${p.tax.taxYear} (${Math.round(p.tax.rate * 100)}%)`} value={fmtIls(p.tax.estimatedTax)} cls="accent" />
        </div>
      )}

      <div className="tabs">
        {tabs.map((t) => (
          <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </div>

      <div className="scroll">
        {tab === 'positions' && (
          <table className="grid">
            <thead>
              <tr>
                <th>Symbol</th><th className="r">Qty</th><th className="r">Avg cost</th><th className="r">Last</th>
                <th className="r">Market value</th><th className="r">Unrealised</th><th className="r">%</th><th className="r">Realised</th>
              </tr>
            </thead>
            <tbody>
              {(p?.positions ?? []).map((x) => (
                <tr key={x.symbol} className="clickable" onClick={() => onSelect(x.symbol)}>
                  <td className="sym">{x.symbol}</td>
                  <td className="r mono">{fmtQty(x.qty)}</td>
                  <td className="r mono" title="Average cost per unit in ₪, including buy commissions">{x.qty ? fmtIls(x.avgPrice, 4) : '—'}</td>
                  <td className="r mono">{px(x.symbol, x.marketPrice)}</td>
                  <td className="r mono">{fmtIls(x.marketValue)}</td>
                  <td className={`r mono ${signClass(x.unrealizedPnl)}`}>{fmtSignedIls(x.unrealizedPnl)}</td>
                  <td className={`r mono ${signClass(x.unrealizedPnl)}`}>{x.qty ? fmtPct(x.unrealizedPnlPct) : '—'}</td>
                  <td className={`r mono ${signClass(x.realizedPnl)}`}>{fmtSignedIls(x.realizedPnl)}</td>
                </tr>
              ))}
              {!p?.positions.length && <Empty cols={8} text="No positions yet — place an order from the ticket." />}
            </tbody>
          </table>
        )}

        {(tab === 'open' || tab === 'history') && (
          <table className="grid">
            <thead>
              <tr>
                <th>Time (IST)</th><th>Symbol</th><th>Side</th><th>Type</th><th className="r">Qty</th><th className="r">Filled</th>
                <th className="r">Limit / Stop</th><th className="r">Avg px</th><th>Status</th><th>Detail</th>{tab === 'open' && <th />}
              </tr>
            </thead>
            <tbody>
              {(tab === 'open' ? open : done).map((o) => (
                <tr key={o.id}>
                  <td className="mono muted">{fmtTime(o.createdAt)}</td>
                  <td className="sym clickable" onClick={() => onSelect(o.symbol)}>{o.symbol}</td>
                  <td className={o.side === 'BUY' ? 'up' : 'down'}>{o.side}</td>
                  <td>{o.type === 'MARKET' ? 'MKT' : o.type === 'LIMIT' ? 'LMT' : o.type.replace('_', '-')}</td>
                  <td className="r mono">{fmtQty(o.quantity)}</td>
                  <td className="r mono">{fmtQty(o.filledQty)}</td>
                  <td className="r mono">{[o.limitPrice, o.stopPrice].filter((x) => x !== undefined).map((x) => px(o.symbol, x!)).join(' / ') || '—'}</td>
                  <td className="r mono">{o.avgFillPrice !== null ? px(o.symbol, o.avgFillPrice) : '—'}</td>
                  <td><span className={`status ${STATUS_CLASS[o.status]}`}>{o.status.replace(/_/g, ' ')}</span></td>
                  <td className="muted small reason" title={[o.statusReason, ...o.warnings].filter(Boolean).join('\n')}>{o.statusReason ?? o.warnings[0] ?? ''}</td>
                  {tab === 'open' && (
                    <td><button className="btn-ghost tiny" onClick={() => onCancel(o.id)}>Cancel</button></td>
                  )}
                </tr>
              ))}
              {(tab === 'open' ? open : done).length === 0 && <Empty cols={11} text={tab === 'open' ? 'No working orders.' : 'No completed orders.'} />}
            </tbody>
          </table>
        )}

        {tab === 'fills' && (
          <table className="grid">
            <thead>
              <tr><th>Time (IST)</th><th>Symbol</th><th>Side</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Notional</th><th className="r">Fee</th><th>Liquidity</th></tr>
            </thead>
            <tbody>
              {tape.map((f) => (
                <tr key={f.id} className="fill-row">
                  <td className="mono muted">{fmtTime(f.ts)}</td>
                  <td className="sym">{f.symbol}</td>
                  <td className={f.side === 'BUY' ? 'up' : 'down'}>{f.side}</td>
                  <td className="r mono">{fmtQty(f.qty)}</td>
                  <td className="r mono">{px(f.symbol, f.price)}</td>
                  <td className="r mono">{fmtIls(f.qty * f.price)}</td>
                  <td className="r mono">{fmtIls(f.fee)}</td>
                  <td><span className="tag">{LIQUIDITY_LABEL[f.liquidity]}</span></td>
                </tr>
              ))}
              {tape.length === 0 && <Empty cols={8} text="No executions yet." />}
            </tbody>
          </table>
        )}

        {tab === 'tax' && p && (
          <div className="tax">
            <div className="tax-cards">
              <Stat label="Realised nominal gain" value={fmtSignedIls(p.tax.realizedNominalGain)} cls={signClass(p.tax.realizedNominalGain)} />
              <Stat label="Exempt inflationary amount" value={fmtIls(p.tax.inflationaryAmount)} />
              <Stat label="Real gain (net)" value={fmtSignedIls(p.tax.realizedRealGain)} cls={signClass(p.tax.realizedRealGain)} />
              <Stat label="Net taxable gain" value={fmtIls(p.tax.netTaxableGain)} />
              <Stat label={`Estimated tax @ ${Math.round(p.tax.rate * 100)}%`} value={fmtIls(p.tax.estimatedTax)} cls="accent" />
              <Stat label="Loss to carry forward" value={fmtIls(p.tax.lossCarryForward)} />
            </div>
            <p className="disclaimer">⚠ {p.tax.disclaimer}</p>
            <table className="grid">
              <thead>
                <tr><th>Sold (IST)</th><th>Symbol</th><th className="r">Qty</th><th className="r">Cost basis</th><th className="r">Net proceeds</th><th className="r">Nominal</th><th className="r">Inflation adj.</th><th className="r">Real gain</th></tr>
              </thead>
              <tbody>
                {[...p.realizedTrades].reverse().map((t, i) => (
                  <tr key={`${t.sellTs}-${i}`}>
                    <td className="mono muted">{fmtTime(t.sellTs)}</td>
                    <td className="sym">{t.symbol}</td>
                    <td className="r mono">{fmtQty(t.qty)}</td>
                    <td className="r mono">{fmtIls(t.costBasis)}</td>
                    <td className="r mono">{fmtIls(t.proceeds)}</td>
                    <td className={`r mono ${signClass(t.nominalGain)}`}>{fmtSignedIls(t.nominalGain)}</td>
                    <td className="r mono">{fmtIls(t.inflationaryAmount)}</td>
                    <td className={`r mono ${signClass(t.realGain)}`}>{fmtSignedIls(t.realGain)}</td>
                  </tr>
                ))}
                {p.realizedTrades.length === 0 && <Empty cols={8} text="No realised trades this session." />}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function Stat({ label, value, cls = '' }: { label: string; value: string; cls?: string }) {
  return (
    <div className="stat">
      <div className="muted tiny">{label}</div>
      <div className={`mono ${cls}`}>{value}</div>
    </div>
  );
}

function Empty({ cols, text }: { cols: number; text: string }) {
  return (
    <tr>
      <td colSpan={cols} className="empty muted">{text}</td>
    </tr>
  );
}
