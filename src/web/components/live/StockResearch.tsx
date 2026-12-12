/**
 * Real-data views for one TASE stock (free TradingView widgets, no registration) and outbound links
 * to free public pages about it.
 */
import { tvSymbol, TvWidget } from './TvWidget';

export type ResearchView = 'chart' | 'tech' | 'company';

export function StockResearch({ symbol, view, height = 520 }: { symbol: string; view: ResearchView; height?: number }) {
  const sym = tvSymbol(symbol);
  if (view === 'chart')
    return (
      <TvWidget
        name="advanced-chart"
        config={{ symbol: sym, interval: 'D', timezone: 'Asia/Jerusalem', style: '1', allow_symbol_change: true, hide_side_toolbar: false, withdateranges: true, details: true, calendar: false, support_host: 'https://www.tradingview.com' }}
        height={height}
      />
    );
  if (view === 'tech')
    return (
      <div className="research-2">
        <TvWidget name="technical-analysis" config={{ symbol: sym, interval: '1D', showIntervalTabs: true, displayMode: 'single' }} height={height} />
        <TvWidget name="symbol-overview" config={{ symbols: [[sym + '|12M']], chartOnly: false, showVolume: true, dateRanges: ['1d|1', '1m|30', '3m|60', '12m|1D', '60m|1W', 'all|1M'] }} height={height} />
      </div>
    );
  return (
    <div className="research-2">
      <TvWidget name="symbol-profile" config={{ symbol: sym }} height={height} />
      <TvWidget name="financials" config={{ symbol: sym, displayMode: 'regular' }} height={height} />
    </div>
  );
}

/** Free public pages about a TASE stock (open in a new tab) */
export function ResearchLinks({ symbol, name }: { symbol: string; name: string }) {
  const q = encodeURIComponent(`${name} ${symbol}`);
  const links = [
    { label: 'TradingView', href: `https://www.tradingview.com/symbols/TASE-${symbol}/` },
    { label: 'Investing.com', href: `https://www.investing.com/search/?q=${encodeURIComponent(name)}` },
    { label: 'Google Finance', href: `https://www.google.com/finance/quote/${symbol}:TLV` },
    { label: 'Yahoo Finance', href: `https://finance.yahoo.com/quote/${symbol}.TA/` },
    { label: 'TASE site', href: 'https://market.tase.co.il/en/' },
    { label: 'Maya (filings)', href: 'https://maya.tase.co.il/en/' },
    { label: 'News', href: `https://news.google.com/search?q=${q}` },
  ];
  return (
    <div className="research-links small">
      <span className="muted">More about {symbol}:</span>
      {links.map((l) => (
        <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer">
          {l.label} ↗
        </a>
      ))}
    </div>
  );
}
