/** Round to agorot (2 decimals) — used for every cash amount. */
export function round2(x: number): number {
  return Math.round((x + Number.EPSILON) * 100) / 100;
}

export function roundTo(x: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round((x + Number.EPSILON) * f) / f;
}

function tickDecimals(tick: number): number {
  const s = tick.toString();
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

export function roundToTick(price: number, tick: number, mode: 'nearest' | 'down' | 'up' = 'nearest'): number {
  const n = price / tick;
  const steps = mode === 'down' ? Math.floor(n + 1e-9) : mode === 'up' ? Math.ceil(n - 1e-9) : Math.round(n);
  return roundTo(steps * tick, tickDecimals(tick));
}

export function isTickAligned(price: number, tick: number): boolean {
  return Math.abs(roundToTick(price, tick) - price) < tick * 1e-6;
}
