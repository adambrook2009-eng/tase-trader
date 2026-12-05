import type { OrderStatus, TradingPhase } from '../../shared/types';

const TZ = 'Asia/Jerusalem';

export function decimalsForTick(tick: number): number {
  const s = tick.toString();
  const i = s.indexOf('.');
  return Math.max(2, i < 0 ? 0 : s.length - i - 1);
}

export function fmtPrice(p: number | null | undefined, decimals = 2): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return '—';
  return p.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function fmtIls(x: number | null | undefined, decimals = 2): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  const sign = x < 0 ? '-' : '';
  return `${sign}₪${Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

export function fmtSignedIls(x: number): string {
  return `${x > 0 ? '+' : ''}${fmtIls(x)}`;
}

export function fmtPct(x: number | null | undefined, decimals = 2): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return `${x > 0 ? '+' : ''}${x.toFixed(decimals)}%`;
}

export function fmtQty(x: number): string {
  return x.toLocaleString('en-US');
}

export function fmtCompact(x: number): string {
  return Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(x);
}

const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const hmFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

export const fmtTime = (t: number) => timeFmt.format(t);
export const fmtHm = (t: number) => hmFmt.format(t);
export const fmtDate = (t: number) => dateFmt.format(t);

export function fmtCountdown(ms: number | null): string {
  if (ms === null || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const hms = [h, m, sec].map((n) => String(n).padStart(2, '0')).join(':');
  return d > 0 ? `${d}d ${hms}` : hms;
}

export const PHASE_LABEL: Record<TradingPhase, string> = {
  CLOSED: 'Closed',
  PRE_OPENING: 'Pre-Opening',
  OPENING_AUCTION: 'Opening Auction',
  CONTINUOUS_TRADING: 'Continuous Trading',
  PRE_CLOSING_AND_CLOSING_AUCTION: 'Pre-Close & Closing Auction',
  TAL: 'Trading at Last',
};

export const PHASE_CLASS: Record<TradingPhase, string> = {
  CLOSED: 'ph-closed',
  PRE_OPENING: 'ph-pre',
  OPENING_AUCTION: 'ph-auction',
  CONTINUOUS_TRADING: 'ph-cont',
  PRE_CLOSING_AND_CLOSING_AUCTION: 'ph-auction',
  TAL: 'ph-tal',
};

export const STATUS_CLASS: Record<OrderStatus, string> = {
  PENDING: 'st-pending',
  WORKING: 'st-working',
  PARTIALLY_FILLED: 'st-partial',
  FILLED: 'st-filled',
  CANCELLED: 'st-cancelled',
  REJECTED: 'st-rejected',
  HALTED: 'st-halted',
};

export const signClass = (x: number) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
