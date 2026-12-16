# SUBMISSION: PayGecko

- **Track:** Consumer Apps (*Long Tail: A CoinGecko API Hackathon on Solana*, Superteam Earn)
- **Listing:** https://superteam.fun/earn/listing/long-tail-consumer-apps-with-coingecko-data
- **Deadline:** Tue 15 Dec 2026, 23:59:59 UTC (4:59 PM Calgary MST)
- **Attribution:** [Powered by CoinGecko API](https://www.coingecko.com/en/api)
- **Live demo slot:** `<LIVE_URL>`
- **Demo video slot:** https://youtu.be/_meIdKQ_b2Q

---

## Exact Superteam Earn Form Answers (7/7 Fields)

1. **Public GitHub repository:**
   `https://github.com/MGuneid/paygecko-solana`
2. **Demo video, up to 3 minutes (YouTube, Loom or X), viewable by anyone with the link:**
   https://youtu.be/_meIdKQ_b2Q
3. **Project name and one-line pitch:**
   `PayGecko: a "pay with any Solana token" checkout and Blink companion that prices invoices in 9 local currencies via CoinGecko FX, verifies liquidity and safety in plain English, and renders a zero-dependency Solana Pay QR code. Live: <LIVE_URL>`
4. **What role does Coingecko API play in your project?**
   `CoinGecko powers every FX conversion, token price, and consumer safety check. PayGecko queries /simple/price?ids=usd-coin,solana&vs_currencies=usd,cad,eur,gbp,aud,jpy,ngn,php,myr to value merchant fiat invoices in USDC; /onchain/networks/solana/trending_pools?include=base_token to populate trending Solana payment tokens; and /onchain/networks/solana/tokens/{mint}, /info, and /pools (plus /top_holders when COINGECKO_API_TIER=pro) to verify live USD pricing, pool depth, honeypot flags, and mint/freeze authorities before anyone pays. All calls run through a 60s TTL cached server proxy with 429 retry/backoff, and "Powered by CoinGecko API" appears visibly on every screen.`
5. **How does your project use Solana?**
   `PayGecko supports native SOL and any Solana SPL token mint (including USDC, PYUSD, JUP, BONK, WIF, JitoSOL, mSOL, or pasted custom mints). It fetches live Solana token->USDC swap quotes from Jupiter Lite (ExactOut with ExactIn fallback) to verify slippage impact and equivalent valuation, constructs RFC-3986 Solana Pay transfer URIs (solana:<merchant>?amount=...&spl-token=...&memo=...) rendered as a pure-JS SVG QR code (withheld automatically on BLOCKED tokens and compacting gracefully under the 287-byte QR ceiling), and exposes read-only Blink metadata preview routes (/actions.json and /api/actions/pay). Strictly read-only: no wallet keys stored, no swaps executed, no live transactions.`
6. **Team members' X handles:**
   `<YOUR_X_HANDLE>`
7. **Any feedback on building with Coingecko API? (optional):**
   `Combining /simple/price for multi-fiat USDC conversion with /onchain/networks/solana/tokens/{mint}/info and /pools made it straightforward to translate raw onchain risk data into plain-English consumer safety verdicts ("Safe to Pay" vs "Do Not Pay"). Allowing a batch query for /tokens/{mint}/info across multiple Solana mints in one call would make consumer multi-token wallet pickers even faster.`

---

## Deploy Config

### Option A — Render Blueprint (`render.yaml`)
- Uses [`render.yaml`](render.yaml) (`runtime: node`, `NODE_VERSION=24`, `HOST=0.0.0.0`, `startCommand: npm start`, `healthCheckPath: /api/health`).
- Set secret `COINGECKO_API_KEY` and `COINGECKO_API_TIER=pro` (or `demo`).

### Option B — Hugging Face Spaces (`Dockerfile`)
Create a **Docker** Space (CPU basic free), copy `src/`, `public/`, `package.json`, `Dockerfile`, `.dockerignore`, `.env.example`, `LICENSE`, and add `app_port: 7860` to the Space's `README.md` YAML block:

```yaml
---
title: PayGecko Solana Checkout
emoji: 🦎
sdk: docker
app_port: 7860
---
```

Set `COINGECKO_API_KEY` as a Space secret and `COINGECKO_API_TIER=pro` (or `demo`).

---

## Demo-Video Script & Shot List (2 min 35 sec, max 3 min)

Prep: run `npm start` (or open `<LIVE_URL>`) at `1440px` width, `100%` zoom, single clean tab, no `.env` or API keys visible.

| Time | Screen & Exact Clicks | Spoken Script / Proof Point |
|---|---|---|
| `0:00–0:20` | Open `/` (`http://127.0.0.1:3104` or `<LIVE_URL>`). Point to top bar `#tier-pill` and **Powered by CoinGecko API** badge, plus the two cards (`1. Merchant Invoice`, `2. Customer Pay Card`). | "Everyday shoppers want to pay a local coffee shop in Canadian dollars or Euros without doing mental crypto math, and without accidentally paying with an illiquid or risky token. PayGecko is a consumer-friendly Solana Pay checkout powered live by CoinGecko API." |
| `0:20–0:55` | Click `#sample-coffee-btn` (`Sample: CA$8.50 Coffee`). Wait for `#pay-amount-hero` and `#qr-container` to update. Highlight `#safety-badge` (`SAFE: Safe to Pay`), `#usdc-settlement-line`, `#fx-rate-line`, and `#qr-container`. | "Clicking the CA$8.50 sample converts Canadian dollars to USDC using live CoinGecko FX, quotes the exact SOL amount over Jupiter Lite, verifies deep liquidity and low price impact, and generates a scannable Solana Pay QR code in one step." |
| `0:55–1:35` | Click `#sample-freelance-btn` (`Sample: €120 Design Invoice` paying with `JUP`). Point to `#pay-amount-hero`, `#liquidity-metric`, `#impact-metric`, `#route-metric`, and `#endpoints-list`. | "Now a €120 Euro freelance invoice paid in JUP: CoinGecko pulls JUP's live price, top pool reserves, and mint/freeze authority flags, while Jupiter values the token in USDC and verifies an ExactOut swap route with low price impact before rendering the customer's JUP Solana Pay QR." |
| `1:35–2:10` | Click `#toggle-blink-btn` to reveal `#blink-preview-box`, and click `#copy-uri-btn` beside `#solana-pay-uri`. Optionally paste a thin/custom mint in `#custom-mint-input` and click `#generate-quote-btn` to show `#safety-badge` switching to `CAUTION` or `BLOCKED` on thin liquidity (with QR withheld automatically), or enter an invalid address to show `#error-banner` cleanly returning a `400` without crashing. | "PayGecko also exposes read-only Blink metadata preview routes at `/actions.json` and `/api/actions/pay`, and protects customers by switching the badge to Check Before Paying or Do Not Pay (withholding the QR code) whenever pool liquidity or slippage fails safety thresholds." |
| `2:10–2:35` | Show footer (`Powered by CoinGecko API` + read-only notice) and quick terminal run of `npm test` showing `26/26` tests passing (including live API smoke test). | "Everything runs zero-dependency on Node 24 with the CoinGecko key kept strictly server-side, 26 passing tests, and zero wallet keys stored or live transactions signed. Powered by CoinGecko API." |
