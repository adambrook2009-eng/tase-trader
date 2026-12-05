import { useMemo, useState } from 'react';
import type { Instrument, Quote } from '../../shared/types';
import { fmtCompact, fmtPct, getPriceUnit, PHASE_LABEL, pxFormatter, signClass } from '../lib/format';
import { PriceCell } from './PriceCell';

type Filter = 'ALL' | 'EQUITY' | 'DUAL' | 'ETF' | 'BOND';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'ALL', label: 'All' },
  { id: 'EQUITY', label: 'Equities' },
  { id: 'DUAL', label: 'Dual-Listed' },
  { id: 'ETF', label: 'ETFs' },
  { id: 'BOND', label: 'Bonds' },
];

interface Props {
  instruments: Instrument[];
  quotes: Record<string, Quote>;
  selected: string;
  onSelect: (symbol: string) => void;
}

export function Watchlist({ instruments, quotes, selected, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('ALL');

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return instruments.filter((i) => {
      if (filter === 'EQUITY' && i.assetClass !== 'EQUITY') return false;
      if (filter === 'DUAL' && !i.dualListed) return false;
      if (filter === 'ETF' && i.assetClass !== 'ETF') return false;
      if (filter === 'BOND' && i.assetClass !== 'BOND') return false;
      if (!q) return true;
      return [i.symbol, i.name, i.nameHe ?? '', i.sector ?? '', i.dualListed?.usSymbol ?? ''].some((s) => s.toLowerCase().includes(q));
    });
  }, [instruments, query, filter]);

  return (
    <section className="panel watchlist">
      <div className="panel-head">
        <h2>Watchlist</h2>
        <span className="muted small">{rows.length} instruments</span>
      </div>
      <input className="search" placeholder="Search symbol, name, שם, sector…" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="chips">
        {FILTERS.map((f) => (
          <button key={f.id} className={`chip ${filter === f.id ? 'active' : ''}`} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>
      <div className="scroll">
        <table className="grid">
          <thead>
            <tr>
              <th>Symbol</th>
              <th className="r" title="Shares & ETFs: agorot (as quoted on TASE) or ₪; bonds: per ₪100 nominal">Last ({getPriceUnit() === 'AG' ? 'ag' : '₪'})</th>
              <th className="r">Chg%</th>
              <th className="r">Vol</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => {
              const q = quotes[i.symbol];
              const fmt = pxFormatter(i);
              return (
                <tr key={i.symbol} className={`clickable ${selected === i.symbol ? 'selected' : ''}`} onClick={() => onSelect(i.symbol)}>
                  <td>
                    <div className="sym">
                      {i.symbol}
                      {i.dualListed && <span className="tag tag-dual" title={`${i.dualListed.venue}: ${i.dualListed.usSymbol}`}>DL</span>}
                      {q?.halt && <span className="tag tag-halt" title={q.halt.reason}>{q.halt.scope === 'MARKET' ? 'HALT' : 'INTERRUPT'}</span>}
                      {q && !q.halt && (q.phase === 'PRE_OPENING' || q.phase === 'OPENING_AUCTION') && (
                        <span className="tag" title={PHASE_LABEL[q.phase]}>PRE</span>
                      )}
                    </div>
                    <div className="muted tiny ellipsis">{i.name}</div>
                  </td>
                  <td className="r">
                    {q?.indicativePrice != null ? (
                      <span title="Theoretical (indicative) auction price" className="muted">
                        <PriceCell value={q.indicativePrice} fmt={fmt} className="italic" />
                      </span>
                    ) : (
                      <PriceCell value={q?.last ?? null} fmt={fmt} />
                    )}
                  </td>
                  <td className={`r mono ${signClass(q?.change ?? 0)}`}>{fmtPct(q?.changePct)}</td>
                  <td className="r mono muted">{q ? fmtCompact(q.volume) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
