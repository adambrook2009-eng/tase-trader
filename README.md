# TASE Trader

A real-time trading terminal for the **Tel Aviv Stock Exchange (TASE)**. It models the TACT 5-phase trading day (Mon–Fri schedule effective 5 Jan 2026) and includes an Order Management System with pre-trade risk checks, circuit-breaker halts, a FIFO portfolio, and an Israeli capital-gains tax estimate.

It runs **out of the box with no data feed**. A built-in TACT-style simulator, with a replay clock, exercises the whole trading day at any hour, including weekends and holidays.

> ⚠️ Market data in simulator mode is **synthetic**: real tickers, simulated prices. Tax figures are **estimates, not tax advice**.

---

## Live demo

**https://adambrook2009-eng.github.io/tase-trader/**

The demo runs entirely in your browser: the simulator, order management, risk checks and portfolio all run in the page, with no server. Reloading the page resets the account.

To publish an update to the demo:

```bash
npm run deploy:pages     # builds the browser version and pushes it to the gh-pages branch
```

To try the browser version locally, run `npm run dev:pages`.

## Quick start

```bash
cd tase-trader
npm install
cp .env.example .env        # optional — defaults work without it
npm run dev                 # server :8787 + Vite UI :5173
```

Open **http://localhost:5173**.

| Command | What it does |
|---|---|
| `npm run dev` | API/WebSocket server (watch mode) and Vite dev server with HMR; Vite proxies `/ws` and `/api` |
| `npm test` | Runs the full Vitest suite once |
| `npm run test:watch` | Runs Vitest in watch mode |
| `npm run typecheck` | Strict `tsc --noEmit` over server, UI and tests |
| `npm run build` then `npm start` | Production: one process serves the built UI and the WebSocket on `:8787` |

**What you see on startup:**

- **Market open:** `SIM_CLOCK_MODE=AUTO` uses the real IST clock.
- **Market closed (evenings, weekends, holidays):** it replays the most recent trading day from 09:20 at ×30 speed. Pre-opening (indicative prices) → opening auction → continuous → closing auction → TAL → close then take about 16 minutes on a full day. After the close it skips forward to the next session.

**Demo a circuit breaker:** use the **⚡ Shock ±12%** buttons under the order book. They push the selected stock past the 10% band and halt it for 5 virtual minutes. While halted, market orders are rejected and limit orders sit in `HALTED`.

---

## Architecture

**Stack:** TypeScript end to end. Node.js + `ws` on the server, React 18 + Vite on the client, Vitest for tests.

**Why this stack:**

- The server and UI share one typed wire protocol, `src/shared/types.ts`. A protocol change breaks the compile, not production.
- A trading engine is long-lived and stateful: a market clock, order books, working orders, WebSocket fan-out. That suits a single Node process far better than serverless route handlers (e.g. Next.js API routes).
- Vite gives instant HMR for the terminal UI.

```
              ┌──────────────── src/server ─────────────────────────────────────────────┐
              │                                                                          │
              │  market-schedule        market-stream                   broker-adapter   │
              │  ─────────────────      ───────────────────────         ──────────────   │
  .env ──▶    │  TradingCalendar ──▶    MarketSimulator (GBM, auctions, «BrokerAdapter»  │
  config.ts   │  MarketSchedule         TAL, dual-listing parity,  ──▶  SimulatedBroker  │
              │  (5-phase FSM)          ETFs/indices, CircuitBreaker)   BrokerApiAdapter │
              │  MarketClock ──────▶    SimulatedMarketFeed «MarketDataFeed»     ▲  │     │
              │  (REAL/REPLAY)            │ tick / phase / alert events          │  │ exec│
              │                           ▼                                       │  ▼ rpts│
              │                        oms: OrderManager ── risk.ts (pre-trade) ──┘      │
              │                           │  matching.ts (pure phase/matching rules)     │
              │                           ▼                                              │
              │                        portfolio-tax: Portfolio (FIFO) · Tax (25% real)  │
              │                           │                                              │
              │                        StreamServer (WebSocket /ws) · HTTP /api/*        │
              └───────────────────────────┼──────────────────────────────────────────────┘
                                          ▼
                         src/web (React): TopBar · Watchlist · Chart · Book · Ticket · Blotter
```

The OMS depends only on the `BrokerAdapter` and `MarketDataFeed` interfaces. To go live:

1. Implement `BrokerApiAdapter` (REST or FIX to your Exchange Member) and a `MarketDataFeed` for a licensed TASE data vendor.
2. Set `BROKER_MODE=BROKER_API`.

The OMS, risk, portfolio and UI code stay unchanged.

### Project structure

```
src/
  shared/
    types.ts                  Domain model + WebSocket protocol (server ⇄ UI)
    math.ts                   Agorot rounding, tick-size helpers
  server/
    main.ts                   Entry point (loads .env)
    app.ts                    Composition root + HTTP (/api/health, /api/snapshot, static UI)
    config.ts                 Validated environment configuration
    market-schedule/
      time.ts                 Asia/Jerusalem conversions via Intl (DST-safe)
      calendar.ts             Holidays from the Hebrew calendar + JSON overrides, half-days
      schedule.ts             5-phase state machine, next phase & countdown
      clock.ts                RealClock / ReplayClock / ManualClock, AUTO selection
    market-stream/
      instruments.ts          Simulated universe: TA-35/TA-90 stocks, dual-listed, ETFs, bonds
      simulator.ts            Price model, auctions, TAL, depth, dual-listing FX parity, indices
      circuit-breaker.ts      Symbol and market-wide (TA-35) halts
      simulated-feed.ts       Drives the simulator from the clock; never skips a phase
      stream-server.ts        WebSocket service + message validation
      types.ts                MarketDataFeed interface
    oms/
      matching.ts             Pure rules: phase policy, book sweep, auction/TAL/stop logic
      risk.ts                 Pre-trade checks
      order-manager.ts        Order lifecycle, reservations, execution-report handling
    broker-adapter/
      types.ts                BrokerAdapter + ExecutionReport
      simulated-broker.ts     TACT-style execution against the simulated book
      broker-api-adapter.ts   Template for a real Exchange Member API
    portfolio-tax/
      fees.ts                 Commission model (bps + minimum, per order)
      portfolio.ts            Cash, FIFO lots, realised/unrealised P&L
      tax.ts                  25% real-gain estimate, CPI inflation adjustment
  web/                        React UI (Vite root)
tests/                        Vitest unit + integration suites
```

---

## Trading rules implemented

### Session phases

| Phase | Mon–Thu | Fri / half-day | Order handling |
|---|---|---|---|
| `PRE_OPENING` | 09:25–09:59 | 09:25–09:59 | Market/Limit queue for the auction; stops wait to arm; TAL rejected |
| `OPENING_AUCTION` | 09:59–10:15 | 09:59–10:15 | Single-price uncross at the open |
| `CONTINUOUS_TRADING` | 10:15–17:14 | 10:15–13:34 | Orders sweep visible depth; partial fills carry over; stops trigger on last price |
| `PRE_CLOSING_AND_CLOSING_AUCTION` | 17:14–17:25 | 13:34–13:45 | Orders queue; untriggered stops expire; uncross at the closing price |
| `TAL` | 17:25–17:30 | 13:45–13:50 | Fills only at the official closing price; limits that can't fill there are rejected |
| `CLOSED` | otherwise | | New orders rejected; open day orders expire at the close |

### Calendar

- Saturday and Sunday are closed.
- Holidays are generated from the Hebrew calendar: Rosh Hashana, Yom Kippur, Sukkot, Simchat Torah, Purim, Pesach, Shavuot, Tisha B'Av, and Yom Ha'atzmaut with its weekend-shift rule. Holiday eves are included.
- Chol HaMoed days run on the half-day schedule.
- The rule set approximates TASE practice. **Check it against the official TASE calendar each year.** You can add or override any day with `HOLIDAY_CALENDAR_FILE`.

### Circuit breakers

- **Single stock:** a move of ±10% from the reference price halts that stock for 5 minutes. The band then re-centres on the halt price.
- **Market-wide:** a ±5% move in TA-35 halts all instruments for 15 minutes.
- All thresholds and durations are set in `.env`.

### Risk checks

| Check | Rule |
|---|---|
| Instrument | Must exist |
| Quantity | Whole number, multiple of the lot size |
| Prices | Required fields present; on the tick grid |
| Session phase | Order type allowed in the current phase |
| TAL limits | Must be able to fill at the closing price |
| Halts | Aggressive orders blocked while halted |
| Size | Max quantity and max notional per order |
| Buying power | Cash minus cash reserved by working orders |
| Selling | No short selling; cannot sell shares already committed to other sell orders |
| Fat-finger | Warning (not a rejection) when a limit is far from the market |

### Portfolio and tax

- Lots are matched FIFO. Commissions are added to cost and deducted from proceeds.
- Tax is 25% (configurable) on the **real** gain. The inflationary amount comes from an optional CPI series (`CPI_SERIES_FILE`) and is exempt.
- Losses offset gains within the same tax year (IST calendar).
- Not modelled: surtax, dividends, foreign tax credits.

### Order lifecycle

```
PENDING → WORKING ⇄ HALTED → PARTIALLY_FILLED → FILLED
        ↘ CANCELLED / REJECTED
```

---

## Configuration

See [.env.example](.env.example). The main settings:

| Variable | Default | Notes |
|---|---|---|
| `BROKER_MODE` | `SIMULATOR` | `BROKER_API` needs `BrokerApiAdapter` implemented |
| `MARKET_DATA_PROVIDER` / `_API_KEY` | `NONE` | Hook for a licensed TASE data vendor |
| `MARKET_TIMEZONE` | `Asia/Jerusalem` | |
| `SIM_CLOCK_MODE` / `SIM_REPLAY_SPEED` | `AUTO` / `30` | `REPLAY` forces a virtual clock |
| `SIM_SHOCK_RATE_PER_HOUR` | `0.02` | Random news shocks per stock per virtual hour |
| `STARTING_CASH_ILS`, `RISK_*` | | Account and risk limits |
| `FEE_RATE_BPS`, `FEE_MIN_ILS` | `10`, `5` | Commission estimate |
| `CAPITAL_GAINS_TAX_RATE` | `0.25` | e.g. `0.30` for substantial shareholders |
| `CB_*` | 10% / 5 min, 5% / 15 min | Circuit-breaker settings |

## Tests

`npm test` runs 95 tests:

| File | Covers |
|---|---|
| `market-schedule.test.ts` | Every phase boundary; Thursday 17:30 vs Friday 13:50 close; weekends; Yom Kippur, Pesach, Independence Day (incl. its shift rule), Chol HaMoed half-days; custom calendars; IST/IDT time-zone offsets; AUTO/REPLAY clock |
| `matching.test.ts` | Phase policy table, book sweeping, auction/TAL/stop rules |
| `oms-execution.test.ts` | Pre-opening queueing → opening uncross; continuous sweeps, partial fills, stops; closing auction; TAL execution and rejections; expiry at close |
| `risk-and-halts.test.ts` | Size, buying-power, short-sale and tick checks; circuit-breaker unit tests; halt behaviour in the simulator and OMS |
| `portfolio-tax.test.ts` | FIFO P&L with fees; 25% tax; loss offset; tax years; CPI real gain; sale preview |
| `simulator.integration.test.ts` | Full Monday and Friday replays; no skipped phases; ETF tracking; orders through the live simulator |
| `stream-server.integration.test.ts` | Real HTTP + WebSocket round-trips; protocol validation; config validation |

## Windows note

`package.json` overrides `rollup` with `@rollup/wasm-node`. Some Windows machines run Application Control (Smart App Control / WDAC), which blocks Rollup's native `.node` binary that Vite and Vitest load. The WebAssembly build works everywhere and is only slightly slower. You can remove the override if your machine allows native modules.
