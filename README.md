# ArbitrageOS Observation Desk Web (`cex-arbitrage-desk-web`)

**English** | **[简体中文](./README.zh-CN.md)**

Standalone **Read-Only Real-Time Quantitative Observation & Audit Desk Web Application** (`:3001`) for the **ArbitrageOS Multi-Repository Quantitative Suite**.

Physically isolated in its own Git repository so auditors, LPs, shareholders, risk monitors, and trading-floor wallboard developers can access and deploy the observation frontend **without any access to admin views, API vault modals, order/mutation controls, or proprietary Rust trading code**.

---

## ArbitrageOS 5-Repository Commercial Suite

| Repository | Role | Default Port | Security Zone |
|------------|------|--------------|---------------|
| **[`cex-arbitrage-system`](https://github.com/dhlyf666666/cex-arbitrage-system)** | Core Rust Quant Engine & **`arb-admin-api`** Control-Plane | `:8080` | Private Control Network |
| **[`cex-arbitrage-worker`](https://github.com/dhlyf666666/cex-arbitrage-worker)** | Autonomous Headless Execution Node (**`arb-worker`**) | `:9091+` | Regional Exchange Colocation |
| **[`cex-arbitrage-desk-api`](https://github.com/dhlyf666666/cex-arbitrage-desk-api)** | Physically Isolated Read-Only **`arb-desk-api`** | `:8081` | Observer / Audit DMZ |
| **[`cex-arbitrage-admin-web`](https://github.com/dhlyf666666/cex-arbitrage-admin-web)** | Standalone **Admin Console Web** | `:3000` | Private Control Network |
| **[`cex-arbitrage-desk-web`](https://github.com/dhlyf666666/cex-arbitrage-desk-web)** *(This Repo)* | Standalone Read-Only **Observation Desk Web** | `:3001` | Observer / Audit DMZ |

---

## Key Capabilities & Security Isolation

- **100% Read-Only Surface**: Connects exclusively to [`cex-arbitrage-desk-api (:8081)`](https://github.com/dhlyf666666/cex-arbitrage-desk-api) via authenticated Bearer session tokens (`POST /api/desk/auth/login` + `/ws?token=...`). Contains **zero** admin HTML/JS, **zero** vault inputs, and **zero** pause/kill/order/mutation buttons.
- **10 Apple HIG Real-Time Telemetry Views (`EN / 中文` Bilingual, Light & Dark Modes)**:
  1. **PnL Overview**: Protected Total NAV, net realized profit curve, active strategies, and latest net-positive opportunities.
  2. **Live Arbitrage Signals**: Segmented filters across Spatial, Funding Carry, Triangular, and Dislocation Wick Sniper signals.
  3. **Multi-Exchange Orderbooks & Funding**: Live Spot & Perp depth + annualized APR ranking across Binance, OKX, Bybit, and AstralX (OpenAPI V10).
  4. **WS Connections & Bandwidth Governor**: Per-exchange socket shard load & automatic idle-topic bandwidth savings.
  5. **Delta-Neutral Hedged Positions**: Liquidation safety distance, 5-level ADL queue lights, and settled funding yield.
  6. **Execution Blotter & Dust Monitor**: Dual-leg fills, auto-unwinds, triangular graph cycles, and authenticated CSV export.
  7. **PnL Waterfall & Alpha Decay**: Gross spread / funding / rebates vs. Taker fees / slippage + 50ms/150ms survival benchmarks.
  8. **Black-Swan Defense Shields**: Frozen-wallet trap guard, stablecoin depeg breaker, and per-venue isolation telemetry.
  9. **Distributed `arb-worker` Fleet Topology**: Regional node heartbeats, measured exchange RTTs, fencing lease epochs, and failover audit feed.
  10. **Intra-Node Multi-Core Shards**: $O(1)$ inverted symbol index pruning, conflation backpressure, and `catch_unwind` sandbox health.
- **120fps Scroll-Safe RCU WebSocket Scheduler**: Coalesces high-frequency pushes onto `requestAnimationFrame` and pauses DOM mutations during active scroll gestures.

## Screenshots

![Real-Time PnL Overview](./docs/assets/en/desk-overview.png)
![Multi-Exchange Orderbooks & Funding Rates](./docs/assets/en/desk-market-orderbooks.png)

---

## Quickstart

```bash
git clone https://github.com/dhlyf666666/cex-arbitrage-desk-web.git
cd cex-arbitrage-desk-web

# Run automated read-only & zero-admin-leakage assertions
npm test

# Start standalone Observation Desk Web on :3001 -> arb-desk-api :8081
ARB_DESK_WEB_PORT=3001 ARB_DESK_API_URL="http://127.0.0.1:8081" npm start
```

### Container Deployment (Nginx)

```bash
docker build -t cex-arbitrage-desk-web .
docker run -d -p 3001:3001 --name arb-desk-web cex-arbitrage-desk-web
```

---

## Sponsor & License

- **TRON (TRC20) Sponsor**: `TAyjKbXhFkoiX3LfXjXXyiYJvs6tsq9uzu`
- Released under the [MIT License](./LICENSE).
