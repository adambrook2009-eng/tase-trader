/**
 * Environment configuration (see .env.example). Validated once at startup.
 */
import { readFileSync } from 'node:fs';
import type { BrokerMode } from '../shared/types';
import type { BrokerApiConfig } from './broker-adapter/broker-api-adapter';
import type { CalendarEntry } from './market-schedule/calendar';
import type { CircuitBreakerConfig } from './market-stream/circuit-breaker';
import type { RiskLimits } from './oms/risk';

export interface AppConfig {
  port: number;
  timezone: string;
  brokerMode: BrokerMode;
  marketDataProvider: string;
  marketDataApi: { url: string; key: string };
  brokerApi: BrokerApiConfig;
  sim: {
    clockMode: 'AUTO' | 'REAL' | 'REPLAY';
    replaySpeed: number;
    replayStartDate?: string;
    replayStartTime: string;
    tickMs: number;
    shockRatePerHour: number;
    seed: number;
  };
  startingCash: number;
  risk: RiskLimits;
  fees: { rateBps: number; minFee: number };
  tax: { rate: number; cpiSeries: { month: string; value: number }[] | null };
  circuitBreaker: CircuitBreakerConfig;
  calendarOverrides: CalendarEntry[];
}

type Env = Record<string, string | undefined>;

function num(env: Env, key: string, def: number, { min = -Infinity, max = Infinity } = {}): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return def;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) throw new Error(`Invalid ${key}="${raw}" (expected number in [${min}, ${max}])`);
  return v;
}

function oneOf<T extends string>(env: Env, key: string, allowed: readonly T[], def: T): T {
  const raw = (env[key] ?? '').trim().toUpperCase();
  if (!raw) return def;
  if (!(allowed as readonly string[]).includes(raw)) throw new Error(`Invalid ${key}="${raw}" (expected one of ${allowed.join(', ')})`);
  return raw as T;
}

function str(env: Env, key: string, def = ''): string {
  return (env[key] ?? def).trim();
}

function readJsonArray<T>(file: string, key: string, validate: (x: unknown) => x is T): T[] {
  const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(data) || !data.every(validate)) throw new Error(`${key}: ${file} has an invalid format`);
  return data;
}

const isCalendarEntry = (x: unknown): x is CalendarEntry =>
  typeof x === 'object' &&
  x !== null &&
  /^\d{4}-\d{2}-\d{2}$/.test(String((x as CalendarEntry).date)) &&
  ['CLOSED', 'HALF_DAY', 'FULL_DAY'].includes((x as CalendarEntry).type) &&
  typeof (x as CalendarEntry).name === 'string';

const isCpiPoint = (x: unknown): x is { month: string; value: number } =>
  typeof x === 'object' && x !== null && /^\d{4}-\d{2}$/.test(String((x as { month: string }).month)) && typeof (x as { value: number }).value === 'number';

export function loadConfig(env: Env = process.env): AppConfig {
  const replayStartDate = str(env, 'SIM_REPLAY_START_DATE');
  if (replayStartDate && !/^\d{4}-\d{2}-\d{2}$/.test(replayStartDate)) throw new Error('SIM_REPLAY_START_DATE must be YYYY-MM-DD');
  const replayStartTime = str(env, 'SIM_REPLAY_START_TIME', '09:20');
  if (!/^\d{2}:\d{2}$/.test(replayStartTime)) throw new Error('SIM_REPLAY_START_TIME must be HH:mm');
  const seedRaw = str(env, 'SIM_SEED');
  const holidayFile = str(env, 'HOLIDAY_CALENDAR_FILE');
  const cpiFile = str(env, 'CPI_SERIES_FILE');

  return {
    port: num(env, 'PORT', 8787, { min: 0, max: 65535 }),
    timezone: str(env, 'MARKET_TIMEZONE', 'Asia/Jerusalem'),
    brokerMode: oneOf(env, 'BROKER_MODE', ['SIMULATOR', 'BROKER_API'] as const, 'SIMULATOR'),
    marketDataProvider: str(env, 'MARKET_DATA_PROVIDER', 'NONE').toUpperCase(),
    marketDataApi: { url: str(env, 'MARKET_DATA_API_URL'), key: str(env, 'MARKET_DATA_API_KEY') },
    brokerApi: {
      url: str(env, 'BROKER_API_URL'),
      apiKey: str(env, 'BROKER_API_KEY'),
      apiSecret: str(env, 'BROKER_API_SECRET'),
      accountId: str(env, 'BROKER_ACCOUNT_ID'),
    },
    sim: {
      clockMode: oneOf(env, 'SIM_CLOCK_MODE', ['AUTO', 'REAL', 'REPLAY'] as const, 'AUTO'),
      replaySpeed: num(env, 'SIM_REPLAY_SPEED', 30, { min: 1, max: 600 }),
      ...(replayStartDate ? { replayStartDate } : {}),
      replayStartTime,
      tickMs: num(env, 'SIM_TICK_MS', 500, { min: 50, max: 10_000 }),
      shockRatePerHour: num(env, 'SIM_SHOCK_RATE_PER_HOUR', 0.02, { min: 0, max: 10 }),
      seed: seedRaw ? num(env, 'SIM_SEED', 1) : Math.floor(Math.random() * 2 ** 31),
    },
    startingCash: num(env, 'STARTING_CASH_ILS', 250_000, { min: 0 }),
    risk: {
      maxOrderQty: num(env, 'RISK_MAX_ORDER_QTY', 100_000, { min: 1 }),
      maxOrderNotional: num(env, 'RISK_MAX_ORDER_NOTIONAL_ILS', 200_000, { min: 1 }),
      marketCollarPct: num(env, 'RISK_MARKET_COLLAR_PCT', 5, { min: 0, max: 50 }),
      fatFingerPct: num(env, 'RISK_FAT_FINGER_PCT', 10, { min: 0, max: 100 }),
    },
    fees: { rateBps: num(env, 'FEE_RATE_BPS', 10, { min: 0, max: 500 }), minFee: num(env, 'FEE_MIN_ILS', 5, { min: 0 }) },
    tax: {
      rate: num(env, 'CAPITAL_GAINS_TAX_RATE', 0.25, { min: 0, max: 1 }),
      cpiSeries: cpiFile ? readJsonArray(cpiFile, 'CPI_SERIES_FILE', isCpiPoint) : null,
    },
    circuitBreaker: {
      stockThresholdPct: num(env, 'CB_STOCK_THRESHOLD_PCT', 10, { min: 0.1, max: 100 }),
      stockHaltMs: num(env, 'CB_STOCK_HALT_MINUTES', 5, { min: 0.1 }) * 60_000,
      indexThresholdPct: num(env, 'CB_INDEX_THRESHOLD_PCT', 5, { min: 0.1, max: 100 }),
      indexHaltMs: num(env, 'CB_INDEX_HALT_MINUTES', 15, { min: 0.1 }) * 60_000,
    },
    calendarOverrides: holidayFile ? readJsonArray(holidayFile, 'HOLIDAY_CALENDAR_FILE', isCalendarEntry) : [],
  };
}
