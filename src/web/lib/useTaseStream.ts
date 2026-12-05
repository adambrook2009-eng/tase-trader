import { useCallback, useEffect, useReducer, useRef } from 'react';
import type {
  Alert,
  ClientMessage,
  FeedInfo,
  Fill,
  IndexQuote,
  Instrument,
  Order,
  PortfolioSnapshot,
  Quote,
  ServerMessage,
  SessionState,
  TickPoint,
} from '../../shared/types';

export type ConnStatus = 'connecting' | 'open' | 'closed';

export interface StreamState {
  status: ConnStatus;
  feed: FeedInfo | null;
  session: SessionState | null;
  instruments: Instrument[];
  quotes: Record<string, Quote>;
  indices: IndexQuote[];
  orders: Record<string, Order>;
  fills: Fill[];
  portfolio: PortfolioSnapshot | null;
  history: Record<string, TickPoint[]>;
  alerts: Alert[];
}

const initial: StreamState = {
  status: 'connecting',
  feed: null,
  session: null,
  instruments: [],
  quotes: {},
  indices: [],
  orders: {},
  fills: [],
  portfolio: null,
  history: {},
  alerts: [],
};

const HISTORY_SAMPLE_MS = 15_000;
const HISTORY_MAX = 2500;

type Action = { type: 'status'; status: ConnStatus } | { type: 'msg'; msg: ServerMessage } | { type: 'dismiss'; id: string };

function appendHistory(history: Record<string, TickPoint[]>, quotes: Quote[]): Record<string, TickPoint[]> {
  const next = { ...history };
  for (const q of quotes) {
    const price = q.indicativePrice ?? q.last;
    const auction = q.indicativePrice !== null;
    const pts = next[q.symbol] ?? [];
    const last = pts[pts.length - 1];
    if (last && q.ts - last.t < HISTORY_SAMPLE_MS && !!last.a === auction) {
      if (last.p === price) continue;
      next[q.symbol] = [...pts.slice(0, -1), { ...last, p: price }]; // live update of the forming point
    } else {
      const arr = [...pts, auction ? { t: q.ts, p: price, a: true } : { t: q.ts, p: price }];
      next[q.symbol] = arr.length > HISTORY_MAX ? arr.slice(-HISTORY_MAX) : arr;
    }
  }
  return next;
}

function reducer(state: StreamState, action: Action): StreamState {
  if (action.type === 'status') return { ...state, status: action.status };
  if (action.type === 'dismiss') return { ...state, alerts: state.alerts.filter((a) => a.id !== action.id) };
  const msg = action.msg;
  switch (msg.type) {
    case 'snapshot': {
      const d = msg.data;
      return {
        ...state,
        feed: d.feed,
        session: d.session,
        instruments: d.instruments,
        quotes: Object.fromEntries(d.quotes.map((q) => [q.symbol, q])),
        indices: d.indices,
        orders: Object.fromEntries(d.orders.map((o) => [o.id, o])),
        fills: d.fills,
        portfolio: d.portfolio,
        history: d.history,
      };
    }
    case 'session': {
      const prev = state.session;
      const newDay = prev && prev.phase === 'CLOSED' && msg.data.phase === 'PRE_OPENING';
      return { ...state, session: msg.data, ...(newDay ? { history: {} } : {}) };
    }
    case 'market': {
      const quotes = { ...state.quotes };
      for (const q of msg.data.quotes) quotes[q.symbol] = q;
      const trading = state.session && state.session.phase !== 'CLOSED';
      return {
        ...state,
        quotes,
        indices: msg.data.indices,
        history: trading ? appendHistory(state.history, msg.data.quotes) : state.history,
      };
    }
    case 'order':
      return { ...state, orders: { ...state.orders, [msg.data.id]: msg.data } };
    case 'fill':
      return { ...state, fills: [...state.fills, msg.data].slice(-500) };
    case 'portfolio':
      return { ...state, portfolio: msg.data };
    case 'alert':
      return { ...state, alerts: [...state.alerts, msg.data].slice(-30) };
    default:
      return state;
  }
}

/** Minimal WebSocket surface, implemented by the browser WebSocket and by the standalone LocalSocket. */
export interface SocketLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onclose: (() => void) | null;
  send(data: string): void;
  close(): void;
}

const OPEN = 1;

async function openSocket(): Promise<SocketLike> {
  if (__STANDALONE__) {
    const { LocalSocket } = await import('./localSocket');
    return new LocalSocket();
  }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return new WebSocket(`${proto}://${location.host}/ws`) as unknown as SocketLike;
}

type Pending = { resolve: (r: Response) => void; timer: ReturnType<typeof setTimeout> };
export interface Response<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}
type Outgoing = ClientMessage extends infer M ? (M extends { requestId: string } ? Omit<M, 'requestId'> : never) : never;

export function useTaseStream() {
  const [state, dispatch] = useReducer(reducer, initial);
  const wsRef = useRef<SocketLike | null>(null);
  const pending = useRef(new Map<string, Pending>());
  const seq = useRef(0);

  useEffect(() => {
    let disposed = false;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const connect = async () => {
      dispatch({ type: 'status', status: 'connecting' });
      const ws = await openSocket();
      if (disposed) {
        ws.close();
        return;
      }
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        dispatch({ type: 'status', status: 'open' });
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data) as ServerMessage;
        if (msg.type === 'response') {
          const p = pending.current.get(msg.requestId);
          if (p) {
            clearTimeout(p.timer);
            pending.current.delete(msg.requestId);
            p.resolve({ ok: msg.ok, data: msg.data, ...(msg.error ? { error: msg.error } : {}) });
          }
          return;
        }
        dispatch({ type: 'msg', msg });
      };
      ws.onclose = () => {
        dispatch({ type: 'status', status: 'closed' });
        if (disposed) return;
        retry = Math.min(retry + 1, 5);
        timer = setTimeout(() => void connect(), retry * 1000);
      };
    };
    void connect();
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      wsRef.current?.close();
    };
  }, []);

  const request = useCallback(<T,>(msg: Outgoing): Promise<Response<T>> => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== OPEN) return Promise.resolve({ ok: false, error: 'Not connected' });
    const requestId = `r${++seq.current}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.current.delete(requestId);
        resolve({ ok: false, error: 'Request timed out' });
      }, 10_000);
      pending.current.set(requestId, { resolve: resolve as (r: Response) => void, timer });
      ws.send(JSON.stringify({ ...msg, requestId }));
    });
  }, []);

  const dismissAlert = useCallback((id: string) => dispatch({ type: 'dismiss', id }), []);

  return { state, request, dismissAlert };
}
