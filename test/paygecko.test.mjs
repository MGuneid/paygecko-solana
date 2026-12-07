import test from 'node:test';
import assert from 'node:assert/strict';

import { encodeQrMatrix, renderQrSvg } from '../src/qrSvg.mjs';
import {
  FiatAndTokenClient,
  SOL_MINT,
  USDC_MINT,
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

test('12. buildSolanaActionMetadata produces valid Solana Actions payload', () => {
  const meta = buildSolanaActionMetadata({
    baseUrl: 'https://paygecko.example',
    merchant: VALID_MERCHANT,
    fiat: 'CAD',
    amount: 15,
    label: 'Maple Coffee',
  });
  assert.equal(meta.type, 'action');
  assert.ok(meta.title.includes('15 CAD'));
  assert.ok(meta.description.includes('Powered by CoinGecko API'));
  assert.ok(meta.links.actions[0].href.startsWith('https://paygecko.example/api/actions/pay?'));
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

test('18. Live smoke test: PayGecko server pulls live CoinGecko FX, token safety, and Jupiter Lite quote', async () => {
  const server = createPayGeckoServer({ client: new FiatAndTokenClient() });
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
