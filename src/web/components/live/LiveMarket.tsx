/**
 * "Real market" page: free, no-registration live TASE information via TradingView embed widgets —
 * ticker tape, Israeli stock screener, most active / gainers / losers, heatmaps, economic calendar
 * and ILS exchange rates.
 */
import { useState } from 'react';
import { ResearchLinks, StockResearch, type ResearchView } from './StockResearch';
import { TvAttribution, TvWidget } from './TvWidget';

const TAPE = [
  { proName: 'TASE:TA35', title: 'TA-35' },
  { proName: 'TASE:TA125', title: 'TA-125' },
  { proName: 'TASE:TA90', title: 'TA-90' },
  { proName: 'FX_IDC:USDILS', title: 'USD/ILS' },
  { proName: 'FX_IDC:EURILS', title: 'EUR/ILS' },
  { proName: 'TASE:TEVA' },
  { proName: 'TASE:ESLT' },
  { proName: 'TASE:LUMI' },
  { proName: 'TASE:POLI' },
  { proName: 'TASE:NICE' },
  { proName: 'TASE:TSEM' },
  { proName: 'TASE:DSCT' },
  { proName: 'TASE:MZTF' },
];

const SCREENS = [
  { id: 'most_capitalized', label: 'Largest' },
  { id: 'volume_leaders', label: 'Most active' },
  { id: 'top_gainers', label: 'Gainers' },
  { id: 'top_losers', label: 'Losers' },
  { id: 'high_dividend', label: 'High dividend' },
  { id: 'overbought', label: 'Overbought' },
  { id: 'oversold', label: 'Oversold' },
];

const COLUMNS = [
  { id: 'overview', label: 'Overview' },
  { id: 'performance', label: 'Performance' },
  { id: 'valuation', label: 'Valuation' },
  { id: 'dividends', label: 'Dividends' },
  { id: 'margins', label: 'Margins' },
  { id: 'income_statement', label: 'Income' },
  { id: 'balance_sheet', label: 'Balance sheet' },
  { id: 'oscillators', label: 'Oscillators' },
  { id: 'moving_averages', label: 'Moving averages' },
];

export function LiveMarket({ onTrade, known }: { onTrade: (symbol: string) => void; known: (symbol: string) => boolean }) {
  const [screen, setScreen] = useState('most_capitalized');
  const [column, setColumn] = useState('overview');
  const [heat, setHeat] = useState<'TA35' | 'AllIL'>('TA35');
  const [heatColor, setHeatColor] = useState('change');
  const [input, setInput] = useState('');
  const [lookup, setLookup] = useState('TEVA');
  const [view, setView] = useState<ResearchView>('chart');

  return (
    <div className="live-market">
      <TvWidget name="ticker-tape" config={{ symbols: TAPE, displayMode: 'adaptive', showSymbolLogo: true }} height={46} />

      <div className="live-grid">
        <section className="panel live-screener">
          <div className="panel-head">
            <h2>TASE stock screener</h2>
            <div className="live-controls">
              <select value={screen} onChange={(e) => setScreen(e.target.value)} title="Screen">
                {SCREENS.map((s) => (
                  <option key={s.id} value={s.id}>{s.label}</option>
                ))}
              </select>
              <select value={column} onChange={(e) => setColumn(e.target.value)} title="Columns">
                {COLUMNS.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
            </div>
          </div>
          <TvWidget name="screener" config={{ market: 'israel', defaultScreen: screen, defaultColumn: column, showToolbar: true }} height={560} />
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Most active · Gainers · Losers</h2>
          </div>
          <TvWidget name="hotlists" config={{ exchange: 'TASE', dateRange: '1D', showChart: true, showSymbolLogo: true }} height={560} />
        </section>

        <section className="panel live-heat">
          <div className="panel-head">
            <h2>Heatmap</h2>
            <div className="live-controls">
              {(['TA35', 'AllIL'] as const).map((h) => (
                <button key={h} className={`chip ${heat === h ? 'active' : ''}`} onClick={() => setHeat(h)}>
                  {h === 'TA35' ? 'TA-35' : 'All TASE'}
                </button>
              ))}
              <select value={heatColor} onChange={(e) => setHeatColor(e.target.value)} title="Colour by">
                <option value="change">Change today</option>
                <option value="Perf.W">1 week</option>
                <option value="Perf.1M">1 month</option>
                <option value="Perf.YTD">Year to date</option>
                <option value="Perf.Y">1 year</option>
              </select>
            </div>
          </div>
          <TvWidget
            name="stock-heatmap"
            config={{ dataSource: heat, exchanges: [], grouping: 'sector', blockSize: 'market_cap_basic', blockColor: heatColor, hasTopBar: false, isZoomEnabled: true, hasSymbolTooltip: true }}
            height={520}
          />
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Economic calendar · Israel & US</h2>
          </div>
          <TvWidget name="events" config={{ importanceFilter: '-1,0,1', countryFilter: 'il,us' }} height={520} />
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Shekel exchange rates</h2>
          </div>
          <TvWidget name="forex-cross-rates" config={{ currencies: ['ILS', 'USD', 'EUR', 'GBP', 'JPY', 'CHF'] }} height={360} />
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Indices</h2>
          </div>
          <TvWidget
            name="market-quotes"
            config={{
              symbolsGroups: [
                { name: 'Tel Aviv', symbols: [{ name: 'TASE:TA35', displayName: 'TA-35' }, { name: 'TASE:TA125', displayName: 'TA-125' }, { name: 'TASE:TA90', displayName: 'TA-90' }, { name: 'TASE:TABANKS5', displayName: 'TA-Banks5' }] },
                { name: 'World', symbols: [{ name: 'FOREXCOM:SPXUSD', displayName: 'S&P 500' }, { name: 'FOREXCOM:NSXUSD', displayName: 'Nasdaq 100' }, { name: 'TVC:DXY', displayName: 'Dollar index' }, { name: 'TVC:UKOIL', displayName: 'Brent oil' }, { name: 'TVC:GOLD', displayName: 'Gold' }] },
              ],
              showSymbolLogo: true,
            }}
            height={360}
          />
        </section>

        <section className="panel live-lookup">
          <div className="panel-head">
            <h2>Any TASE stock: real chart, analysis and company data</h2>
            <form
              className="live-controls"
              onSubmit={(e) => {
                e.preventDefault();
                const s = input.trim().toUpperCase().replace(/^TASE:/, '');
                if (s) setLookup(s);
              }}
            >
              <input className="search" style={{ margin: 0, width: 170 }} placeholder="TASE symbol, e.g. SAE" value={input} onChange={(e) => setInput(e.target.value)} />
              <button className="btn-ghost small" type="submit">Show</button>
              {(['chart', 'tech', 'company'] as const).map((v) => (
                <button key={v} type="button" className={`chip ${view === v ? 'active' : ''}`} onClick={() => setView(v)}>
                  {v === 'chart' ? 'Chart' : v === 'tech' ? 'Technicals' : 'Company'}
                </button>
              ))}
              {known(lookup) && (
                <button type="button" className="btn-ghost small" onClick={() => onTrade(lookup)} title="Open in the trading screen (simulator)">
                  Trade {lookup} (sim) →
                </button>
              )}
            </form>
          </div>
          <StockResearch symbol={lookup} view={view} height={560} />
          <ResearchLinks symbol={lookup} name={lookup} />
        </section>
      </div>
      <TvAttribution />
    </div>
  );
}
