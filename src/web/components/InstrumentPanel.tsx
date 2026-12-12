import type { Instrument, PerformanceRefs, Quote, SessionState } from '../../shared/types';
import { changeFor, PctBadge, PERIODS } from './Watchlist';
import { END_OF_DAY_HALT } from '../../shared/types';
import { displayStep, fmtCompact, fmtCountdown, fmtIls, fmtPct, fmtPrice, fmtQty, PHASE_LABEL, pxFormatter, signClass, unitLabel } from '../lib/format';
import type { Response } from '../lib/useTaseStream';
import { TradingChart } from './chart/TradingChart';
import { ResearchLinks, StockResearch, type ResearchView } from './live/StockResearch';
import { TvAttribution } from './live/TvWidget';
import { useEffect, useState } from 'react';

const CHART_TABS: { id: 'sim' | ResearchView; label: string; title: string }[] = [
  { id: 'sim', label: 'Simulator chart', title: 'Chart of the simulated market you trade in (drawing tools, indicators)' },
  { id: 'chart', label: 'Real chart', title: 'Real TASE price chart (TradingView widget, delayed)' },
  { id: 'tech', label: 'Technicals', title: 'Real technical-analysis summary and price overview' },
  { id: 'company', label: 'Company', title: 'Company profile and financials' },
];

const GROUP_LABEL ={ A: 'opening group A', B: 'opening group B', BOND: 'bonds (opening 09:55–09:56)' } as const;

interface Props {
  instrument: Instrument | undefined;
  quote: Quote | undefined;
  perf: PerformanceRefs;
  session: SessionState | null;
  simulator: boolean;
  onShock: (pct: number) => void;
  request: <T>(msg: { type: 'getBars'; symbol: string; since?: number }) => Promise<Response<T>>;
}

export function InstrumentPanel({ instrument, quote, perf, session, simulator, onShock, request }: Props) {
  const [tab, setTab] = useState<'sim' | ResearchView>(() => {
    try {
      const v = localStorage.getItem('chartTab');
      return v === 'chart' || v === 'tech' || v === 'company' ? v : 'sim';
    } catch {
      return 'sim';
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('chartTab', tab);
    } catch {
      /* ignore */
    }
  }, [tab]);
  if (!instrument || !quote) return <section className="panel center-panel muted">Select an instrument</section>;
  const px = pxFormatter(instrument);
  const maxQty = Math.max(1, ...quote.depth.bids.map((l) => l.qty), ...quote.depth.asks.map((l) => l.qty));
  const haltLeft = quote.halt && session ? quote.halt.until - session.now : null;

  return (
    <section className="panel center-panel">
      <div className="inst-head">
        <div>
          <div className="inst-title">
            {instrument.symbol}
            <span className="muted inst-name">{instrument.name}</span>
            {instrument.nameHe && <span className="muted he" dir="rtl">{instrument.nameHe}</span>}
          </div>
          <div className="small muted">
            {instrument.assetClass}
            {instrument.sector ? ` · ${instrument.sector}` : ''}
            {instrument.indices.length ? ` · ${instrument.indices.join(', ')}` : ''}
            {` · ${GROUP_LABEL[instrument.tradingGroup]}`}
            {` · prices in ${unitLabel(instrument)}, tick ${displayStep(instrument)}`}
          </div>
          <div className="small">
            <span className="tag">{PHASE_LABEL[quote.phase]}</span>
          </div>
          <div className="perf-strip">
            {PERIODS.map((p) => {
              const ch = changeFor(quote, perf, instrument.symbol, p.id);
              return (
                <span key={p.id} className="perf-item" title={p.title}>
                  <span className="muted tiny">{p.label}</span> <PctBadge pct={ch.pct} theoretical={ch.theoretical} />
                </span>
              );
            })}
          </div>
        </div>
        <div className="inst-price">
          <div className="big mono">{px(quote.last)}</div>
          <div className={`mono ${signClass(quote.change)}`}>
            {quote.change > 0 ? '+' : ''}
            {px(quote.change)} ({fmtPct(quote.changePct)})
          </div>
        </div>
        <div className="stats">
          <div><span className="muted">Open</span> <span className="mono">{px(quote.open)}</span></div>
          <div><span className="muted">High</span> <span className="mono">{px(quote.high)}</span></div>
          <div><span className="muted">Low</span> <span className="mono">{px(quote.low)}</span></div>
          <div><span className="muted">Base</span> <span className="mono">{px(quote.prevClose)}</span></div>
          <div><span className="muted">Volume</span> <span className="mono">{fmtCompact(quote.volume)}</span></div>
          <div><span className="muted">Turnover</span> <span className="mono">₪{fmtCompact(quote.turnover)}</span></div>
          {quote.indicativePrice !== null && (
            <div><span className="muted">Theoretical</span> <span className="mono accent">{px(quote.indicativePrice)}</span></div>
          )}
          {quote.closingPrice !== null && (
            <div><span className="muted">Closing</span> <span className="mono accent">{px(quote.closingPrice)}</span></div>
          )}
        </div>
      </div>

      {quote.halt && (
        <div className="halt-banner">
          ⛔ <b>{quote.halt.scope === 'MARKET' ? 'TA-35 CIRCUIT BREAKER' : 'VOLATILITY INTERRUPTION'}</b> — {quote.halt.reason}. Market orders blocked.
          {quote.halt.until >= END_OF_DAY_HALT ? (
            <> No further trading today.</>
          ) : haltLeft !== null && haltLeft > 0 ? (
            <> Re-opening auction in <span className="mono">{fmtCountdown(haltLeft)}</span></>
          ) : null}
        </div>
      )}

      {instrument.assetClass === 'EQUITY' && (
        <div className="chart-tabs">
          {CHART_TABS.map((t) => (
            <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)} title={t.title}>
              {t.label}
            </button>
          ))}
          <span className="spacer" />
          {tab !== 'sim' && <span className="tag tag-dual">REAL TASE DATA · delayed</span>}
        </div>
      )}
      {tab === 'sim' || instrument.assetClass !== 'EQUITY' ? (
        <TradingChart instrument={instrument} quote={quote} session={session} request={request} />
      ) : (
        <div className="research-box">
          <StockResearch symbol={instrument.symbol} view={tab} />
          <TvAttribution />
        </div>
      )}
      {instrument.assetClass === 'EQUITY' && <ResearchLinks symbol={instrument.symbol} name={instrument.name} />}

      <div className="center-bottom">
        <div className="book">
          <div className="panel-head">
            <h3>Order book</h3>
            <span className="muted small">
              spread {px(quote.spread)}
              {quote.last > 0 ? ` (${((quote.spread / quote.last) * 10_000).toFixed(1)} bps)` : ''}
            </span>
          </div>
          <table className="grid book-table">
            <thead>
              <tr>
                <th className="r">Bid qty</th>
                <th className="r">Bid</th>
                <th>Ask</th>
                <th>Ask qty</th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: Math.max(quote.depth.bids.length, quote.depth.asks.length) }, (_, i) => {
                const b = quote.depth.bids[i];
                const a = quote.depth.asks[i];
                return (
                  <tr key={i}>
                    <td className="r mono depth-cell">
                      {b && <span className="bar bar-bid" style={{ width: `${(b.qty / maxQty) * 100}%` }} />}
                      <span className="rel">{b ? fmtQty(b.qty) : ''}</span>
                    </td>
                    <td className="r mono up">{b ? px(b.price) : ''}</td>
                    <td className="mono down">{a ? px(a.price) : ''}</td>
                    <td className="mono depth-cell">
                      {a && <span className="bar bar-ask" style={{ width: `${(a.qty / maxQty) * 100}%` }} />}
                      <span className="rel">{a ? fmtQty(a.qty) : ''}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {simulator && (
            <div className="shock-row">
              <span className="muted small">Simulator:</span>
              <button className="btn-ghost small" onClick={() => onShock(-8)} title="Inject a −8% price shock (triggers a TASE volatility interruption)">⚡ Shock −8%</button>
              <button className="btn-ghost small" onClick={() => onShock(8)} title="Inject a +8% price shock (triggers a TASE volatility interruption)">⚡ Shock +8%</button>
            </div>
          )}
        </div>

        {quote.dual && instrument.dualListed && (
          <div className="dual">
            <div className="panel-head">
              <h3>Dual listing</h3>
              <span className={`tag ${quote.dual.usMarketOpen ? 'tag-open' : 'tag-closed'}`}>
                {instrument.dualListed.venue} {quote.dual.usMarketOpen ? 'OPEN' : 'CLOSED'}
              </span>
            </div>
            <div className="kv"><span className="muted">{instrument.dualListed.venue}: {instrument.dualListed.usSymbol}</span><span className="mono">${fmtPrice(quote.dual.usPrice)}</span></div>
            <div className="kv"><span className="muted">USD/ILS</span><span className="mono">{quote.dual.fxUsdIls.toFixed(4)}</span></div>
            <div className="kv"><span className="muted">US parity (₪)</span><span className="mono">{fmtIls(quote.dual.parityIls)}</span></div>
            <div className="kv"><span className="muted">TASE premium</span><span className={`mono ${signClass(quote.dual.premiumPct)}`}>{fmtPct(quote.dual.premiumPct)}</span></div>
          </div>
        )}
      </div>
    </section>
  );
}
