const el = (id) => document.getElementById(id);

let lastBlinkMetadata = null;
let quoteRequestSeq = 0;

function showError(msg) {
  const banner = el('error-banner');
  if (!msg) {
    banner.textContent = '';
    banner.classList.add('hidden');
    return;
  }
  banner.textContent = msg;
  banner.classList.remove('hidden');
}

function formatUsd(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '$0';
  return `$${Math.round(n).toLocaleString()}`;
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function clearQuoteDisplay() {
  el('safety-badge').className = 'safety-box tone-neutral';
  el('safety-headline').textContent = 'Ready for Live Quote';
  el('safety-reasons').textContent = '';

  el('pay-amount-hero').textContent = '—';
  el('usdc-settlement-line').textContent = 'Merchant receives: —';
  el('fx-rate-line').textContent = 'Live CoinGecko FX: —';

  const qrContainer = el('qr-container');
  qrContainer.textContent = '';
  const qrSpan = document.createElement('span');
  qrSpan.className = 'muted';
  qrSpan.textContent = 'QR code renders on live quote';
  qrContainer.appendChild(qrSpan);

  el('solana-pay-uri').value = '';
  el('copy-uri-btn').disabled = true;

  lastBlinkMetadata = null;
  const blinkBox = el('blink-preview-box');
  blinkBox.textContent = '';
  blinkBox.classList.add('hidden');
  el('toggle-blink-btn').textContent = 'Show Blink JSON Preview';

  el('liquidity-metric').textContent = '—';
  el('impact-metric').textContent = '—';
  el('route-metric').textContent = '—';
  el('endpoints-list').textContent = '—';
}

function renderQuote(data) {
  showError('');

  const toneClass =
    data.safety.badgeTone === 'green'
      ? 'tone-green'
      : data.safety.badgeTone === 'amber'
        ? 'tone-amber'
        : 'tone-red';
  const box = el('safety-badge');
  box.className = `safety-box ${toneClass}`;
  el('safety-headline').textContent = `${data.safety.status}: ${data.safety.headline}`;

  const list = el('safety-reasons');
  list.textContent = '';
  for (const r of data.safety.reasons) {
    const li = document.createElement('li');
    li.textContent = r;
    list.appendChild(li);
  }

  el('pay-amount-hero').textContent = `${data.jupiterQuote.tokenAmountFormatted} ${data.token.symbol}`;
  el('usdc-settlement-line').textContent =
    `Merchant receives ${data.jupiterQuote.tokenAmountFormatted} ${data.token.symbol} (worth ~${data.conversion.invoiceUsdcDisplay.toFixed(2)} USDC at live Jupiter quote; from ${data.conversion.fiatSymbol}${data.conversion.fiatAmount} ${data.conversion.fiatCurrency})`;
  const unitPrice = Number(data.token.priceUsd || 0);
  const priceDisplay = unitPrice > 0 && unitPrice < 0.01 ? unitPrice.toPrecision(4) : unitPrice.toFixed(4);
  el('fx-rate-line').textContent =
    `Live CoinGecko FX: 1 USDC = ${data.conversion.fiatPerUsdc.toLocaleString()} ${data.conversion.fiatCurrency} · 1 ${data.token.symbol} = $${priceDisplay} USD`;

  // Render QR SVG safely via <img> data URI (zero inline script execution risk)
  const qrContainer = el('qr-container');
  qrContainer.textContent = '';
  if (data.qrSvg && data.solanaPayUri) {
    const img = document.createElement('img');
    img.alt = 'Solana Pay QR Code';
    img.width = 216;
    img.height = 216;
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.qrSvg)}`;
    qrContainer.appendChild(img);
    el('solana-pay-uri').value = data.solanaPayUri;
    el('copy-uri-btn').disabled = false;
  } else {
    const span = document.createElement('span');
    span.className = 'muted';
    span.textContent = 'QR withheld — payment blocked by safety check';
    qrContainer.appendChild(span);
    el('solana-pay-uri').value = '';
    el('copy-uri-btn').disabled = true;
  }
  el('liquidity-metric').textContent = formatUsd(data.token.topPoolLiquidityUsd);
  el('impact-metric').textContent =
    data.jupiterQuote.priceImpactPct === null
      ? 'No quote'
      : `${data.jupiterQuote.priceImpactPct.toFixed(3)}%`;
  el('route-metric').textContent = (data.jupiterQuote.routeLabels || []).join(' -> ') || '—';
  el('endpoints-list').textContent = (data.attribution?.endpointsUsed || []).join(' | ');

  lastBlinkMetadata = {
    actionUrl: data.blinkActionUrl,
    metadata: data.blinkMetadata,
  };
  if (!el('blink-preview-box').classList.contains('hidden')) {
    el('blink-preview-box').textContent = JSON.stringify(lastBlinkMetadata, null, 2);
  }
}

async function submitQuote(evt) {
  if (evt) evt.preventDefault();
  const reqSeq = ++quoteRequestSeq;
  const btn = el('generate-quote-btn');
  btn.disabled = true;
  btn.textContent = 'Checking CoinGecko FX & Jupiter Route…';
  clearQuoteDisplay();
  try {
    const customMint = el('custom-mint-input').value.trim();
    const payTokenMint = customMint || el('pay-token-select').value;
    const payload = {
      label: el('merchant-label').value.trim(),
      fiatAmount: Number(el('fiat-amount').value),
      fiatCurrency: el('fiat-currency').value,
      merchantAddress: el('merchant-address').value.trim(),
      payTokenMint,
      memo: el('memo-input').value.trim(),
    };
    const quote = await fetchJson('/api/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (reqSeq !== quoteRequestSeq) return;
    renderQuote(quote);
  } catch (err) {
    if (reqSeq !== quoteRequestSeq) return;
    clearQuoteDisplay();
    showError(err.message || 'Unable to generate quote.');
  } finally {
    if (reqSeq === quoteRequestSeq) {
      btn.disabled = false;
      btn.textContent = 'Calculate Live Quote & Safety Check';
    }
  }
}

async function init() {
  try {
    const [health, tokensRes] = await Promise.all([fetchJson('/api/health'), fetchJson('/api/tokens')]);
    el('tier-pill').textContent = `CoinGecko ${health.tier.toUpperCase()} (${health.apiKeyConfigured ? 'key loaded' : 'public'})`;

    const sel = el('pay-token-select');
    sel.textContent = '';
    for (const tok of tokensRes.tokens || []) {
      const opt = document.createElement('option');
      opt.value = tok.mint;
      opt.textContent = `${tok.symbol} — ${tok.name}${tok.isTrending && !tok.isVerifiedPreset ? ' (Trending)' : ''}`;
      sel.appendChild(opt);
    }
  } catch (err) {
    showError(err.message || 'Failed to load CoinGecko token list.');
  }

  el('checkout-form').addEventListener('submit', submitQuote);

  el('sample-coffee-btn').addEventListener('click', () => {
    el('merchant-label').value = 'Maple Roasters Calgary';
    el('fiat-amount').value = '8.50';
    el('fiat-currency').value = 'CAD';
    el('custom-mint-input').value = '';
    el('pay-token-select').value = 'So11111111111111111111111111111111111111112';
    el('memo-input').value = 'Latte + Croissant';
    submitQuote();
  });

  el('sample-freelance-btn').addEventListener('click', () => {
    el('merchant-label').value = 'Studio North Design';
    el('fiat-amount').value = '120.00';
    el('fiat-currency').value = 'EUR';
    el('custom-mint-input').value = '';
    const jupMint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
    const sel = el('pay-token-select');
    if ([...sel.options].some((o) => o.value === jupMint)) {
      sel.value = jupMint;
    }
    el('memo-input').value = 'Invoice #2026-12';
    submitQuote();
  });

  el('copy-uri-btn').addEventListener('click', async () => {
    const uri = el('solana-pay-uri').value;
    if (!uri) return;
    try {
      await navigator.clipboard.writeText(uri);
      el('copy-uri-btn').textContent = 'Copied!';
      setTimeout(() => {
        el('copy-uri-btn').textContent = 'Copy Solana Pay Link';
      }, 1400);
    } catch {
      el('solana-pay-uri').select();
    }
  });

  el('toggle-blink-btn').addEventListener('click', () => {
    const box = el('blink-preview-box');
    const hidden = box.classList.toggle('hidden');
    el('toggle-blink-btn').textContent = hidden ? 'Show Blink JSON Preview' : 'Hide Blink JSON Preview';
    if (!hidden && lastBlinkMetadata) {
      box.textContent = JSON.stringify(lastBlinkMetadata, null, 2);
    }
  });

  submitQuote();
}

init();
