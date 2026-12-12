/**
 * Trading screen in REAL-DATA mode: every number on it is real TASE market data (delayed), shown via
 * free TradingView widgets — selected stock quote, interactive chart with TradingView's own drawing
 * tools and indicators, technical analysis, company profile/financials, and a live quote board for
 * all TA-35 and TA-90 stocks. Paper trading stays in Simulator mode (widgets are view-only).
 */
import { useMemo, useState } from 'react';
import type { Instrument } from '../../../shared/types';
import { ResearchLinks, StockResearch, type ResearchView } from './StockResearch';
import { TvAttribution, tvSymbol, TvWidget } from './TvWidget';

type Filter = 'ALL' | 'TA35' | 'TA90' | 'DUAL';

const VIEWS: { id: ResearchView; label: string }[] = [
  { id: 'chart', label: 'Chart' },
  { id: 'tech', label: 'Technicals' },
  { id: 'company', label: 'Company & financials' },
];

interface Props {
  instruments: Instrument[];
  selected: string;
  onSelect: (symbol: string) => void;
  onSimulator: () => void;
}

export function RealTrading({ instruments, selected, onSelect, onSimulator }: Props) {
  const stocks = useMemo(() => instruments.filter((i) => i.assetClass === 'EQUITY'), [instruments]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('ALL');
  const [view, setView] = useState<ResearchView>('chart');
  const current = stocks.find((s) => s.symbol === selected) ?? stocks[0];
  const symbol = current?.symbol ?? selected;

  const rows = stocks.filter((i) => {
    if (filter === 'TA35' && !i.indices.includes('TA-35')) return false;
    if (filter === 'TA90' && !i.indices.includes('TA-90')) return false;
    if (filter === 'DUAL' && !i.dualListed) return false;
    const q = query.trim().toLowerCase();
    return !q || [i.symbol, i.name, i.nameHe ?? '', i.sector ?? ''].some((s) => s.toLowerCase().includes(q));
  });

  const board = useMemo(
    () => ({
      showSymbolLogo: true,
      symbolsGroups: [
        { name: 'TA-35', symbols: stocks.filter((s) => s.indices.includes('TA-35')).map((s) => ({ name: tvSymbol(s.symbol), displayName: s.symbol })) },
        { name: 'TA-90', symbols: stocks.filter((s) => s.indices.includes('TA-90')).map((s) => ({ name: tvSymbol(s.symbol), displayName: s.symbol })) },
        {
          name: 'Indices & FX',
          symbols: [
            { name: 'TASE:TA35', displayName: 'TA-35' },
            { name: 'TASE:TA125', displayName: 'TA-125' },
            { name: 'TASE:TA90', displayName: 'TA-90' },
            { name: 'TASE:TABANKS5', displayName: 'TA-Banks5' },
            { name: 'FX_IDC:USDILS', displayName: 'USD/ILS' },
            { name: 'FX_IDC:EURILS', displayName: 'EUR/ILS' },
          ],
        },
      ],
    }),
    [stocks],
  );

  return (
    <div className="real-trading">
      <TvWidget
        name="ticker-tape"
        config={{
          symbols: [
            { proName: 'TASE:TA35', title: 'TA-35' },
            { proName: 'TASE:TA125', title: 'TA-125' },
            { proName: 'TASE:TA90', title: 'TA-90' },
            { proName: 'FX_IDC:USDILS', title: 'USD/ILS' },
            ...stocks.filter((s) => s.indices.includes('TA-35')).slice(0, 15).map((s) => ({ proName: tvSymbol(s.symbol) })),
          ],
          displayMode: 'adaptive',
          showSymbolLogo: true,
        }}
        height={46}
      />
      <div className="real-layout">
        <section className="panel real-list">
          <div className="panel-head">
            <h2>Stocks</h2>
            <span className="muted small">{rows.length}</span>
          </div>
          <input className="search" placeholder="Search symbol, name, שם, sector…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="chips">
            {(['ALL', 'TA35', 'TA90', 'DUAL'] as const).map((f) => (
              <button key={f} className={`chip ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>
                {f === 'ALL' ? 'All' : f === 'TA35' ? 'TA-35' : f === 'TA90' ? 'TA-90' : 'Dual-Listed'}
              </button>
            ))}
          </div>
          <div className="scroll">
            {rows.map((i) => (
              <div key={i.symbol} className={`real-row clickable ${i.symbol === symbol ? 'selected' : ''}`} onClick={() => onSelect(i.symbol)}>
                <div className="sym">
                  {i.symbol}
                  {i.dualListed && <span className="tag tag-dual">DL</span>}
                  <span className="muted tiny he" dir="rtl">{i.nameHe}</span>
                </div>
                <div className="muted tiny">
                  {i.name} · {i.sector}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="panel real-center">
          <TvWidget name="symbol-info" config={{ symbol: tvSymbol(symbol) }} height={235} />
          <div className="chart-tabs">
            {VIEWS.map((v) => (
              <button key={v.id} className={`tab ${view === v.id ? 'active' : ''}`} onClick={() => setView(v.id)}>
                {v.label}
              </button>
            ))}
            <span className="spacer" />
            <span className="tag tag-dual">REAL TASE DATA · delayed</span>
          </div>
          <StockResearch symbol={symbol} view={view} height={600} />
          {current && <ResearchLinks symbol={symbol} name={current.name} />}
        </section>

        <aside className="panel real-side">
          <div className="panel-head">
            <h2>Technical rating</h2>
          </div>
          <TvWidget name="technical-analysis" config={{ symbol: tvSymbol(symbol), interval: '1D', showIntervalTabs: true, displayMode: 'single' }} height={430} />
          <div className="real-note small">
            <b>Paper trading</b>
            <div className="muted">
              Buying and selling with the virtual ₪250,000 account runs on the exchange simulator. The real-data widgets are view-only, so orders cannot execute at these prices.
            </div>
            <button className="btn-ghost small" onClick={onSimulator}>
              Switch to Simulator to trade →
            </button>
          </div>
        </aside>

        <section className="panel real-board">
          <div className="panel-head">
            <h2>Real quotes · all stocks</h2>
            <span className="muted small">TA-35 · TA-90 · indices & shekel</span>
          </div>
          <TvWidget name="market-quotes" config={board} height={640} />
        </section>
      </div>
      <TvAttribution />
    </div>
  );
}
