import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { encodeQrMatrix, renderQrSvg } from '../src/qrSvg.mjs';
import {
  FiatAndTokenClient,
  SOL_MINT,
  USDC_MINT,
  loadLocalEnv,
} from '../src/fiatAndTokenClient.mjs';
import {
  buildSolanaActionMetadata,
  buildSolanaPayUri,
  convertFiatToUsdc,
  evaluateCheckoutSafety,
  formatTokenAmount,
  isValidSolanaAddress,
} from '../src/checkoutEngine.mjs';
import { createPayGeckoServer, isAllowedOrigin } from '../src/server.mjs';

const VALID_MERCHANT = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const VALID_JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

function makeFakeFetch() {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const u = String(url);
    if (u.includes('/simple/price')) {
      return new Response(
        JSON.stringify({
          'usd-coin': { usd: 1, cad: 1.42, eur: 0.92, gbp: 0.77, aud: 1.52, jpy: 160.5, ngn: 1355.0, php: 64.2, myr: 4.17 },
          solana: { usd: 62.0, cad: 88.04, eur: 57.04 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('/trending_pools')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              attributes: { base_token_price_usd: '0.215', reserve_in_usd: '1450000' },
              relationships: { base_token: { data: { id: `solana_${VALID_JUP_MINT}` } } },
            },
          ],
          included: [
            {
              type: 'token',
              id: `solana_${VALID_JUP_MINT}`,
              attributes: { symbol: 'JUP', name: 'Jupiter', decimals: 6 },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.endsWith(`/tokens/${VALID_JUP_MINT}/info`)) {
      return new Response(
        JSON.stringify({
          data: {
            attributes: {
              gt_score: 89.6,
              is_honeypot: 'no',
              mint_authority: 'no',
              freeze_authority: 'no',
              holders: { count: 800000, distribution_percentage: { top_10: '64.5' } },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes(`/tokens/${VALID_JUP_MINT}/pools`)) {
      return new Response(
        JSON.stringify({
          data: [
            {
              attributes: { address: 'pool1', name: 'JUP / SOL', reserve_in_usd: '1450000' },
              relationships: { dex: { data: { id: 'orca' } } },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.endsWith(`/tokens/${VALID_JUP_MINT}`)) {
      return new Response(
        JSON.stringify({
          data: {
            attributes: {
              symbol: 'JUP',
              name: 'Jupiter',
              decimals: 6,
              price_usd: '0.215',
              volume_usd: { h24: '6200000' },
              total_reserve_in_usd: '3050000',
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('lite-api.jup.ag/swap/v1/quote')) {
      return new Response(
        JSON.stringify({
          inAmount: '82000000',
          outAmount: '17605634',
          priceImpactPct: '0.0004',
          routePlan: [{ swapInfo: { label: 'Orca' } }, { swapInfo: { label: 'Raydium' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('Not found', { status: 404 });
  };
  return { impl, calls };
}

test('1. convertFiatToUsdc converts CAD, EUR, JPY, and NGN accurately', () => {
  const cad = convertFiatToUsdc({ fiatAmount: 14.2, fiatCurrency: 'cad', usdcPerFiatRate: 1 / 1.42 });
  assert.equal(cad.fiatCurrency, 'CAD');
  assert.equal(cad.invoiceUsdcDisplay, 10);

  const eur = convertFiatToUsdc({ fiatAmount: 92, fiatCurrency: 'EUR', usdcPerFiatRate: 1 / 0.92 });
  assert.equal(eur.invoiceUsdcDisplay, 100);

  const jpy = convertFiatToUsdc({ fiatAmount: 16050, fiatCurrency: 'JPY', usdcPerFiatRate: 1 / 160.5 });
  assert.equal(jpy.invoiceUsdcDisplay, 100);

  const ngn = convertFiatToUsdc({ fiatAmount: 13550, fiatCurrency: 'NGN', usdcPerFiatRate: 1 / 1355 });
  assert.equal(ngn.invoiceUsdcDisplay, 10);
});

test('2. convertFiatToUsdc rejects non-positive inputs cleanly', () => {
  assert.throws(() => convertFiatToUsdc({ fiatAmount: 0, fiatCurrency: 'USD', usdcPerFiatRate: 1 }), RangeError);
  assert.throws(() => convertFiatToUsdc({ fiatAmount: 10, fiatCurrency: 'USD', usdcPerFiatRate: -1 }), RangeError);
});

test('3. evaluateCheckoutSafety returns SAFE for deep liquid, low-impact non-honeypot token', () => {
  const verdict = evaluateCheckoutSafety({
    invoiceUsdc: 25,
    tokenInfo: {
      topPoolLiquidityUsd: 2_500_000,
      isHoneypot: false,
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      isStablecoin: false,
    },
    jupiterQuote: { priceImpactPct: 0.08, tokenAmount: 0.4 },
  });
  assert.equal(verdict.status, 'SAFE');
  assert.equal(verdict.headline, 'Safe to Pay');
  assert.equal(verdict.badgeTone, 'green');
});

test('4. evaluateCheckoutSafety returns CAUTION for moderate liquidity, active authority, or >=1% impact', () => {
  const modLiq = evaluateCheckoutSafety({
    invoiceUsdc: 20,
    tokenInfo: {
      topPoolLiquidityUsd: 45_000,
      isHoneypot: false,
      mintAuthorityActive: true,
      freezeAuthorityActive: false,
      isStablecoin: false,
    },
    jupiterQuote: { priceImpactPct: 1.4, tokenAmount: 100 },
  });
  assert.equal(modLiq.status, 'CAUTION');
  assert.equal(modLiq.headline, 'Check Before Paying');
  assert.ok(modLiq.cautions.length >= 3);
});

test('5. evaluateCheckoutSafety returns BLOCKED for honeypot, <$10k liquidity, or >=5% impact', () => {
  const honeypot = evaluateCheckoutSafety({
    invoiceUsdc: 10,
    tokenInfo: { topPoolLiquidityUsd: 500_000, isHoneypot: true },
    jupiterQuote: { priceImpactPct: 0.1 },
  });
  assert.equal(honeypot.status, 'BLOCKED');
  assert.equal(honeypot.headline, 'Do Not Pay');

  const thin = evaluateCheckoutSafety({
    invoiceUsdc: 10,
    tokenInfo: { topPoolLiquidityUsd: 4_500, isHoneypot: false },
    jupiterQuote: { priceImpactPct: 0.5 },
  });
  assert.equal(thin.status, 'BLOCKED');

  const highImpact = evaluateCheckoutSafety({
    invoiceUsdc: 500,
    tokenInfo: { topPoolLiquidityUsd: 200_000, isHoneypot: false },
    jupiterQuote: { priceImpactPct: 5.5 },
  });
  assert.equal(highImpact.status, 'BLOCKED');
});

test('6. isValidSolanaAddress and formatTokenAmount handle valid and invalid inputs', () => {
  assert.equal(isValidSolanaAddress(VALID_MERCHANT), true);
  assert.equal(isValidSolanaAddress(SOL_MINT), true);
  assert.equal(isValidSolanaAddress('0x1234567890abcdef'), false);
  assert.equal(isValidSolanaAddress('short'), false);
  assert.equal(isValidSolanaAddress('0OIl' + '1'.repeat(30)), false);
  assert.equal(formatTokenAmount(0.12340000, 6), '0.1234');
  assert.equal(formatTokenAmount(10, 6), '10');
});

test('7. buildSolanaPayUri omits spl-token for native SOL and includes spl-token + escaped fields for SPL', () => {
  const nativeUri = buildSolanaPayUri({
    merchantAddress: VALID_MERCHANT,
    tokenMint: SOL_MINT,
    tokenAmount: 0.405,
    decimals: 9,
    label: 'Maple Cafe & Roasters',
    memo: 'Order #99',
  });
  assert.ok(nativeUri.startsWith(`solana:${VALID_MERCHANT}?amount=0.405`));
  assert.ok(!nativeUri.includes('spl-token='));
  assert.ok(nativeUri.includes('label=Maple%20Cafe%20%26%20Roasters'));
  assert.ok(nativeUri.includes('memo=Order%20%2399'));

  const splUri = buildSolanaPayUri({
    merchantAddress: VALID_MERCHANT,
    tokenMint: VALID_JUP_MINT,
    tokenAmount: 82,
    decimals: 6,
    label: 'Studio',
  });
  assert.ok(splUri.includes(`spl-token=${VALID_JUP_MINT}`));
});

test('8. encodeQrMatrix & renderQrSvg produce valid, deterministic QR matrices including 180+ byte Solana URIs', () => {
  const shortMat = encodeQrMatrix('https://www.coingecko.com');
  assert.equal(shortMat.version, 2);
  assert.equal(shortMat.size, 25);
  // Top-left 7x7 finder outer ring must be dark
  for (let i = 0; i < 7; i += 1) {
    assert.equal(shortMat.modules[0][i], 1);
    assert.equal(shortMat.modules[6][i], 1);
    assert.equal(shortMat.modules[i][0], 1);
    assert.equal(shortMat.modules[i][6], 1);
  }
  // Dark module at (4*ver + 9, 8)
  assert.equal(shortMat.modules[4 * shortMat.version + 9][8], 1);
  // ISO/IEC 18004 MSB-first format bit parity between Copy 1 and Copy 2
  const sz = shortMat.size;
  assert.equal(shortMat.modules[8][0], shortMat.modules[sz - 1][8]);
  assert.equal(shortMat.modules[8][7], shortMat.modules[sz - 7][8]);
  assert.equal(shortMat.modules[8][8], shortMat.modules[8][sz - 8]);
  assert.equal(shortMat.modules[0][8], shortMat.modules[8][sz - 1]);

  const longUri = buildSolanaPayUri({
    merchantAddress: VALID_MERCHANT,
    tokenMint: VALID_JUP_MINT,
    tokenAmount: 82.123456,
    decimals: 6,
    label: 'PayGecko Demo Merchant Calgary',
    message: 'Invoice 120 EUR (~130.43 USDC)',
    memo: 'INV-2026-12-001',
  });
  assert.ok(longUri.length >= 165);
  const svgA = renderQrSvg(longUri);
  const svgB = renderQrSvg(longUri);
  assert.equal(svgA, svgB);
  assert.ok(svgA.startsWith('<svg ') && svgA.endsWith('</svg>'));
  assert.ok(svgA.includes('<path d="M'));

  assert.throws(() => renderQrSvg(''), TypeError);
  assert.throws(() => renderQrSvg('A'.repeat(350)), RangeError);
});

test('9. isAllowedOrigin enforces strict CORS/same-origin policy across local and hosted envs', () => {
  const prevSpace = process.env.SPACE_HOST;
  const prevRender = process.env.RENDER_EXTERNAL_URL;
  try {
    process.env.SPACE_HOST = 'paygecko-demo.hf.space';
    process.env.RENDER_EXTERNAL_URL = 'https://paygecko-solana.onrender.com';

    assert.equal(isAllowedOrigin({ headers: {} }), true);
    assert.equal(isAllowedOrigin({ headers: { origin: 'http://127.0.0.1:3104' } }), true);
    assert.equal(isAllowedOrigin({ headers: { origin: 'http://localhost:5173' } }), true);
    assert.equal(
      isAllowedOrigin({ headers: { origin: 'https://custom.app', host: 'custom.app' } }),
      true,
    );
    assert.equal(
      isAllowedOrigin({ headers: { origin: 'http://custom.app', host: 'custom.app' } }),
      false,
    );
    assert.equal(
      isAllowedOrigin({ headers: { origin: 'https://paygecko-demo.hf.space', host: 'localhost:7860' } }),
      true,
    );
    assert.equal(
      isAllowedOrigin({ headers: { origin: 'https://paygecko-solana.onrender.com', host: 'other.local' } }),
      true,
    );
    assert.equal(
      isAllowedOrigin({ headers: { origin: 'https://evil.attacker.com', host: 'paygecko-solana.onrender.com' } }),
      false,
    );
    assert.equal(
      isAllowedOrigin(
        { headers: { origin: 'https://partner.example.org', host: 'localhost' } },
        ['https://partner.example.org'],
      ),
      true,
    );
  } finally {
    if (prevSpace === undefined) delete process.env.SPACE_HOST;
    else process.env.SPACE_HOST = prevSpace;
    if (prevRender === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = prevRender;
  }
});

test('10. FiatAndTokenClient retries 429 and caches responses within TTL', async () => {
  let hits = 0;
  const retryFetch = async () => {
    hits += 1;
    if (hits === 1) {
      return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
    }
    return new Response(JSON.stringify({ 'usd-coin': { usd: 1, cad: 1.4 } }), { status: 200 });
  };
  const client = new FiatAndTokenClient({ fetchImpl: retryFetch, cacheTtlMs: 30_000 });
  const first = await client.getFiatRates();
  const second = await client.getFiatRates();
  assert.equal(hits, 2);
  assert.equal(first.rates.CAD.fiatPerUsdc, 1.4);
  assert.equal(second.rates.CAD.fiatPerUsdc, 1.4);
});

test('11. FiatAndTokenClient skips Jupiter swap for direct USDC payments', async () => {
  const client = new FiatAndTokenClient({
    fetchImpl: async () => {
      throw new Error('Should not call Jupiter for direct USDC');
    },
  });
  const q = await client.getJupiterTokenToUsdcQuote({
    inputMint: USDC_MINT,
    invoiceUsdc: 42.5,
    tokenInfo: { decimals: 6 },
  });
  assert.equal(q.isDirectUsdc, true);
  assert.equal(q.tokenAmount, 42.5);
  assert.equal(q.priceImpactPct, 0);
});

test('12. buildSolanaActionMetadata produces valid read-only Solana Actions preview metadata', () => {
  const meta = buildSolanaActionMetadata({
    baseUrl: 'https://paygecko.example',
    merchant: VALID_MERCHANT,
    fiat: 'CAD',
    amount: 15,
    label: 'Maple Coffee',
  });
  assert.equal(meta.type, 'action');
  assert.equal(meta.previewOnly, true);
  assert.equal(meta.links, undefined);
  assert.ok(meta.title.includes('15 CAD'));
  assert.ok(meta.description.includes('Blink metadata preview only'));
  assert.ok(meta.description.includes('Powered by CoinGecko API'));
});

test('13. HTTP server serves index with CoinGecko attribution, /api/health, /actions.json, and /api/actions/pay', async () => {
  const fake = makeFakeFetch();
  const client = new FiatAndTokenClient({ fetchImpl: fake.impl });
  const server = createPayGeckoServer({ client });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Powered by CoinGecko API'));

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.service, 'paygecko-solana');

    const actionsJsonRes = await fetch(`${base}/actions.json`);
    assert.equal(actionsJsonRes.status, 200);
    assert.equal(actionsJsonRes.headers.get('access-control-allow-origin'), '*');
    const aj = await actionsJsonRes.json();
    assert.ok(Array.isArray(aj.rules) && aj.rules.length >= 1);

    const blinkRes = await fetch(`${base}/api/actions/pay?merchant=${VALID_MERCHANT}&fiat=EUR&amount=50`);
    assert.equal(blinkRes.status, 200);
    assert.equal(blinkRes.headers.get('x-action-version'), '2.1.3');
    const blink = await blinkRes.json();
    assert.ok(blink.title.includes('50 EUR'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('14. HTTP server rejects cross-origin API calls with 403 and invalid /api/quote inputs with 400 (never 500)', async () => {
  const fake = makeFakeFetch();
  const client = new FiatAndTokenClient({ fetchImpl: fake.impl });
  const server = createPayGeckoServer({ client });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    const evilRes = await fetch(`${base}/api/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({}),
    });
    assert.equal(evilRes.status, 403);

    const badPayloads = [
      { merchantAddress: 'bad', fiatCurrency: 'CAD', fiatAmount: 10, payTokenMint: VALID_JUP_MINT },
      { merchantAddress: VALID_MERCHANT, fiatCurrency: 'ZZZ', fiatAmount: 10, payTokenMint: VALID_JUP_MINT },
      { merchantAddress: VALID_MERCHANT, fiatCurrency: 'CAD', fiatAmount: -5, payTokenMint: VALID_JUP_MINT },
      { merchantAddress: VALID_MERCHANT, fiatCurrency: 'CAD', fiatAmount: 10, payTokenMint: 'not-a-mint' },
    ];
    for (const payload of badPayloads) {
      const r = await fetch(`${base}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(r.status, 400);
      const body = await r.json();
      assert.ok(typeof body.error === 'string' && body.error.length > 0);
    }

    const badJson = await fetch(`${base}/api/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{broken-json',
    });
    assert.equal(badJson.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('15. HTTP POST /api/quote produces complete checkout quote, QR SVG, Blink metadata, and attribution', async () => {
  const fake = makeFakeFetch();
  const client = new FiatAndTokenClient({ fetchImpl: fake.impl });
  const server = createPayGeckoServer({ client });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchantAddress: VALID_MERCHANT,
        fiatCurrency: 'CAD',
        fiatAmount: 25,
        payTokenMint: VALID_JUP_MINT,
        label: 'Maple Roasters',
        memo: 'Coffee',
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.safety.status, 'SAFE');
    assert.equal(data.jupiterQuote.tokenAmountFormatted, '82');
    assert.ok(data.solanaPayUri.startsWith(`solana:${VALID_MERCHANT}?amount=82&spl-token=${VALID_JUP_MINT}`));
    assert.ok(data.qrSvg.startsWith('<svg '));
    assert.equal(data.attribution.label, 'Powered by CoinGecko API');
    assert.ok(data.attribution.endpointsUsed.some((e) => e.includes('/simple/price')));
    assert.ok(data.attribution.endpointsUsed.some((e) => e.includes('/swap/v1/quote')));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('16. HTTP POST /api/quote enforces per-IP sliding-window rate limit with 429', async () => {
  const fake = makeFakeFetch();
  const client = new FiatAndTokenClient({ fetchImpl: fake.impl });
  const server = createPayGeckoServer({ client, rateLimitRpm: 2 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const body = JSON.stringify({
      merchantAddress: VALID_MERCHANT,
      fiatCurrency: 'CAD',
      fiatAmount: 10,
      payTokenMint: VALID_JUP_MINT,
    });
    const r1 = await fetch(`${base}/api/quote`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const r2 = await fetch(`${base}/api/quote`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const r3 = await fetch(`${base}/api/quote`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
    assert.ok(Number(r3.headers.get('retry-after')) >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('17. HTTP GET /api/currencies and /api/tokens return CoinGecko attribution', async () => {
  const fake = makeFakeFetch();
  const client = new FiatAndTokenClient({ fetchImpl: fake.impl });
  const server = createPayGeckoServer({ client });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const cur = await (await fetch(`${base}/api/currencies`)).json();
    assert.equal(cur.attribution.label, 'Powered by CoinGecko API');
    assert.ok(cur.rates.CAD.fiatPerUsdc > 0);

    const toks = await (await fetch(`${base}/api/tokens`)).json();
    assert.equal(toks.attribution.label, 'Powered by CoinGecko API');
    assert.ok(toks.tokens.some((t) => t.symbol === 'SOL'));
    assert.ok(toks.tokens.some((t) => t.symbol === 'USDC'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

const livePayClient = new FiatAndTokenClient();
const LIVE_SKIP = livePayClient.apiKey
  ? false
  : 'COINGECKO_API_KEY not set (live integration test skipped)';

test('18. Live smoke test: PayGecko server pulls live CoinGecko FX, token safety, and Jupiter Lite quote', { skip: LIVE_SKIP }, async () => {
  const server = createPayGeckoServer({ client: livePayClient });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchantAddress: VALID_MERCHANT,
        fiatCurrency: 'CAD',
        fiatAmount: 15,
        payTokenMint: SOL_MINT,
        label: 'Live Smoke Checkout',
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.conversion.invoiceUsdc > 0);
    assert.ok(data.token.priceUsd > 0);
    assert.ok(Number(data.jupiterQuote.tokenAmount) > 0);
    assert.ok(data.solanaPayUri.startsWith(`solana:${VALID_MERCHANT}?amount=`));
    assert.ok(data.qrSvg.startsWith('<svg '));
    assert.equal(data.attribution.label, 'Powered by CoinGecko API');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('19. formatTokenAmount respects 0/1 decimals and ISO/IEC 18004 BCH(15,5) format & timing checks pass', () => {
  assert.equal(formatTokenAmount(42, 0), '42');
  assert.equal(formatTokenAmount(42.9, 0), '43');
  assert.equal(formatTokenAmount(1.5, 1), '1.5');
  assert.equal(formatTokenAmount(0.004, 6), '0.004');

  for (const payload of ['A', 'https://www.coingecko.com', 'B'.repeat(287)]) {
    const mat = encodeQrMatrix(payload);
    const sz = mat.size;
    assert.equal(mat.modules[4 * mat.version + 9][8], 1);
    for (let i = 8; i <= sz - 9; i += 1) {
      const expected = i % 2 === 0 ? 1 : 0;
      assert.equal(mat.modules[6][i], expected);
      assert.equal(mat.modules[i][6], expected);
    }
    const bits = [];
    for (let i = 0; i <= 5; i += 1) bits.push(mat.modules[8][i]);
    bits.push(mat.modules[8][7]);
    bits.push(mat.modules[8][8]);
    bits.push(mat.modules[7][8]);
    for (let r = 5; r >= 0; r -= 1) bits.push(mat.modules[r][8]);
    const fmt = bits.reduce((acc, b) => (acc << 1) | (b & 1), 0) ^ 0x5412;
    let rem = fmt;
    for (let b = 14; b >= 10; b -= 1) {
      if ((rem >> b) & 1) rem ^= 0x537 << (b - 10);
    }
    assert.equal(rem & 0x3ff, 0);
  }
});

test('20. QR URI compaction handles 64-char label+memo and non-ASCII labels under 287 UTF-8 bytes', async () => {
  const fake = makeFakeFetch();
  const client = new FiatAndTokenClient({ fetchImpl: fake.impl });
  const server = createPayGeckoServer({ client });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const [label, memo] of [
      ['M'.repeat(64), 'N'.repeat(64)],
      ['東京カフェ渋谷本店決済テストショップ名', '注文12345'],
    ]) {
      const res = await fetch(`${base}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantAddress: VALID_MERCHANT,
          fiatCurrency: 'CAD',
          fiatAmount: 8.5,
          payTokenMint: VALID_JUP_MINT,
          label,
          memo,
        }),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.ok(Buffer.byteLength(data.solanaPayUri, 'utf8') <= 287);
      assert.ok(data.qrSvg.startsWith('<svg '));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('21. BLOCKED quotes withhold QR/URI and quoteUnderfunded ExactIn routes are blocked', async () => {
  const thinEval = evaluateCheckoutSafety({
    invoiceUsdc: 50,
    tokenInfo: { topPoolLiquidityUsd: 250_000, isHoneypot: false },
    jupiterQuote: { quoteUnderfunded: true, outUsdc: 20, priceImpactPct: 0.4 },
  });
  assert.equal(thinEval.status, 'BLOCKED');

  const baseFake = makeFakeFetch();
  const client = new FiatAndTokenClient({
    fetchImpl: async (url, opts) => {
      const u = String(url);
      if (u.includes(`/tokens/${VALID_JUP_MINT}/pools`)) {
        return new Response(
          JSON.stringify({
            data: [{ attributes: { address: 'thin', name: 'Thin Pool', reserve_in_usd: '1200' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return baseFake.impl(url, opts);
    },
  });
  const server = createPayGeckoServer({ client });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchantAddress: VALID_MERCHANT,
        fiatCurrency: 'CAD',
        fiatAmount: 10,
        payTokenMint: VALID_JUP_MINT,
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.safety.status, 'BLOCKED');
    assert.equal(data.qrSvg, null);
    assert.equal(data.solanaPayUri, null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('22. /actions.json supports OPTIONS without dead /pay rule and /api/actions/pay validates fiat & amount', async () => {
  const fake = makeFakeFetch();
  const client = new FiatAndTokenClient({ fetchImpl: fake.impl });
  const server = createPayGeckoServer({ client });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const optRes = await fetch(`${base}/actions.json`, { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

    const ajRes = await fetch(`${base}/actions.json`);
    const aj = await ajRes.json();
    assert.equal(aj.rules.some((r) => r.pathPattern.includes('/pay/')), false);

    const badFiat = await fetch(`${base}/api/actions/pay?merchant=${VALID_MERCHANT}&fiat=FREE&amount=25`);
    assert.equal(badFiat.status, 400);

    const badAmt = await fetch(`${base}/api/actions/pay?merchant=${VALID_MERCHANT}&fiat=CAD&amount=0.00001`);
    assert.equal(badAmt.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('23. SPACE_HOST headers, proxy XFF rate limiting, and private LAN HTTP origins behave safely', async () => {
  const prevSpace = process.env.SPACE_HOST;
  try {
    process.env.SPACE_HOST = 'paygecko-demo.hf.space';
    assert.equal(isAllowedOrigin({ headers: { origin: 'http://192.168.1.50:7860', host: '192.168.1.50:7860' } }), true);
    assert.equal(isAllowedOrigin({ headers: { origin: 'http://custom.app', host: 'custom.app' } }), false);

    const fake = makeFakeFetch();
    const client = new FiatAndTokenClient({ fetchImpl: fake.impl });
    const server = createPayGeckoServer({ client, rateLimitRpm: 1 });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const hRes = await fetch(`${base}/api/health`);
      assert.equal(hRes.headers.get('x-frame-options'), null);
      assert.ok(hRes.headers.get('content-security-policy').includes('https://huggingface.co'));
      assert.ok(hRes.headers.get('content-security-policy').includes("base-uri 'self'"));
      assert.ok(hRes.headers.get('strict-transport-security').includes('max-age=31536000'));

      const makeQuoteReq = (xff) =>
        fetch(`${base}/api/quote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff },
          body: JSON.stringify({
            merchantAddress: VALID_MERCHANT,
            fiatCurrency: 'CAD',
            fiatAmount: 10,
            payTokenMint: VALID_JUP_MINT,
          }),
        });

      const a = await makeQuoteReq('1.1.1.1, 198.51.100.10');
      const b = await makeQuoteReq('1.1.1.1, 198.51.100.11');
      const c = await makeQuoteReq('9.9.9.9, 198.51.100.10');
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
      assert.equal(c.status, 429);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    if (prevSpace === undefined) delete process.env.SPACE_HOST;
    else process.env.SPACE_HOST = prevSpace;
  }
});

test('24. null JSON body returns 400, >16KB body returns HTTP 413 JSON cleanly, and upstream errors redact secrets/URLs', async () => {
  const clientWithErr = new FiatAndTokenClient({
    fetchImpl: async () => new Response('sensitive upstream body dump', { status: 500 }),
  });
  await assert.rejects(
    () => clientWithErr.coingeckoGet('/simple/price?secret_token=abc'),
    (err) => err.status === 502 && !err.message.includes('secret_token') && !err.message.includes('sensitive upstream'),
  );

  const fake = makeFakeFetch();
  const client = new FiatAndTokenClient({ fetchImpl: fake.impl });
  const server = createPayGeckoServer({ client });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const nullRes = await fetch(`${base}/api/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'null',
    });
    assert.equal(nullRes.status, 400);
    const nullData = await nullRes.json();
    assert.equal(nullData.code, 'INVALID_BODY');

    const bigRes = await fetch(`${base}/api/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(20_000) }),
    });
    assert.equal(bigRes.status, 413);
    const bigData = await bigRes.json();
    assert.equal(bigData.code, 'BODY_TOO_LARGE');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('25. loadLocalEnv loads .env values cleanly from a temp folder and restores env vars', () => {
  const prevKey = process.env.COINGECKO_API_KEY;
  const prevTier = process.env.COINGECKO_API_TIER;
  const prevCustom = process.env.PAYGECKO_TEST_CUSTOM;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paygecko-env-'));
  try {
    // Absent .env returns silently
    loadLocalEnv(tmpDir);

    delete process.env.PAYGECKO_TEST_CUSTOM;
    process.env.COINGECKO_API_KEY = 'old-key';
    process.env.COINGECKO_API_TIER = 'demo';

    fs.writeFileSync(
      path.join(tmpDir, '.env'),
      [
        '# comment line',
        '',
        'COINGECKO_API_KEY="cg-test-quoted-key"',
        "COINGECKO_API_TIER='pro'",
        'PAYGECKO_TEST_CUSTOM=hello_world',
      ].join('\n'),
      'utf-8',
    );

    loadLocalEnv(tmpDir);
    assert.equal(process.env.COINGECKO_API_KEY, 'cg-test-quoted-key');
    assert.equal(process.env.COINGECKO_API_TIER, 'pro');
    assert.equal(process.env.PAYGECKO_TEST_CUSTOM, 'hello_world');
  } finally {
    if (prevKey === undefined) delete process.env.COINGECKO_API_KEY;
    else process.env.COINGECKO_API_KEY = prevKey;
    if (prevTier === undefined) delete process.env.COINGECKO_API_TIER;
    else process.env.COINGECKO_API_TIER = prevTier;
    if (prevCustom === undefined) delete process.env.PAYGECKO_TEST_CUSTOM;
    else process.env.PAYGECKO_TEST_CUSTOM = prevCustom;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('26. Malformed Host header over raw http.request to /api/health returns 200 or 403 cleanly (never 500)', async () => {
  const fake = makeFakeFetch();
  const client = new FiatAndTokenClient({ fetchImpl: fake.impl });
  const server = createPayGeckoServer({ client });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const rawRequest = (headers) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/api/health',
            method: 'GET',
            headers,
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf-8') });
            });
          },
        );
        req.on('error', reject);
        req.end();
      });

    const resNoOrigin = await rawRequest({ Host: 'bad host header!!' });
    assert.ok(resNoOrigin.status === 200 || resNoOrigin.status === 403);
    assert.notEqual(resNoOrigin.status, 500);

    const resWithOrigin = await rawRequest({
      Host: 'bad host header!!',
      Origin: 'https://untrusted.example',
    });
    assert.equal(resWithOrigin.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
