/**
 * Vercel serverless proxy → Python ML Engine.
 *
 * GET  /api/ml-predict?ticker=AAPL&horizon=60d
 * POST /api/ml-predict        body: { ticker, horizon }
 * POST /api/ml-predict/batch  body: { tickers: [...], horizon }
 *
 * Requires env vars:
 *   ML_ENGINE_URL  — base URL of the Python FastAPI service
 *   ML_API_KEY     — shared secret (same as on the Python side)
 *
 * Falls back gracefully: if the ML service is unreachable, returns a
 * "factor_only" flag in the response so the frontend knows to fall
 * back to its own scoring.
 */

const ML_ENGINE_URL = process.env.ML_ENGINE_URL || '';
const ML_API_KEY    = process.env.ML_API_KEY    || '';
const TIMEOUT_MS    = 12000;

const VALID_HORIZONS = new Set(['20d', '60d', '120d']);

function buildHeaders() {
  const h = {
    'Content-Type': 'application/json',
    'Accept':       'application/json',
  };
  if (ML_API_KEY) h['X-ML-Api-Key'] = ML_API_KEY;
  return h;
}

async function fetchWithTimeout(url, options, ms = TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function validateTicker(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const t = raw.trim().toUpperCase();
  return t.length > 0 && t.length <= 20 ? t : null;
}

function validateHorizon(raw) {
  const h = String(raw || '60d').trim();
  return VALID_HORIZONS.has(h) ? h : '60d';
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120');

  if (req.method === 'OPTIONS') return res.status(200).end();

  if (!ML_ENGINE_URL) {
    return res.status(503).json({
      error:       'ML engine not configured',
      factor_only: true,
    });
  }

  // ── Route: batch ────────────────────────────────────────────────────────────
  if (req.url?.includes('/batch') || req.body?.tickers) {
    const rawTickers = Array.isArray(req.body?.tickers) ? req.body.tickers : [];
    const tickers    = rawTickers.map(validateTicker).filter(Boolean).slice(0, 50);
    const horizon    = validateHorizon(req.body?.horizon);

    if (!tickers.length) {
      return res.status(400).json({ error: 'tickers array is required' });
    }

    try {
      const r = await fetchWithTimeout(
        `${ML_ENGINE_URL}/predict/batch`,
        {
          method: 'POST',
          headers: buildHeaders(),
          body: JSON.stringify({ tickers, horizon }),
        },
      );

      if (!r.ok) throw new Error(`ML service responded ${r.status}`);
      const data = await r.json();
      return res.status(200).json(data);
    } catch (err) {
      return res.status(200).json({
        error:       err.message,
        factor_only: true,
        results:     tickers.map((t) => ({ ticker: t, error: err.message, factor_only: true })),
      });
    }
  }

  // ── Route: single ticker ───────────────────────────────────────────────────
  const rawTicker = req.query?.ticker || req.body?.ticker;
  const ticker    = validateTicker(rawTicker);
  const horizon   = validateHorizon(req.query?.horizon || req.body?.horizon);

  if (!ticker) {
    return res.status(400).json({ error: 'ticker is required' });
  }

  try {
    const r = await fetchWithTimeout(
      `${ML_ENGINE_URL}/predict`,
      {
        method:  'POST',
        headers: buildHeaders(),
        body:    JSON.stringify({ ticker, horizon }),
      },
    );

    if (!r.ok) throw new Error(`ML service responded ${r.status}`);
    const data = await r.json();
    return res.status(200).json(data);
  } catch (err) {
    // Return factor_only flag so the frontend degrades gracefully
    return res.status(200).json({
      ticker,
      horizon,
      error:       err.message,
      factor_only: true,
    });
  }
}
