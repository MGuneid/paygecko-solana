import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  FiatAndTokenClient,
  MarketClientError,
  SUPPORTED_FIATS,
  SOL_MINT,
} from './fiatAndTokenClient.mjs';
import {
  buildSolanaActionMetadata,
  buildSolanaPayUri,
  convertFiatToUsdc,
  evaluateCheckoutSafety,
  formatTokenAmount,
  isValidSolanaAddress,
} from './checkoutEngine.mjs';
import { renderQrSvg } from './qrSvg.mjs';
import { createRateLimiter } from './rateLimit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const PUBLIC_REAL = fs.realpathSync(PUBLIC_DIR);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const VALID_FIAT_CODES = new Set(SUPPORTED_FIATS.map((f) => f.code));

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function getClientIp(req) {
  const raw = String(req.socket?.remoteAddress || '').trim();
  const normalized = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  return net.isIP(normalized) ? normalized : 'unknown';
}

function parseHttpOrigin(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isAllowedOrigin(req, extraAllowedOrigins = []) {
  const originHeader = req?.headers?.origin;
  if (originHeader === undefined) return true;
  const val = Array.isArray(originHeader) ? originHeader[0] : String(originHeader);
  const parsed = parseHttpOrigin(val);
  if (!parsed) return false;

  if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
    return true;
  }

  const hostHeader = req?.headers?.host;
  if (parsed.protocol === 'https:' && typeof hostHeader === 'string' && hostHeader.trim()) {
    try {
      const reqHostUrl = new URL(`https://${hostHeader.trim()}`);
      if (
        !reqHostUrl.username &&
        !reqHostUrl.password &&
        reqHostUrl.pathname === '/' &&
        !reqHostUrl.search &&
        !reqHostUrl.hash &&
        parsed.host.toLowerCase() === reqHostUrl.host.toLowerCase()
      ) {
        return true;
      }
    } catch {
      // Ignore malformed Host header and fall through to explicit allowlists.
    }
  }

  const spaceHostRaw = String(process.env.SPACE_HOST || '').trim();
  if (spaceHostRaw && parsed.protocol === 'https:') {
    try {
      const spaceUrl = new URL(spaceHostRaw.includes('://') ? spaceHostRaw : `https://${spaceHostRaw}`);
      if (
        !spaceUrl.username &&
        !spaceUrl.password &&
        spaceUrl.pathname === '/' &&
        parsed.host.toLowerCase() === spaceUrl.host.toLowerCase()
      ) {
        return true;
      }
    } catch {
      // Ignore invalid SPACE_HOST.
    }
  }

  const renderUrlRaw = String(process.env.RENDER_EXTERNAL_URL || '').trim();
  if (renderUrlRaw) {
    const renderParsed = parseHttpOrigin(renderUrlRaw);
    if (renderParsed && parsed.origin === renderParsed.origin) return true;
  }

  for (const rawAllowed of extraAllowedOrigins) {
    const allowedParsed = parseHttpOrigin(rawAllowed);
    if (allowedParsed && parsed.origin === allowedParsed.origin) {
      return true;
    }
  }

  return false;
}

function readJsonBody(req, maxBytes = 16_384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new MarketClientError('Request body too large (max 16 KB).', { status: 413, code: 'BODY_TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new MarketClientError('Request body must be valid JSON.', { status: 400, code: 'INVALID_JSON' }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function resolveRequestBaseUrl(req, fallbackPort) {
  const host = String(req?.headers?.host || '').trim();
  if (host) {
    const isLoopback = host.startsWith('127.0.0.1') || host.startsWith('localhost');
    const proto = isLoopback ? 'http' : 'https';
    return `${proto}://${host}`;
  }
  return `http://127.0.0.1:${fallbackPort}`;
}

function serveStaticAsset(reqPath, res) {
  const safePath = reqPath === '/' ? '/index.html' : reqPath;
  const candidate = path.resolve(PUBLIC_REAL, `.${safePath}`);
  if (!candidate.startsWith(PUBLIC_REAL + path.sep) && candidate !== path.join(PUBLIC_REAL, 'index.html')) {
    sendJson(res, 403, { error: 'Forbidden static path.' });
    return;
  }
  fs.readFile(candidate, (err, buf) => {
    if (err) {
      sendJson(res, 404, { error: 'Asset not found.' });
      return;
    }
    const ext = path.extname(candidate).toLowerCase();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(buf);
  });
}

export function createPayGeckoServer({
  client = new FiatAndTokenClient(),
  rateLimitRpm = Number(process.env.RATE_LIMIT_RPM || 60),
  allowedOrigins = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
} = {}) {
  const checkLimit = createRateLimiter({ maxRequests: Math.max(1, rateLimitRpm) });
  const startedAt = Date.now();

  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = reqUrl.pathname;

      // Read-only Solana Actions / Blink metadata routes (CORS open per Actions spec)
      if (pathname === '/actions.json' && req.method === 'GET') {
        sendJson(
          res,
          200,
          {
            rules: [
              { pathPattern: '/pay/**', apiPath: '/api/actions/pay/**' },
              { pathPattern: '/**', apiPath: '/api/actions/pay' },
            ],
          },
          { 'Access-Control-Allow-Origin': '*' },
        );
        return;
      }

      if (pathname === '/api/actions/pay') {
        const actionHeaders = {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type,Authorization,Accept-Encoding',
          'X-Action-Version': '2.1.3',
          'X-Blockchain-Ids': 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        };
        if (req.method === 'OPTIONS') {
          res.writeHead(204, { ...SECURITY_HEADERS, ...actionHeaders });
          res.end();
          return;
        }
        if (req.method === 'GET') {
          const portHint = req.socket?.localPort || 3104;
          const baseUrl = resolveRequestBaseUrl(req, portHint);
          const meta = buildSolanaActionMetadata({
            baseUrl,
            merchant: reqUrl.searchParams.get('merchant') || '',
            fiat: reqUrl.searchParams.get('fiat') || 'CAD',
            amount: Number(reqUrl.searchParams.get('amount') || 25),
            label: reqUrl.searchParams.get('label') || 'PayGecko Merchant',
          });
          sendJson(res, 200, meta, actionHeaders);
          return;
        }
        sendJson(res, 405, { error: 'Method not allowed on read-only Blink preview route.' }, actionHeaders);
        return;
      }

      if (pathname.startsWith('/api/')) {
        if (!isAllowedOrigin(req, allowedOrigins)) {
          sendJson(res, 403, { error: 'Cross-origin API access denied.' });
          return;
        }

        if (pathname === '/api/health' && req.method === 'GET') {
          sendJson(res, 200, {
            ok: true,
            service: 'paygecko-solana',
            tier: client.tier,
            proFeaturesEnabled: client.tier === 'pro',
            apiKeyConfigured: Boolean(client.apiKey),
            rateLimitRpm,
            uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          });
          return;
        }

        if (pathname === '/api/currencies' && req.method === 'GET') {
          const fx = await client.getFiatRates();
          sendJson(res, 200, {
            ...fx,
            attribution: {
              label: 'Powered by CoinGecko API',
              url: 'https://www.coingecko.com/en/api',
            },
          });
          return;
        }

        if (pathname === '/api/tokens' && req.method === 'GET') {
          const data = await client.getPopularSolanaTokens();
          sendJson(res, 200, {
            ...data,
            attribution: {
              label: 'Powered by CoinGecko API',
              url: 'https://www.coingecko.com/en/api',
            },
          });
          return;
        }

        if (pathname === '/api/quote' && req.method === 'POST') {
          const ip = getClientIp(req);
          const rl = checkLimit(ip);
          if (!rl.allowed) {
            sendJson(
              res,
              429,
              { error: `Rate limit exceeded. Retry in ${rl.retryAfterSec}s.` },
              { 'Retry-After': String(rl.retryAfterSec) },
            );
            return;
          }

          const body = await readJsonBody(req);
          const merchantAddress = String(body.merchantAddress || '').trim();
          const fiatCurrency = String(body.fiatCurrency || 'CAD').trim().toUpperCase();
          const fiatAmount = Number(body.fiatAmount);
          const payTokenMint = String(body.payTokenMint || SOL_MINT).trim();
          const label = String(body.label || 'PayGecko Merchant').trim().slice(0, 64);
          const memo = String(body.memo || '').trim().slice(0, 64);

          if (!isValidSolanaAddress(merchantAddress)) {
            sendJson(res, 400, {
              error: 'Invalid merchant Solana wallet address. Provide a Base58 address (32-44 characters).',
            });
            return;
          }
          if (!VALID_FIAT_CODES.has(fiatCurrency)) {
            sendJson(res, 400, {
              error: `Unsupported fiat currency "${fiatCurrency}". Choose one of: ${[...VALID_FIAT_CODES].join(', ')}.`,
            });
            return;
          }
          if (!Number.isFinite(fiatAmount) || fiatAmount <= 0 || fiatAmount > 1_000_000_000) {
            sendJson(res, 400, {
              error: 'Invoice fiat amount must be a positive number up to 1,000,000,000.',
            });
            return;
          }
          if (!isValidSolanaAddress(payTokenMint)) {
            sendJson(res, 400, {
              error: 'Invalid payment token mint address. Provide a Base58 Solana mint address.',
            });
            return;
          }

          const fx = await client.getFiatRates();
          const fiatRate = fx.rates[fiatCurrency];
          if (!fiatRate) {
            sendJson(res, 502, { error: `Live FX rate unavailable for ${fiatCurrency}.` });
            return;
          }

          const conversion = convertFiatToUsdc({
            fiatAmount,
            fiatCurrency,
            usdcPerFiatRate: fiatRate.usdcPerFiat,
          });
          const tokenInfo = await client.getTokenLiquidityAndSafety(payTokenMint);
          const jupiterQuote = await client.getJupiterTokenToUsdcQuote({
            inputMint: payTokenMint,
            invoiceUsdc: conversion.invoiceUsdc,
            tokenInfo,
          });
          const safety = evaluateCheckoutSafety({
            invoiceUsdc: conversion.invoiceUsdc,
            tokenInfo,
            jupiterQuote,
          });

          const tokenAmountFormatted = formatTokenAmount(jupiterQuote.tokenAmount, tokenInfo.decimals);
          const solanaPayUri = buildSolanaPayUri({
            merchantAddress,
            tokenMint: payTokenMint,
            tokenAmount: jupiterQuote.tokenAmount,
            decimals: tokenInfo.decimals,
            label,
            message: `Invoice ${fiatAmount} ${fiatCurrency} (~${conversion.invoiceUsdcDisplay} USDC)`,
            memo,
          });
          const qrSvg = renderQrSvg(solanaPayUri, { size: 228, margin: 3 });

          const baseUrl = resolveRequestBaseUrl(req, req.socket?.localPort || 3104);
          const blinkActionUrl = `${baseUrl}/api/actions/pay?merchant=${encodeURIComponent(merchantAddress)}&fiat=${encodeURIComponent(fiatCurrency)}&amount=${encodeURIComponent(String(fiatAmount))}&label=${encodeURIComponent(label)}`;
          const blinkMetadata = buildSolanaActionMetadata({
            baseUrl,
            merchant: merchantAddress,
            fiat: fiatCurrency,
            amount: fiatAmount,
            label,
          });

          sendJson(res, 200, {
            generatedAt: new Date().toISOString(),
            conversion: {
              ...conversion,
              fiatSymbol: fiatRate.symbol,
              fiatPerUsdc: fiatRate.fiatPerUsdc,
            },
            token: tokenInfo,
            jupiterQuote: {
              ...jupiterQuote,
              tokenAmountFormatted,
            },
            safety,
            solanaPayUri,
            qrSvg,
            blinkActionUrl,
            blinkMetadata,
            attribution: {
              label: 'Powered by CoinGecko API',
              url: 'https://www.coingecko.com/en/api',
              endpointsUsed: [fx.endpoint, ...tokenInfo.endpointsUsed, jupiterQuote.quoteEndpoint],
            },
          });
          return;
        }

        sendJson(res, 404, { error: `Unknown API route: ${pathname}` });
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed.' });
        return;
      }

      serveStaticAsset(pathname, res);
    } catch (err) {
      if (err instanceof MarketClientError) {
        sendJson(res, err.status || 502, { error: err.message, code: err.code });
        return;
      }
      if (err instanceof RangeError || err instanceof TypeError) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: 'Unexpected internal error generating checkout quote.' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 3104);
  const host = String(process.env.HOST || '127.0.0.1').trim();
  const server = createPayGeckoServer();
  server.listen(port, host, () => {
    console.log(`PayGecko checkout server listening on http://${host}:${port} (tier=${process.env.COINGECKO_API_TIER || 'demo'})`);
  });
}
