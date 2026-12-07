/**
 * Pure deterministic checkout math, safety evaluation, Solana Pay URI encoding,
 * and Solana Actions (Blink) metadata builder for PayGecko.
 */

import { SOL_MINT } from './fiatAndTokenClient.mjs';

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(address) {
  return typeof address === 'string' && BASE58_RE.test(address.trim());
}

export function formatTokenAmount(amount, decimals = 6) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return '0';
  const decNum = Number(decimals);
  const parsedDecimals = Number.isInteger(decNum) && decNum >= 0 ? decNum : 6;
  const maxDp = Math.min(parsedDecimals, 9);
  const fixed = num.toFixed(maxDp);
  return fixed.replace(/\.?0+$/, '');
}

export function convertFiatToUsdc({ fiatAmount, fiatCurrency, usdcPerFiatRate }) {
  const amt = Number(fiatAmount);
  const rate = Number(usdcPerFiatRate);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new RangeError('Invoice fiat amount must be a positive number.');
  }
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new RangeError(`Missing valid CoinGecko FX rate for ${fiatCurrency || 'currency'}.`);
  }
  const invoiceUsdc = Number((amt * rate).toFixed(6));
  const invoiceUsdcDisplay = Number(invoiceUsdc.toFixed(2));
  return {
    fiatAmount: amt,
    fiatCurrency: String(fiatCurrency || 'USD').toUpperCase(),
    usdcPerFiatRate: rate,
    invoiceUsdc,
    invoiceUsdcDisplay,
  };
}

export function evaluateCheckoutSafety({ invoiceUsdc, tokenInfo, jupiterQuote }) {
  const liquidityUsd = Number(tokenInfo?.topPoolLiquidityUsd || 0);
  const priceImpactPct =
    jupiterQuote?.priceImpactPct === null || jupiterQuote?.priceImpactPct === undefined
      ? null
      : Number(jupiterQuote.priceImpactPct);

  const blockers = [];
  const cautions = [];
  const positives = [];

  if (tokenInfo?.isHoneypot === true) {
    blockers.push('Token is flagged as a sell-trap / honeypot on CoinGecko.');
  } else if (
    tokenInfo?.isHoneypot === null &&
    !tokenInfo?.isVerifiedPreset &&
    !tokenInfo?.isNativeSol &&
    !tokenInfo?.isStablecoin
  ) {
    cautions.push('CoinGecko honeypot verdict is unavailable for this unverified mint; inspect token carefully.');
  }
  if (!Number.isFinite(liquidityUsd) || liquidityUsd <= 0) {
    blockers.push('No active Solana pool liquidity found on CoinGecko.');
  } else if (liquidityUsd < 10_000) {
    blockers.push(
      `Pool liquidity is dangerously thin ($${Math.round(liquidityUsd).toLocaleString()} < $10,000 minimum).`,
    );
  } else if (liquidityUsd < 100_000) {
    cautions.push(
      `Moderate pool liquidity ($${Math.round(liquidityUsd).toLocaleString()}); keep invoice size small.`,
    );
  } else {
    positives.push(`Deep market liquidity ($${Math.round(liquidityUsd).toLocaleString()}).`);
  }

  if (jupiterQuote?.quoteError && !jupiterQuote?.isDirectUsdc) {
    blockers.push('No safe Jupiter token-to-USDC swap route available.');
  } else if (jupiterQuote?.quoteUnderfunded && !jupiterQuote?.isDirectUsdc) {
    blockers.push('Quoted swap output in USDC falls materially below the invoice target.');
  } else if (priceImpactPct !== null && Number.isFinite(priceImpactPct)) {
    if (priceImpactPct >= 5) {
      blockers.push(`Swap slippage / price impact is too high (${priceImpactPct.toFixed(2)}% >= 5%).`);
    } else if (priceImpactPct >= 1) {
      cautions.push(`Noticeable swap price impact (${priceImpactPct.toFixed(2)}% >= 1%).`);
    } else {
      positives.push(`Low swap price impact (${priceImpactPct.toFixed(3)}% < 1%).`);
    }
  }

  if (!tokenInfo?.isStablecoin) {
    if (tokenInfo?.mintAuthorityActive === true) {
      cautions.push('Issuer still holds mint authority (can create new supply).');
    } else if (tokenInfo?.mintAuthorityActive === false) {
      positives.push('Mint authority disabled.');
    }

    if (tokenInfo?.freezeAuthorityActive === true) {
      cautions.push('Issuer still holds freeze authority on this token.');
    } else if (tokenInfo?.freezeAuthorityActive === false) {
      positives.push('Freeze authority disabled.');
    }
  } else {
    positives.push('Regulated stablecoin payment path.');
  }

  if (Number(invoiceUsdc) > 0 && liquidityUsd > 0 && Number(invoiceUsdc) / liquidityUsd >= 0.05) {
    cautions.push('Invoice is large relative to top pool depth (>5% of pool reserves).');
  }

  let status = 'SAFE';
  let headline = 'Safe to Pay';
  let badgeTone = 'green';

  if (blockers.length > 0) {
    status = 'BLOCKED';
    headline = 'Do Not Pay';
    badgeTone = 'red';
  } else if (cautions.length > 0) {
    status = 'CAUTION';
    headline = 'Check Before Paying';
    badgeTone = 'amber';
  }

  const reasons = [...blockers, ...cautions, ...positives];
  const tokenAmount = jupiterQuote?.tokenAmount ?? null;

  return {
    status,
    headline,
    badgeTone,
    reasons,
    blockers,
    cautions,
    positives,
    tokenAmount,
  };
}

export function buildSolanaPayUri({
  merchantAddress,
  tokenMint,
  tokenAmount,
  decimals = 6,
  label = 'PayGecko Checkout',
  message = '',
  memo = '',
}) {
  const recipient = String(merchantAddress || '').trim();
  if (!isValidSolanaAddress(recipient)) {
    throw new TypeError('Invalid Solana merchant recipient address.');
  }
  const amtNum = Number(tokenAmount);
  if (!Number.isFinite(amtNum) || amtNum <= 0) {
    throw new RangeError('Solana Pay tokenAmount must be a positive number.');
  }

  const parts = [`amount=${encodeURIComponent(formatTokenAmount(amtNum, decimals))}`];
  const cleanMint = String(tokenMint || '').trim();
  if (cleanMint && cleanMint !== SOL_MINT) {
    if (!isValidSolanaAddress(cleanMint)) {
      throw new TypeError('Invalid SPL token mint address.');
    }
    parts.push(`spl-token=${encodeURIComponent(cleanMint)}`);
  }
  if (label) parts.push(`label=${encodeURIComponent(String(label).slice(0, 64))}`);
  if (message) parts.push(`message=${encodeURIComponent(String(message).slice(0, 120))}`);
  if (memo) parts.push(`memo=${encodeURIComponent(String(memo).slice(0, 64))}`);

  return `solana:${recipient}?${parts.join('&')}`;
}

export function buildSolanaActionMetadata({
  baseUrl,
  merchant,
  fiat = 'CAD',
  amount = 25,
  label = 'PayGecko Merchant',
  iconPath = '/icon.svg',
}) {
  const cleanBase = String(baseUrl || 'http://127.0.0.1:3104').replace(/\/+$/, '');
  const cleanFiat = String(fiat || 'CAD').toUpperCase();
  const amt = Number(amount) > 0 ? Number(amount) : 25;
  const safeLabel = String(label || 'PayGecko Merchant').slice(0, 64);
  const validMerchant = isValidSolanaAddress(merchant)
    ? String(merchant).trim()
    : '11111111111111111111111111111111';

  return {
    type: 'action',
    icon: `${cleanBase}${iconPath}`,
    title: `${safeLabel} — Pay ${amt} ${cleanFiat} (Preview)`,
    description: `Blink metadata preview only (read-only): invoice valued in ${cleanFiat} via live CoinGecko FX and Jupiter Lite routing. Powered by CoinGecko API.`,
    label: `Preview ${amt} ${cleanFiat} Quote`,
    previewOnly: true,
    checkoutUrl: `${cleanBase}/`,
    merchant: validMerchant,
    fiat: cleanFiat,
    amount: amt,
  };
}
