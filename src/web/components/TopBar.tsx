import type { FeedInfo, IndexQuote, SessionState } from '../../shared/types';
import { fmtCountdown, fmtDate, fmtPct, fmtPrice, PHASE_CLASS, PHASE_LABEL, signClass } from '../lib/format';
import type { ConnStatus } from '../lib/useTaseStream';

interface Props {
  session: SessionState | null;
  feed: FeedInfo | null;
  indices: IndexQuote[];
  status: ConnStatus;
}

export function TopBar({ session, feed, indices, status }: Props) {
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
