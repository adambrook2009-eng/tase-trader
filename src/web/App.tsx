import { useCallback, useEffect, useMemo, useState } from 'react';
import { Blotter } from './components/Blotter';
import { InstrumentPanel } from './components/InstrumentPanel';
import { LiveMarket } from './components/live/LiveMarket';
import { RealTrading } from './components/live/RealTrading';
import { OrderTicket } from './components/OrderTicket';
import { Toasts, type Toast } from './components/Toasts';
import { TopBar } from './components/TopBar';
import { Watchlist } from './components/Watchlist';
import type { PerformanceRefs } from '../shared/types';
import { setPriceUnit, type PriceUnit } from './lib/format';
import { useTaseStream } from './lib/useTaseStream';

let localToastSeq = 0;

function savedUnit(): PriceUnit {
  try {
    return localStorage.getItem('priceUnit') === 'ILS' ? 'ILS' : 'AG';
  } catch {
    return 'AG';
  }
}

export function App() {
  const { state, request, dismissAlert } = useTaseStream();
  const [selected, setSelected] = useState('TEVA');
  const [unit, setUnit] = useState<PriceUnit>(savedUnit);
  // Module-level display setting read by the formatters; set before children render.
  setPriceUnit(unit);
  const changeUnit = (u: PriceUnit) => {
    setUnit(u);
    try {
      localStorage.setItem('priceUnit', u);
    } catch {
      /* storage unavailable */
    }
  };
  const [localToasts, setLocalToasts] = useState<Toast[]>([]);
  const [view, setView] = useState<'trade' | 'live'>(() => {
    try {
      return localStorage.getItem('view') === 'live' ? 'live' : 'trade';
    } catch {
      return 'trade';
    }
  });
  const changeView = (v: 'trade' | 'live') => {
    setView(v);
    try {
      localStorage.setItem('view', v);
    } catch {
      /* storage unavailable */
    }
  };

  // Trading-screen data mode: REAL (delayed TASE data via widgets, default) or SIM (paper trading on the simulator)
  const [dataMode, setDataMode] = useState<'real' | 'sim'>(() => {
    try {
      return localStorage.getItem('dataMode') === 'sim' ? 'sim' : 'real';
    } catch {
      return 'real';
    }
  });
  const changeDataMode = (m: 'real' | 'sim') => {
    setDataMode(m);
    try {
      localStorage.setItem('dataMode', m);
    } catch {
      /* storage unavailable */
    }
  };
  const realScreen = view === 'live' || dataMode === 'real';

  useEffect(() => {
    if (state.instruments.length && !state.instruments.some((i) => i.symbol === selected)) setSelected(state.instruments[0]!.symbol);
  }, [state.instruments, selected]);

  // Multi-period performance references (week / month / year…); refreshed per session and every minute
  const [perf, setPerf] = useState<PerformanceRefs>({});
  const connected = state.status === 'open';
  useEffect(() => {
    if (!connected) return undefined;
    let live = true;
    const load = () =>
      request<PerformanceRefs>({ type: 'getPerformance' }).then((r) => {
        if (live && r.ok && r.data) setPerf(r.data);
      });
    void load();
    const iv = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(iv);
    };
  }, [connected, request, state.session?.localDate, state.session?.phase === 'CLOSED']);

  const instrument = state.instruments.find((i) => i.symbol === selected);
  const quote = state.quotes[selected];
  const position = state.portfolio?.positions.find((p) => p.symbol === selected);

  const notify = useCallback((ok: boolean, title: string, message: string) => {
    const id = `L${++localToastSeq}`;
    setLocalToasts((t) => [...t, { id, level: ok ? 'success' : 'error', title, message }]);
  }, []);

  const dismiss = useCallback(
    (id: string) => {
      if (id.startsWith('L')) setLocalToasts((t) => t.filter((x) => x.id !== id));
      else dismissAlert(id);
    },
    [dismissAlert],
  );

  const toasts = useMemo<Toast[]>(() => [...state.alerts.map((a) => ({ id: a.id, level: a.level, title: a.symbol ? `${a.title} · ${a.symbol}` : a.title, message: a.message })), ...localToasts], [state.alerts, localToasts]);

  const cancel = async (orderId: string) => {
    const r = await request({ type: 'cancelOrder', orderId });
    if (!r.ok) notify(false, 'Cancel failed', r.error ?? 'Unknown error');
  };

  const shock = async (pct: number) => {
    const r = await request({ type: 'simShock', symbol: selected, pct });
    if (!r.ok) notify(false, 'Shock failed', r.error ?? 'Unknown error');
  };

  return (
    <div className="app">
      <TopBar session={state.session} feed={state.feed} indices={state.indices} status={state.status} unit={unit} onUnit={changeUnit} real={realScreen} />
      {!realScreen && state.status !== 'open' && (
        <div className="conn-banner">{state.status === 'connecting' ? 'Connecting to market stream…' : 'Disconnected — reconnecting…'}</div>
      )}
      <nav className="view-nav">
        <button className={`tab ${view === 'trade' ? 'active' : ''}`} onClick={() => changeView('trade')}>
          Trading
        </button>
        <button className={`tab ${view === 'live' ? 'active' : ''}`} onClick={() => changeView('live')}>
          Market overview
        </button>
        {view === 'trade' && (
          <div className="data-toggle">
            <span className="muted tiny">Data:</span>
            <div className="chips">
              <button className={`chip real ${dataMode === 'real' ? 'active' : ''}`} onClick={() => changeDataMode('real')} title="Real TASE prices, charts and % (delayed)">
                ● Real TASE data
              </button>
              <button className={`chip ${dataMode === 'sim' ? 'active' : ''}`} onClick={() => changeDataMode('sim')} title="Exchange simulator with paper trading">
                Simulator + paper trading
              </button>
            </div>
          </div>
        )}
      </nav>
      {view === 'live' ? (
        <LiveMarket
          known={(s) => state.instruments.some((i) => i.symbol === s)}
          onTrade={(s) => {
            setSelected(s);
            changeDataMode('sim');
            changeView('trade');
          }}
        />
      ) : dataMode === 'real' ? (
        <RealTrading instruments={state.instruments} selected={selected} onSelect={setSelected} onSimulator={() => changeDataMode('sim')} />
      ) : (
      <main className="layout">
        <Watchlist instruments={state.instruments} quotes={state.quotes} perf={perf} selected={selected} onSelect={setSelected} />
        <InstrumentPanel
          instrument={instrument}
          quote={quote}
          perf={perf}
          session={state.session}
          simulator={state.feed?.brokerMode === 'SIMULATOR'}
          onShock={shock}
          request={request}
        />
        <OrderTicket
          instrument={instrument}
          quote={quote}
          session={state.session}
          buyingPower={state.portfolio?.buyingPower ?? 0}
          positionQty={position?.qty ?? 0}
          taxRate={state.feed?.taxRate ?? 0.25}
          request={request}
          onResult={(ok, msg) => notify(ok, ok ? 'Order sent' : 'Order rejected', msg)}
        />
        <Blotter
          orders={state.orders}
          fills={state.fills}
          portfolio={state.portfolio}
          instruments={state.instruments}
          onCancel={cancel}
          onSelect={setSelected}
        />
      </main>
      )}
      <footer className="footer muted tiny">
        {__STANDALONE__ && !realScreen ? 'Standalone demo — the exchange simulator runs entirely in your browser; reloading resets the account. ' : ''}
        {realScreen
          ? 'Real TASE market data (delayed, view-only) provided by TradingView free widgets. Paper trading runs on the exchange simulator. '
          : ''}
        {!realScreen && state.feed?.connection === 'SIMULATED'
          ? 'SIMULATED market data — starts from TASE closing prices of 4 Dec 2026, then moves synthetically; not real-time TASE quotes. Trading rules follow the official TASE timetable, volatility safeguard and TA-35 circuit breakers. '
          : ''}
        Tax figures are estimates, not tax advice. · {state.feed?.brokerName}
      </footer>
      <Toasts toasts={realScreen ? localToasts : toasts} onDismiss={dismiss} />
    </div>
  );
}
