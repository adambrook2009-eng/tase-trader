import { useEffect, useState } from 'react';
import type { FeedInfo, IndexQuote, SessionState } from '../../shared/types';
import { fmtCountdown, fmtDate, fmtPct, fmtPrice, PHASE_CLASS, PHASE_LABEL, signClass, type PriceUnit } from '../lib/format';
import type { ConnStatus } from '../lib/useTaseStream';

interface Props {
  session: SessionState | null;
  feed: FeedInfo | null;
  indices: IndexQuote[];
  status: ConnStatus;
  unit: PriceUnit;
  onUnit: (u: PriceUnit) => void;
  /** Real-data mode: real Israel clock instead of the simulator's replay clock and indices */
  real?: boolean;
}

const DAY_TYPE_LABEL = { FULL: '', HALF: 'Friday session (TAL ends 13:50)', INTERIM: 'Shortened day (TAL ends 14:30)', CLOSED: '' } as const;

function useIsraelClock(on: boolean) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!on) return undefined;
    const iv = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(iv);
  }, [on]);
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', ...o }).format(now);
  return { time: f({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }), date: f({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) };
}

export function TopBar({ session, feed, indices, status, unit, onUnit, real = false }: Props) {
  const clock = useIsraelClock(real);
  if (real)
    return (
      <header className="topbar">
        <div className="brand">
          <span className="logo">◆</span> TASE<span className="muted">·</span>Trader
        </div>
        <div className="clock" title="Israel time (Asia/Jerusalem)">
          <div className="clock-time">{clock.time} <span className="muted small">IST</span></div>
          <div className="muted small">{clock.date} · TASE trades Mon–Fri</div>
        </div>
        <div className="indices" />
        <div className="conn">
          <span className="pill pill-live" title="Real TASE market data from TradingView widgets (delayed)">REAL DATA · delayed</span>
        </div>
      </header>
    );
  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo">◆</span> TASE<span className="muted">·</span>Trader
      </div>

      <div className="clock" title="Exchange time (Asia/Jerusalem)">
        <div className="clock-time">{session?.localTime ?? '--:--:--'} <span className="muted small">IST</span></div>
        <div className="muted small">
          {session ? fmtDate(session.now) : ''}
          {session?.dayLabel ? <span className="day-label"> · {session.dayLabel}</span> : null}
          {session && DAY_TYPE_LABEL[session.dayType] ? <span className="day-label"> · {DAY_TYPE_LABEL[session.dayType]}</span> : null}
        </div>
      </div>

      {session && (
        <div className="phase-block">
          <span className={`phase-badge ${PHASE_CLASS[session.phase]}`}>{PHASE_LABEL[session.phase]}</span>
          <div className="small muted">
            {session.nextPhase ? (
              <>
                next: <b>{PHASE_LABEL[session.nextPhase]}</b> in <span className="mono">{fmtCountdown(session.msToNextPhase)}</span>
              </>
            ) : null}
          </div>
        </div>
      )}

      <div className="indices">
        {indices.map((ix) => (
          <div key={ix.id} className="index-tile">
            <div className="small muted">
              {ix.id} {ix.halted && <span className="tag tag-halt">HALT</span>}
            </div>
            <div className="mono">{fmtPrice(ix.value)}</div>
            <div className={`small mono ${signClass(ix.change)}`}>{fmtPct(ix.changePct)}</div>
          </div>
        ))}
      </div>

      <div className="conn">
        <div className="chips" title="Price unit for shares and ETFs (TASE quotes in agorot; 100 ag = ₪1)">
          <button className={`chip ${unit === 'AG' ? 'active' : ''}`} onClick={() => onUnit('AG')}>agorot</button>
          <button className={`chip ${unit === 'ILS' ? 'active' : ''}`} onClick={() => onUnit('ILS')}>₪</button>
        </div>
        {feed && (
          <span className={`pill ${feed.connection === 'LIVE' ? 'pill-live' : 'pill-sim'}`} title={feed.brokerName}>
            {feed.connection}
            {feed.clockMode === 'REPLAY' ? ` · REPLAY ×${feed.replaySpeed}` : ''}
          </span>
        )}
        <span className={`dot dot-${status}`} title={`WebSocket ${status}`} />
      </div>
    </header>
  );
}
