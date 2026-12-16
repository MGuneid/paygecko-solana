# PayGecko — Pay With Any Solana Token

**Track:** Consumer Apps — *Long Tail: A CoinGecko API Hackathon on Solana*  
**Attribution:** [Powered by CoinGecko API](https://www.coingecko.com/en/api)

- **Live demo:** `<LIVE_URL>`
- **Demo video:** https://youtu.be/_meIdKQ_b2Q

PayGecko lets everyday merchants price an invoice in their local currency (`CAD`, `USD`, `EUR`, `GBP`, `AUD`, `JPY`, `NGN`, `PHP`, `MYR`) while customers pay in **any Solana token** (`SOL`, `USDC`, `PYUSD`, `JUP`, `BONK`, `WIF`, `JitoSOL`, `mSOL`, or any custom SPL mint). PayGecko values the local invoice in USDC via CoinGecko FX, checks live pool depth, token->USDC Jupiter slippage, and token safety flags in plain English (`SAFE`, `CAUTION`, or `BLOCKED`), withholds QRs on `BLOCKED` verdicts, and renders a scannable Solana Pay transfer QR (`solana:<merchant>?...`) alongside a read-only Blink metadata preview.

---

## Architecture

```mermaid
flowchart LR
  UI["Consumer Checkout UI (public/index.html + app.js)"]
  SRV["Hardened Node.js 24 Server (src/server.mjs)"]
  CG["CoinGecko REST API (/simple/price, /onchain/networks/solana/*)"]
  JUP["Jupiter Lite Quote API (/swap/v1/quote ExactOut / ExactIn)"]
  ENG["Checkout & Safety Engine (src/checkoutEngine.mjs)"]
  QR["Pure-JS ISO/IEC 18004 QR Encoder (src/qrSvg.mjs)"]

  UI -- "POST /api/quote" --> SRV
  SRV -- "x-cg-demo/pro-api-key (60s TTL cache)" --> CG
  SRV -- "Token -> USDC quote" --> JUP
  SRV --> ENG
  ENG --> QR
  QR -- "Self-contained SVG + solana: URI + Blink JSON" --> UI
```

---

## CoinGecko Endpoints Used

| Endpoint | Purpose in PayGecko |
|---|---|
| `/api/v3/simple/price?ids=usd-coin,solana&vs_currencies=...` | Converts local fiat invoices (`CAD`, `USD`, `EUR`, `GBP`, `AUD`, `JPY`, `NGN`, `PHP`, `MYR`) into exact USDC reference valuations |
| `/api/v3/onchain/networks/solana/trending_pools?include=base_token` | Discovers trending Solana tokens alongside verified consumer presets |
| `/api/v3/onchain/networks/solana/tokens/{mint}` | Fetches live USD spot price, symbol, decimals, and 24h volume for any customer token |
| `/api/v3/onchain/networks/solana/tokens/{mint}/info` | Reads honeypot flag, mint authority, freeze authority, and holder distribution |
| `/api/v3/onchain/networks/solana/tokens/{mint}/pools?page=1` | Measures top Solana pool liquidity USD to warn or block thin/illiquid tokens |
| `/api/v3/onchain/networks/solana/tokens/{mint}/top_holders` *(Pro/Analyst)* | Optional deeper top-10 holder concentration check when `COINGECKO_API_TIER=pro` |

---

## One-Command Local Quickstart

Zero external `npm` packages required (Node.js `>= 24.0.0` built-ins only):

```bash
cp .env.example .env
# Add your CoinGecko key to .env (COINGECKO_API_KEY=...) and set COINGECKO_API_TIER=demo or pro
npm test
npm start
```

Open `http://127.0.0.1:3104` in your browser.

---

## Safety & Read-Only Scope

- **No private keys or signing:** PayGecko generates standard `solana:` Pay transfer URIs, SVG QR codes (withheld cleanly when `safety.status === 'BLOCKED'`), and read-only Blink metadata previews (`GET /actions.json`, `GET /api/actions/pay`) without ever touching private keys, executing live swaps, or sending onchain transactions.
- **Server-side API key proxy:** `COINGECKO_API_KEY` stays strictly in server memory (`env`) and never reaches browser JavaScript.
- **Origin & rate limiting:** Cross-origin `/api/*` requests fail closed with HTTP `403`, `/api/quote` enforces per-IP sliding-window limits (`429`), and invalid inputs return structured JSON `400` messages (zero `500` errors).

---

## How Solana is used

- **Native SOL & SPL token mints:** Supports native `SOL` (`So11111111111111111111111111111111111111112`), `USDC`, `PYUSD`, `JUP`, `BONK`, `WIF`, `JitoSOL`, `mSOL`, and any custom Base58 Solana SPL token mint.
- **Jupiter Lite swap quotes:** Queries Jupiter Lite (`/swap/v1/quote` in `ExactOut` mode, falling back to `ExactIn` when needed) to price non-USDC tokens against the merchant's USDC invoice target and surface live price impact and DEX route labels.
- **RFC-3986 Solana Pay URIs & SVG QR codes:** Builds compliant `solana:<merchant>?amount=...` URIs (omitting `spl-token` for native SOL, including `spl-token=<mint>` for SPL tokens, and compacting fields cleanly under the 287-byte QR ceiling) rendered via a pure-JS ISO/IEC 18004 SVG QR generator (`src/qrSvg.mjs`), and withholds QRs automatically on `BLOCKED` safety verdicts.
- **Read-only Blink metadata preview routes:** Exposes CORS-open Solana Actions metadata routes (`GET /actions.json` and `GET /api/actions/pay`) returning `X-Action-Version: 2.1.3` preview metadata for inspection.
- **Strictly read-only scope:** PayGecko never stores private keys, constructs or signs transactions, or executes live swaps.

---

## Screenshots

![PayGecko SOL Checkout](docs/screenshots/01-checkout-sol.png)
![PayGecko JUP Invoice & Blink Preview](docs/screenshots/02-invoice-jup-blink.png)

---

## Development & Verification

Implemented and verified locally against CoinGecko, Solana, and Jupiter endpoints; full 26-test automated suite passes cleanly via `npm test` (`26/26`).

