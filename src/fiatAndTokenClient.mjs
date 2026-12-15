import fs from 'node:fs';
import path from 'node:path';

/**
 * Server-side CoinGecko & Jupiter Lite market client for PayGecko.
 * Zero hardcoded fallback prices: every fiat rate, token reserve, security flag,
 * and swap quote comes from live HTTP calls or an injected fetch implementation in tests.
 */

const OVERRIDABLE_ENV_KEYS = new Set(['COINGECKO_API_KEY', 'COINGECKO_API_TIER']);

export function loadLocalEnv(cwd = process.cwd()) {
  const envPath = path.join(cwd, '.env');
  if (!fs.existsSync(envPath)) return;
  let raw = '';
  try {
    raw = fs.readFileSync(envPath, 'utf-8');
  } catch {
    return;
  }
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    let key = line.slice(0, eqIdx).trim();
    if (key.startsWith('export ')) key = key.slice(7).trim();
    if (!key || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }
    if (OVERRIDABLE_ENV_KEYS.has(key) || process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOL_MINT = 'So11111111111111111111111111111111111111112';

export const SUPPORTED_FIATS = [
  { code: 'CAD', symbol: 'CA$', name: 'Canadian Dollar' },
  { code: 'USD', symbol: '$', name: 'US Dollar' },
  { code: 'EUR', symbol: '€', name: 'Euro' },
  { code: 'GBP', symbol: '£', name: 'British Pound' },
  { code: 'AUD', symbol: 'A$', name: 'Australian Dollar' },
  { code: 'JPY', symbol: '¥', name: 'Japanese Yen' },
  { code: 'NGN', symbol: '₦', name: 'Nigerian Naira' },
  { code: 'PHP', symbol: '₱', name: 'Philippine Peso' },
  { code: 'MYR', symbol: 'RM', name: 'Malaysian Ringgit' },
];

export const VERIFIED_SOLANA_TOKENS = [
  { mint: SOL_MINT, symbol: 'SOL', name: 'Solana', decimals: 9, isNativeSol: true, isStablecoin: false },
  { mint: USDC_MINT, symbol: 'USDC', name: 'USD Coin', decimals: 6, isNativeSol: false, isStablecoin: true },
  { mint: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', symbol: 'PYUSD', name: 'PayPal USD', decimals: 6, isNativeSol: false, isStablecoin: true },
  { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', name: 'Bonk', decimals: 5, isNativeSol: false, isStablecoin: false },
  { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP', name: 'Jupiter', decimals: 6, isNativeSol: false, isStablecoin: false },
  { mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', symbol: 'WIF', name: 'dogwifhat', decimals: 6, isNativeSol: false, isStablecoin: false },
  { mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', symbol: 'JitoSOL', name: 'Jito Staked SOL', decimals: 9, isNativeSol: false, isStablecoin: false },
  { mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', symbol: 'mSOL', name: 'Marinade Staked SOL', decimals: 9, isNativeSol: false, isStablecoin: false },
];

function parseBooleanFlag(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const norm = val.trim().toLowerCase();
    if (norm === 'yes' || norm === 'true') return true;
    if (norm === 'no' || norm === 'false') return false;
  }
  return null;
}

function toNum(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

export class MarketClientError extends Error {
  constructor(message, { status = 502, code = 'UPSTREAM_ERROR' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class FiatAndTokenClient {
  constructor({
    apiKey,
    tier,
    fetchImpl = globalThis.fetch,
    cacheTtlMs = 60_000,
    timeoutMs = 12_000,
    jupiterBaseUrl = 'https://lite-api.jup.ag',
  } = {}) {
    loadLocalEnv();
    const resolvedApiKey = apiKey !== undefined ? apiKey : (process.env.COINGECKO_API_KEY || '');
    const resolvedTier = tier !== undefined ? tier : (process.env.COINGECKO_API_TIER || 'demo');
    this.apiKey = String(resolvedApiKey || '').trim();
    this.tier = String(resolvedTier || 'demo').trim().toLowerCase() === 'pro' ? 'pro' : 'demo';
    this.fetchImpl = fetchImpl;
    this.cacheTtlMs = cacheTtlMs;
    this.timeoutMs = timeoutMs;
    this.jupiterBaseUrl = jupiterBaseUrl.replace(/\/+$/, '');
    this.cache = new Map();
    this.baseUrl =
      this.tier === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
  }

  getCache(key) {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry.value;
  }

  setCache(key, value, ttlMs = this.cacheTtlMs) {
    this.cache.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
    return value;
  }

  async _fetchJsonWithRetry(url, headers = {}, retries = 2) {
    let attempt = 0;
    while (true) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url, {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'PayGecko/1.0',
            ...headers,
          },
          signal: controller.signal,
        });
        if (res.status === 429 && attempt < retries) {
          const retryAfterSec = Number(res.headers?.get?.('retry-after') || 0);
          const delayMs = retryAfterSec > 0 ? Math.min(retryAfterSec * 1000, 3000) : 300 * 2 ** attempt;
          attempt += 1;
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        if (!res.ok) {
          await res.text().catch(() => '');
          let safeTarget = 'upstream provider';
          try {
            const parsed = new URL(url);
            safeTarget = `${parsed.hostname}${parsed.pathname}`;
          } catch {
            // keep generic label
          }
          throw new MarketClientError(`Upstream HTTP ${res.status} from ${safeTarget}.`, {
            status: res.status === 404 ? 404 : 502,
            code: `HTTP_${res.status}`,
          });
        }
        return await res.json();
      } catch (err) {
        if (err instanceof MarketClientError) throw err;
        if (attempt < retries) {
          attempt += 1;
          await new Promise((r) => setTimeout(r, 250 * attempt));
          continue;
        }
        let safeTarget = 'upstream provider';
        try {
          const parsed = new URL(url);
          safeTarget = `${parsed.hostname}${parsed.pathname}`;
        } catch {
          // keep generic label
        }
        throw new MarketClientError(`Upstream fetch failed for ${safeTarget}: ${err?.message || 'network error'}`, {
          status: 502,
          code: 'NETWORK_ERROR',
        });
      } finally {
        clearTimeout(timer);
      }
    }
  }

  async coingeckoGet(endpointPath) {
    const path = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
    const url = `${this.baseUrl}${path}`;
    const headers = {};
    if (this.apiKey) {
      headers[this.tier === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = this.apiKey;
    }
    return this._fetchJsonWithRetry(url, headers);
  }

  async getFiatRates() {
    const cached = this.getCache('fiat_rates');
    if (cached) return cached;

    const vs = SUPPORTED_FIATS.map((f) => f.code.toLowerCase()).join(',');
    const endpoint = `/simple/price?ids=usd-coin,solana&vs_currencies=${vs}`;
    const data = await this.coingeckoGet(endpoint);
    const usdcRates = data?.['usd-coin'];
    const solRates = data?.solana;
    if (!usdcRates || typeof usdcRates.usd !== 'number') {
      throw new MarketClientError('CoinGecko /simple/price returned incomplete usd-coin rates.', {
        code: 'INVALID_FX_PAYLOAD',
      });
    }

    const rates = {};
    for (const f of SUPPORTED_FIATS) {
      const key = f.code.toLowerCase();
      if (typeof usdcRates[key] === 'number' && usdcRates[key] > 0) {
        rates[f.code] = {
          code: f.code,
          symbol: f.symbol,
          name: f.name,
          usdcPerFiat: 1 / usdcRates[key],
          fiatPerUsdc: usdcRates[key],
          solPriceFiat: typeof solRates?.[key] === 'number' ? solRates[key] : null,
        };
      }
    }

    return this.setCache('fiat_rates', {
      fetchedAt: new Date().toISOString(),
      endpoint,
      rates,
    });
  }

  async getPopularSolanaTokens() {
    const cached = this.getCache('popular_tokens');
    if (cached) return cached;

    const endpoint = '/onchain/networks/solana/trending_pools?include=base_token&page=1';
    let trendingTokens = [];
    try {
      const payload = await this.coingeckoGet(endpoint);
      const tokenMap = new Map();
      for (const inc of payload?.included || []) {
        if (inc?.type === 'token') {
          const id = String(inc.id || '');
          const mint = id.startsWith('solana_') ? id.slice(7) : '';
          if (mint) {
            tokenMap.set(id, {
              mint,
              symbol: inc.attributes?.symbol || 'TOKEN',
              name: inc.attributes?.name || 'Solana Token',
              decimals: Number(inc.attributes?.decimals ?? 6),
              imageUrl: inc.attributes?.image_url || null,
            });
          }
        }
      }
      for (const pool of (payload?.data || []).slice(0, 8)) {
        const baseId = pool?.relationships?.base_token?.data?.id;
        const tok = baseId ? tokenMap.get(baseId) : null;
        if (!tok) continue;
        trendingTokens.push({
          ...tok,
          priceUsd: toNum(pool?.attributes?.base_token_price_usd),
          poolLiquidityUsd: toNum(pool?.attributes?.reserve_in_usd),
          isTrending: true,
          isNativeSol: tok.mint === SOL_MINT,
          isStablecoin: tok.mint === USDC_MINT,
        });
      }
    } catch {
      trendingTokens = [];
    }

    const byMint = new Map();
    for (const tok of VERIFIED_SOLANA_TOKENS) {
      byMint.set(tok.mint, { ...tok, isVerifiedPreset: true, isTrending: false });
    }
    for (const t of trendingTokens) {
      if (!byMint.has(t.mint)) {
        byMint.set(t.mint, { ...t, isVerifiedPreset: false });
      } else {
        const existing = byMint.get(t.mint);
        byMint.set(t.mint, { ...existing, isTrending: true, imageUrl: t.imageUrl || existing.imageUrl });
      }
    }

    return this.setCache('popular_tokens', {
      fetchedAt: new Date().toISOString(),
      endpoint,
      tokens: Array.from(byMint.values()),
    });
  }

  async getTokenLiquidityAndSafety(mint) {
    const cleanMint = String(mint || '').trim();
    const cacheKey = `token_safety:${cleanMint}`;
    const cached = this.getCache(cacheKey);
    if (cached) return cached;

    const tokEndpoint = `/onchain/networks/solana/tokens/${cleanMint}`;
    const infoEndpoint = `/onchain/networks/solana/tokens/${cleanMint}/info`;
    const poolsEndpoint = `/onchain/networks/solana/tokens/${cleanMint}/pools?page=1`;

    const [tokData, infoData, poolsData] = await Promise.all([
      this.coingeckoGet(tokEndpoint),
      this.coingeckoGet(infoEndpoint).catch(() => null),
      this.coingeckoGet(poolsEndpoint).catch(() => null),
    ]);

    const attr = tokData?.data?.attributes || {};
    const priceUsd = toNum(attr.price_usd);
    if (priceUsd <= 0) {
      throw new MarketClientError(`No live USD spot price available for Solana mint ${cleanMint}.`, {
        status: 404,
        code: 'NO_PRICE_DATA',
      });
    }

    const preset = VERIFIED_SOLANA_TOKENS.find((t) => t.mint === cleanMint);
    const decimals = Number.isInteger(attr.decimals) ? attr.decimals : (preset?.decimals ?? 6);
    const pools = Array.isArray(poolsData?.data) ? poolsData.data : [];
    const sortedPools = [...pools].sort(
      (a, b) => toNum(b?.attributes?.reserve_in_usd) - toNum(a?.attributes?.reserve_in_usd),
    );
    const bestPool = sortedPools[0] || null;
    const bestPoolAttrs = bestPool?.attributes || {};
    const topPoolLiquidityUsd = toNum(bestPoolAttrs.reserve_in_usd) || toNum(attr.total_reserve_in_usd);
    const infoAttr = infoData?.data?.attributes || {};
    const endpointsUsed = [tokEndpoint];
    if (infoData) endpointsUsed.push(infoEndpoint);
    if (poolsData) endpointsUsed.push(poolsEndpoint);

    let topHoldersPct = toNum(infoAttr?.holders?.distribution_percentage?.top_10) || null;
    if (this.tier === 'pro') {
      try {
        const topHoldersEp = `/onchain/networks/solana/tokens/${cleanMint}/top_holders`;
        const th = await this.coingeckoGet(topHoldersEp);
        endpointsUsed.push(topHoldersEp);
        const topPct = (th?.data?.attributes?.holders || [])
          .slice(0, 10)
          .reduce((acc, h) => acc + toNum(h?.percentage), 0);
        if (topPct > 0) topHoldersPct = Number(topPct.toFixed(2));
      } catch {
        // Optional Pro enhancement only
      }
    }

    const result = {
      mint: cleanMint,
      symbol: String(attr.symbol || preset?.symbol || 'TOKEN'),
      name: String(attr.name || preset?.name || cleanMint.slice(0, 8)),
      decimals,
      isNativeSol: cleanMint === SOL_MINT,
      isVerifiedPreset: Boolean(preset),
      isStablecoin: Boolean(preset?.isStablecoin),
      priceUsd,
      volume24hUsd: toNum(attr.volume_usd?.h24),
      totalReserveUsd: toNum(attr.total_reserve_in_usd),
      topPoolAddress: bestPoolAttrs.address || null,
      topPoolName: bestPoolAttrs.name || null,
      topPoolDex: bestPool?.relationships?.dex?.data?.id || null,
      topPoolLiquidityUsd,
      gtScore: typeof infoAttr.gt_score === 'number' ? Number(infoAttr.gt_score.toFixed(1)) : null,
      mintAuthorityActive: parseBooleanFlag(infoAttr.mint_authority),
      freezeAuthorityActive: parseBooleanFlag(infoAttr.freeze_authority),
      isHoneypot: parseBooleanFlag(infoAttr.is_honeypot),
      holderCount: infoAttr?.holders?.count ?? null,
      top10HoldersPct: topHoldersPct,
      endpointsUsed,
      fetchedAt: new Date().toISOString(),
    };

    return this.setCache(cacheKey, result);
  }

  async getJupiterTokenToUsdcQuote({ inputMint, invoiceUsdc, tokenInfo }) {
    const cleanMint = String(inputMint || '').trim();
    const decimals = Number(tokenInfo?.decimals ?? 6);
    const scale = 10 ** decimals;

    if (cleanMint === USDC_MINT) {
      const usdcAtomic = Math.max(1, Math.round(invoiceUsdc * 1_000_000));
      return {
        isDirectUsdc: true,
        swapMode: 'Direct',
        inAmountAtomic: String(usdcAtomic),
        outAmountAtomic: String(usdcAtomic),
        tokenAmount: Number((usdcAtomic / 1_000_000).toFixed(6)),
        outUsdc: Number((usdcAtomic / 1_000_000).toFixed(6)),
        priceImpactPct: 0,
        routeLabels: ['Direct USDC Transfer (0 swap slippage)'],
        quoteEndpoint: 'direct://usdc-transfer',
      };
    }

    const targetOutAtomic = Math.max(1, Math.round(invoiceUsdc * 1_000_000));
    const exactOutUrl = `${this.jupiterBaseUrl}/swap/v1/quote?inputMint=${encodeURIComponent(cleanMint)}&outputMint=${USDC_MINT}&amount=${targetOutAtomic}&slippageBps=50&swapMode=ExactOut`;

    try {
      const q = await this._fetchJsonWithRetry(exactOutUrl, {}, 1);
      const inAtomic = Number(q?.inAmount || 0);
      const outAtomic = Number(q?.outAmount || targetOutAtomic);
      if (inAtomic > 0) {
        const tokenAmount = inAtomic / scale;
        const routeLabels = (q?.routePlan || [])
          .map((rp) => rp?.swapInfo?.label)
          .filter(Boolean);
        return {
          isDirectUsdc: false,
          swapMode: 'ExactOut',
          inAmountAtomic: String(q.inAmount),
          outAmountAtomic: String(q.outAmount || targetOutAtomic),
          tokenAmount,
          outUsdc: outAtomic / 1_000_000,
          priceImpactPct: Math.abs(toNum(q?.priceImpactPct)) * 100,
          routeLabels: routeLabels.length ? [...new Set(routeLabels)] : ['Jupiter Aggregated'],
          quoteEndpoint: '/swap/v1/quote?swapMode=ExactOut',
        };
      }
    } catch {
      // Fall back to ExactIn estimate when a long-tail AMM does not support ExactOut
    }

    const estTokenAmt = invoiceUsdc / tokenInfo.priceUsd;
    const estInAtomic = Math.max(1, Math.round(estTokenAmt * scale));
    const exactInUrl = `${this.jupiterBaseUrl}/swap/v1/quote?inputMint=${encodeURIComponent(cleanMint)}&outputMint=${USDC_MINT}&amount=${estInAtomic}&slippageBps=50&swapMode=ExactIn`;
    try {
      const q = await this._fetchJsonWithRetry(exactInUrl, {}, 1);
      const inAtomic = Number(q?.inAmount || estInAtomic);
      const outAtomic = Number(q?.outAmount || 0);
      const outUsdc = outAtomic / 1_000_000;
      const routeLabels = (q?.routePlan || [])
        .map((rp) => rp?.swapInfo?.label)
        .filter(Boolean);
      return {
        isDirectUsdc: false,
        swapMode: 'ExactIn',
        inAmountAtomic: String(q?.inAmount || estInAtomic),
        outAmountAtomic: String(q?.outAmount || 0),
        tokenAmount: inAtomic / scale,
        outUsdc,
        quoteUnderfunded: outUsdc <= 0 || outUsdc < invoiceUsdc * 0.9,
        priceImpactPct: Math.abs(toNum(q?.priceImpactPct)) * 100,
        routeLabels: routeLabels.length ? [...new Set(routeLabels)] : ['Jupiter Aggregated'],
        quoteEndpoint: '/swap/v1/quote?swapMode=ExactIn',
      };
    } catch (err) {
      return {
        isDirectUsdc: false,
        swapMode: 'Unavailable',
        inAmountAtomic: String(estInAtomic),
        outAmountAtomic: '0',
        tokenAmount: estTokenAmt,
        outUsdc: 0,
        priceImpactPct: null,
        routeLabels: [],
        quoteError: err?.message || 'No Jupiter swap route available',
        quoteEndpoint: '/swap/v1/quote',
      };
    }
  }
}
