/**
 * Free, no-registration TradingView embed widgets (official embed scripts). They show REAL TASE
 * market data (delayed, marked "D"), loaded by the browser straight from TradingView — the app
 * never copies or stores the data. The widget's own TradingView attribution is kept as required.
 */
import { useEffect, useRef } from 'react';

interface Props {
  /** Widget name, e.g. 'advanced-chart', 'screener', 'technical-analysis' */
  name: string;
  config: Record<string, unknown>;
  height?: number | string;
  className?: string;
}

export function TvWidget({ name, config, height = 400, className }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const key = `${name}|${JSON.stringify(config)}`;

  useEffect(() => {
    const host = ref.current;
    if (!host) return undefined;
    host.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'tradingview-widget-container';
    box.style.height = '100%';
    box.style.width = '100%';
    const inner = document.createElement('div');
    inner.className = 'tradingview-widget-container__widget';
    inner.style.height = '100%';
    box.appendChild(inner);
    const script = document.createElement('script');
    script.src = `https://s3.tradingview.com/external-embedding/embed-widget-${name}.js`;
    script.async = true;
    script.type = 'text/javascript';
    script.innerHTML = JSON.stringify({ colorTheme: 'dark', theme: 'dark', locale: 'en', isTransparent: true, width: '100%', height: '100%', ...config });
    box.appendChild(script);
    host.appendChild(box);
    return () => {
      host.innerHTML = '';
    };
  }, [key]);

  return <div ref={ref} className={`tv-widget ${className ?? ''}`} style={{ height }} />;
}

/** TradingView symbol for a TASE instrument in this app (equities only; ETFs/bonds here are simulated). */
export const tvSymbol = (symbol: string) => `TASE:${symbol}`;

export function TvAttribution() {
  return (
    <div className="tv-attr muted tiny">
      Real TASE data (delayed) by{' '}
      <a href="https://www.tradingview.com/" target="_blank" rel="noopener nofollow">
        TradingView
      </a>{' '}
      free widgets · shown as-is, not used by the simulator
    </div>
  );
}
