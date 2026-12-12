# TASE Trader

A real-time trading terminal for the **Tel Aviv Stock Exchange (TASE)**. It models the TACT 5-phase trading day (Mon–Fri schedule effective 5 Jan 2026) and includes an Order Management System with pre-trade risk checks, circuit-breaker halts, a FIFO portfolio, and an Israeli capital-gains tax estimate.

It runs **out of the box with no data feed**. A built-in TACT-style simulator, with a replay clock, exercises the whole trading day at any hour, including weekends and holidays.

> ⚠️ Market data in simulator mode is **synthetic**: real tickers, starting from TASE closing prices of 4 Dec 2026, then simulated. Tax figures are **estimates, not tax advice**.

## Chart

The chart is a full charting workspace:

- **Timeframes** 1m · 5m · 15m · 1h · 1D · 1W, with zoom (wheel) and pan (drag).
- **Chart types**: candles, hollow candles, Heikin-Ashi, OHLC bars, line, area.
- **Indicators**: Volume, SMA 20/50, EMA 20, Bollinger Bands, VWAP, RSI 14 and MACD (each in its own pane).
- **Drawing tools**: trend line, ray, extended line, arrow, horizontal line and ray, vertical line, rectangle, Fibonacci retracement, measure (price change, %, bars and time), text notes and a free brush.
  - Drawings are rendered inside the chart canvas (a lightweight-charts series primitive). They stay attached to the candles while you pan, zoom or drag the price scale, use crisp device-pixel lines, and show their prices and times on the axes when selected.
  - Points snap to candles. The optional magnet (or holding Ctrl) snaps to open, high, low or close. Shift draws a horizontal line.
  - Two-point tools work as click-click or press-drag-release. "Keep drawing" mode lets you draw several shapes in a row.
  - Hovering highlights a drawing. You can select, move, reshape by its handles, recolour, change width, duplicate, delete (Del) and undo (Ctrl+Z). Double-click a note to edit it.
  - Drawings are saved per symbol in the browser.
- **Watchlist performance**: a coloured change badge next to every stock for 1D, 1W, 1M, 3M, YTD or 1Y, with sorting by gainers and losers and by turnover. Before the opening it shows the theoretical change. The instrument header shows all periods at once (`getPerformance` message).
- **PNG screenshot** (including drawings) and full-screen mode.

Candles come from the server (`getBars` message): 1-minute bars for the last 3 days and about 260 daily bars. History before the simulator start is synthetic. Rendering uses the open-source [lightweight-charts](https://github.com/tradingview/lightweight-charts) library (Apache-2.0).

## Real market data (free, no registration)

The **Trading** screen opens in **Real TASE data** mode (toggle *Data: Real TASE data / Simulator + paper trading*). In that mode every number on the screen is real and delayed: a list of all 99 modelled stocks to pick from, the selected stock's real quote, an interactive chart with TradingView's own drawing tools and indicators, technical rating, company profile and financials, and a quote board with price, change, %, open, high, low and previous close for every TA-35 and TA-90 stock plus indices and the shekel. The top bar shows the real Israel clock. Paper trading (order ticket, portfolio, blotter) is in Simulator mode, because the widgets are view-only.

The **Market overview** tab and the **Real chart / Technicals / Company** tabs above the chart show real TASE data, delayed. It comes from TradingView's free embed widgets, which the browser loads directly from TradingView. The app does not copy, store or redistribute this data, and the simulator does not use it. The tab includes:

- a ticker tape of TA-35, TA-125, TA-90, USD/ILS, EUR/ILS and the largest stocks;
- a screener of every TASE stock, with presets (largest, most active, gainers, losers, high dividend, overbought and oversold) and column sets (performance, valuation, dividends, margins, income, balance sheet, oscillators, moving averages);
- the most active stocks, gainers and losers;
- TA-35 and all-TASE heatmaps, coloured by day, week, month, YTD or year;
- an economic calendar for Israel and the US, shekel cross rates, and Tel Aviv and world indices;
- for any TASE stock: a real interactive chart, a technical-analysis gauge, a price overview, the company profile and financials, plus links to TradingView, Investing.com, Google Finance, Yahoo Finance, TASE, Maya and news.

Investing.com has no public API, and its calendar widget refuses to load without an account, so it appears only as links. The official TASE Data Hub API requires registration and an API key, so it is not used.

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

**Demo the volatility safeguard:** use the **⚡ Shock ±8%** buttons under the order book. The breaching trade is not executed; the stock enters a 5–6 minute volatility interruption and then re-opens through an auction. While it is interrupted, market orders are rejected and limit orders sit in `HALTED`; they take part in the re-opening auction.

**Prices** are shown in **agorot** as on the TASE site (Teva 13,070 = ₪130.70), with a toggle to ₪ in the top bar. Bonds are shown per ₪100 nominal.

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
    tase-rules.ts             Official TASE parameters with sources: tolerances, breakers, order rules, ticks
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
      circuit-breaker.ts      Volatility interruptions + TA-35 circuit breakers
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

All parameters live in [src/shared/tase-rules.ts](src/shared/tase-rules.ts), each with its source on tase.co.il (Knowledge Center: *Trading Hours & Holidays*, *Trading System*, *Price Monitoring Mechanism*, *Investor Protection*).

### Session phases (TASE timetable effective 5 Jan 2026, Asia/Jerusalem)

| Phase | Mon–Thu | Friday | Chol HaMoed (not Fri) | Order handling |
|---|---|---|---|---|
| `PRE_OPENING` | from 09:25 | from 09:25 | from 09:25 | LMT (within ±35% of base; bonds ±6%), at-the-opening MKT, stop orders held; theoretical opening price shown |
| `OPENING_AUCTION` | opening window | | | Uncross at one price at a **random second** inside the window |
| `CONTINUOUS_TRADING` | until 17:14–17:15 | until 13:34–13:35 | until 14:14–14:15 | Orders sweep visible depth; a MKT remainder becomes LMT at the last trade price; stops trigger on the last price; minimum order ₪500 (gov. bonds ₪30,000) |
| `PRE_CLOSING_AND_CLOSING_AUCTION` | 17:14–17:15 → 17:24–17:25 | 13:34–13:35 → 13:44–13:45 | 14:14–14:15 → 14:24–14:25 | Only LMT and TAL accepted; untriggered stops expire; closing auction uncross |
| `TAL` | until 17:30 | until 13:50 | until 14:30 | Only TAL orders, executed at the official closing price; LMT orders not executed in the closing auction are not carried into TAL |
| `CLOSED` | otherwise | | | New orders rejected; open day orders expire |

Opening windows by group: **group A** (Tamar-universe shares, share ETFs) 09:59–10:00, **group B** (other shares) 10:15, **bonds** 09:55–09:56. Every phase that has a range starts at a random time inside it. The draw is a deterministic hash of the date, so all components agree on it. The official closing price is the closing-auction price when the auction turnover reaches the TASE threshold for the security (TA-35 ₪400k, TA-90 ₪200k, bonds ₪400k, others ₪100k). Otherwise it is blended with the latest continuous trades. TASE's exact window is approximated here.

### Calendar

- Mon–Fri trading week. Saturday and Sunday are closed.
- No trading on holidays **and holiday eves**: Purim, Passover eve/I, Passover II eve/II, Memorial Day, Independence Day (with its weekend-shift rule), Shavuot eve/I, Tisha B'Av, Rosh Hashana eve/I/II, Yom Kippur eve/day, Sukkot eve/I, Simchat Torah eve/day. One-off closures (Knesset Election Day 27 Oct 2026) are listed in `SPECIAL_DAYS`.
- **No trading on a Friday before a Sunday that is a holiday or a holiday eve** (e.g. Fri 18 Sep 2026).
- Chol HaMoed (Passover / Sukkot interim days) are **shortened days, TAL ends 14:30**. An interim day that falls on a Friday keeps Friday hours.
- The generator is tested day by day against TASE's published 2026 and 2027 tables and the dates listed for 2028. You can add or override any day with `HOLIDAY_CALENDAR_FILE`.

### Price protection (TASE volatility safeguard and circuit breakers)

- **Volatility interruption (per security, continuous phase):** a trade that would move the price by at least the **static** tolerance (vs the last auction price, i.e. opening or re-opening, or the base price) or the **dynamic** tolerance (vs the last trade) is **not executed**. The security's trading is held for 5–6 minutes and then re-opens through an auction.

  | Class | Static | Dynamic |
  |---|---|---|
  | TA-35 shares, share ETFs | 7% | 4% |
  | TA-90 | 8% | 4% |
  | Other Tamar (TA-SME60, TA-Growth) | 9% | 5% |
  | Non-Tamar shares | 12% | 10% |
  | Government bonds | 2.5% | 1% |
  | Corporate bonds | 8% | 3% |

- **Opening delays:** a theoretical TA-35 ≥ 2.5% from base, or a TA-35 constituent ≥ 7%, delays the opening of all shares by 3–4 min (at most twice). After that, ≥ 5% postpones the opening by 29–30 min. Other securities whose theoretical price breaches their static tolerance are delayed individually (3–4 min, at most twice).
- **TA-35 circuit breakers (shares and share ETFs; bonds keep trading):** ≥ 8% vs base → 30-minute halt, once per day (not after a pre-opening postponement). ≥ 12% → halted until the end of the day. In pre-closing, > 12% → rest of the day.
- These rules are fixed to the official values and are not configurable via `.env`.

### Prices, ticks and the universe

- Shares are quoted in agorot. The tick depends on the price: < 10 ₪ → 0.1 ag, 10–100 ₪ → 1 ag, ≥ 100 ₪ → 10 ag. TASE does not publish this table on the pages above; it was inferred from TASE quotes.
- The universe holds all 35 TA-35 constituents, with the index weights of 1 Dec 2026, and about 65 of the largest TA-90 stocks (TA-125 members outside the TA-35, chosen by market cap): 105 instruments in total. Starting prices for the 7 later-added TA-35 members and the TA-90 stocks are from around 11 Dec 2026.
- TA-90 is market-cap weighted over the modelled members, plus a hidden basket for the rest. TA-125 ≈ 80% TA-35 + 20% TA-90. Also included: index-tracking ETFs and two government bonds.
- Starting prices are TASE closing prices around 4 Dec 2026, with indices at TA-35 4,175.35, TA-125 4,088 and TA-90 ≈ 3,874. USD/ILS uses the Bank of Israel rate of 3.291. **From there on the prices are simulated.**

### Risk checks

| Check | Rule |
|---|---|
| Instrument | Must exist |
| Quantity | Whole number, multiple of the lot size |
| Prices | Required fields present; on the price-dependent tick grid |
| Session phase | Order type allowed in the instrument's current phase (groups open at different times) |
| Pre-opening band | Limit within ±35% (bonds ±6%) of the base price |
| Minimum value | ₪500 for shares and ETFs, ₪30,000 for government bonds (continuous trading) |
| Halts | Market-type orders blocked while interrupted or halted |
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
| `HOLIDAY_CALENDAR_FILE` | | JSON overrides: `CLOSED`, `HALF_DAY`, `INTERIM_DAY`, `FULL_DAY` |

## Tests

`npm test` runs 136 tests:

| File | Covers |
|---|---|
| `market-schedule.test.ts` | Every phase boundary; opening groups A/B/bonds; random windows stay inside the official ranges and are deterministic; Friday and Chol HaMoed (14:30) days; **day-by-day comparison with TASE's 2026/2027 holiday tables** and the 2028 dates; Friday-before-holiday rule; election day; IST/IDT; AUTO/REPLAY clock |
| `matching.test.ts` | Phase policy table, book sweeping, auction/TAL/stop rules |
| `oms-execution.test.ts` | Pre-opening queueing → opening uncross; sweeps, partial fills, stops; MKT remainder → LMT; pre-closing LMT/TAL only; held TAL orders; LMT not carried into TAL; expiry |
| `risk-and-halts.test.ts` | Size, buying-power, short-sale checks; price-dependent ticks; ₪500 minimum; ±35% pre-opening band; tolerance table; 8%/12% breakers; interruption → re-opening auction in the simulator and OMS |
| `portfolio-tax.test.ts` | FIFO P&L with fees; 25% tax; loss offset; tax years; CPI real gain; sale preview |
| `simulator.integration.test.ts` | Full Monday, Friday and Chol HaMoed replays; bonds opening before shares; opening delays; no skipped phases; ETF tracking; orders through the live simulator |
| `stream-server.integration.test.ts` | Real HTTP + WebSocket round-trips; protocol validation; config validation |
| `chart.test.ts` | SMA/EMA/Bollinger/RSI/MACD/VWAP/Heikin-Ashi; Israel-time candle bucketing; daily/weekly candles; line extension |
| `standalone.test.ts` | In-browser engine speaks the same protocol, including `getBars` candles |

## Windows note

`package.json` overrides `rollup` with `@rollup/wasm-node`. Some Windows machines run Application Control (Smart App Control / WDAC), which blocks Rollup's native `.node` binary that Vite and Vitest load. The WebAssembly build works everywhere and is only slightly slower. You can remove the override if your machine allows native modules.
