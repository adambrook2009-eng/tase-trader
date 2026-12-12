import { useMemo, useState } from 'react';
import type { Instrument, PerformanceRefs, PerfPeriod, Quote } from '../../shared/types';
import { fmtCompact, getPriceUnit, PHASE_LABEL, pxFormatter } from '../lib/format';
import { PriceCell } from './PriceCell';

type Filter = 'ALL' | 'TA35' | 'TA90' | 'DUAL' | 'ETF' | 'BOND';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'ALL', label: 'All' },
  { id: 'TA35', label: 'TA-35' },
  { id: 'TA90', label: 'TA-90' },
  { id: 'DUAL', label: 'Dual-Listed' },
  { id: 'ETF', label: 'ETFs' },
  { id: 'BOND', label: 'Bonds' },
];

export type Period = '1D' | PerfPeriod;
export const PERIODS: { id: Period; label: string; title: string }[] = [
  { id: '1D', label: '1D', title: 'Today vs the base price (theoretical change before the opening)' },
  { id: '1W', label: '1W', title: 'Change over 5 trading days' },
  { id: '1M', label: '1M', title: 'Change over 21 trading days' },
  { id: '3M', label: '3M', title: 'Change over 63 trading days' },
  { id: 'YTD', label: 'YTD', title: 'Change since the last close of the previous year' },
  { id: '1Y', label: '1Y', title: 'Change over 252 trading days' },
];

type SortKey = 'none' | 'symbol' | 'pct' | 'vol';

/** Change % for a period; `theoretical` when it uses the indicative auction price. */
export function changeFor(q: Quote | undefined, refs: PerformanceRefs, symbol: string, period: Period): { pct: number | null; theoretical: boolean } {
  if (!q) return { pct: null, theoretical: false };
  const theoretical = q.indicativePrice != null && q.open === null;
  const price = theoretical ? q.indicativePrice! : q.last;
  const ref = period === '1D' ? q.prevClose : refs[symbol]?.[period];
  if (!ref || !price) return { pct: null, theoretical };
  return { pct: (price / ref - 1) * 100, theoretical };
}

export function PctBadge({ pct, theoretical = false, title }: { pct: number | null; theoretical?: boolean; title?: string }) {
  if (pct === null) return <span className="pct-badge pct-flat">—</span>;
  const r = Math.round(pct * 100) / 100;
  const cls = r > 0 ? 'pct-up' : r < 0 ? 'pct-down' : 'pct-flat';
  return (
    <span className={`pct-badge ${cls} ${theoretical ? 'pct-theo' : ''}`} title={title ?? (theoretical ? 'Theoretical change (auction indicative price)' : undefined)}>
      {r > 0 ? '▲' : r < 0 ? '▼' : ''}
      {Math.abs(r).toFixed(2)}%
    </span>
  );
}

interface Props {
  instruments: Instrument[];
  quotes: Record<string, Quote>;
  perf: PerformanceRefs;
  selected: string;
  onSelect: (symbol: string) => void;
}

export function Watchlist({ instruments, quotes, perf, selected, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('ALL');
  const [period, setPeriod] = useState<Period>(() => {
    try {
      const v = localStorage.getItem('wlPeriod');
      return PERIODS.some((p) => p.id === v) ? (v as Period) : '1D';
    } catch {
      return '1D';
    }
  });
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'none', dir: -1 });

  const pickPeriod = (p: Period) => {
    setPeriod(p);
    try {
      localStorage.setItem('wlPeriod', p);
    } catch {
      /* ignore */
    }
  };
  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key !== key ? { key, dir: key === 'symbol' ? 1 : -1 } : s.dir === (key === 'symbol' ? 1 : -1) ? { key, dir: s.dir === 1 ? -1 : 1 } : { key: 'none', dir: -1 }));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return instruments.filter((i) => {
      if (filter === 'TA35' && !i.indices.includes('TA-35')) return false;
      if (filter === 'TA90' && !i.indices.includes('TA-90')) return false;
      if (filter === 'DUAL' && !i.dualListed) return false;
      if (filter === 'ETF' && i.assetClass !== 'ETF') return false;
      if (filter === 'BOND' && i.assetClass !== 'BOND') return false;
      if (!q) return true;
      return [i.symbol, i.name, i.nameHe ?? '', i.sector ?? '', i.dualListed?.usSymbol ?? ''].some((s) => s.toLowerCase().includes(q));
    });
  }, [instruments, query, filter]);

  const rows = filtered.map((i) => ({ i, q: quotes[i.symbol], ch: changeFor(quotes[i.symbol], perf, i.symbol, period) }));
  if (sort.key !== 'none') {
    const val = (r: (typeof rows)[number]) => (sort.key === 'pct' ? (r.ch.pct ?? -Infinity) : sort.key === 'vol' ? (r.q?.turnover ?? 0) : 0);
    rows.sort((a, b) => (sort.key === 'symbol' ? a.i.symbol.localeCompare(b.i.symbol) * sort.dir : (val(a) - val(b)) * sort.dir));
  }
  const ups = rows.filter((r) => (r.ch.pct ?? 0) > 0.004).length;
  const downs = rows.filter((r) => (r.ch.pct ?? 0) < -0.004).length;
  const arrow = (k: SortKey) => (sort.key === k ? (sort.dir === 1 ? ' ▲' : ' ▼') : '');

  return (
    <section className="panel watchlist">
      <div className="panel-head">
        <h2>Watchlist</h2>
        <span className="muted small">
          {rows.length} · <span className="up">▲{ups}</span> <span className="down">▼{downs}</span>
          <button className={`period-btn ${sort.key === 'vol' ? 'active' : ''}`} title="Sort by turnover (most active)" onClick={() => toggleSort('vol')}>
            Active{arrow('vol')}
          </button>
        </span>
      </div>
      <input className="search" placeholder="Search symbol, name, שם, sector…" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="chips">
        {FILTERS.map((f) => (
          <button key={f.id} className={`chip ${filter === f.id ? 'active' : ''}`} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>
      <div className="period-bar">
        <span className="muted tiny">Change:</span>
        {PERIODS.map((p) => (
          <button key={p.id} className={`period-btn ${period === p.id ? 'active' : ''}`} title={p.title} onClick={() => pickPeriod(p.id)}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="scroll">
        <table className="grid">
          <thead>
            <tr>
              <th className="sortable" onClick={() => toggleSort('symbol')}>Symbol{arrow('symbol')}</th>
              <th className="r" title="Shares & ETFs: agorot (as quoted on TASE) or ₪; bonds: per ₪100 nominal">Last ({getPriceUnit() === 'AG' ? 'ag' : '₪'})</th>
              <th className="r sortable" title="Click to sort: top gainers / losers" onClick={() => toggleSort('pct')}>
                {period}%{arrow('pct')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ i, q, ch }) => {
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
                  <td className="r">
                    <PctBadge pct={ch.pct} theoretical={ch.theoretical} />
                    <div className="tiny muted mono" title="Volume">{q?.volume ? fmtCompact(q.volume) : ''}</div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
