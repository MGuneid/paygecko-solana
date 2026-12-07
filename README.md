# PayGecko — Pay With Any Solana Token

**Track:** Consumer Apps — *Long Tail: A CoinGecko API Hackathon on Solana*  
**Attribution:** [Powered by CoinGecko API](https://www.coingecko.com/en/api)

- **Live demo:** `<LIVE_URL>`
- **Demo video:** `<VIDEO_URL>`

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

## AI-Assisted Development Disclosure

Built during the *CoinGecko Long Tail on Solana* hackathon window (Dec 2026) with AI-assisted coding and cross-AI verification; all logic, ISO/IEC 18004 pure-JS QR SVG generation, live CoinGecko/Jupiter integration, and automated `node --test` checks (`24/24` passing) were locally reviewed and executed against live endpoints.

---

[Powered by CoinGecko API](https://www.coingecko.com/en/api)
