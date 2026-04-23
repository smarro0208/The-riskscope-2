/**
 * Batch screener — price metrics + fundamentals for multiple tickers.
 * Endpoint: /api/screener?symbols=AAPL,MSFT,GOOGL,...
 *
 * Each ticker response includes:
 *  - Price history metrics (momentum, vol, RSI-14 via Wilder smoothing, etc.)
 *  - Lightweight fundamentals (PE, PEG, ROE, margins) fetched in parallel
 *
 * Chunked parallel (8 tickers/batch) with 3-attempt retry + exponential backoff.
 */

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 's-maxage=180, stale-while-revalidate=300');

  const { symbols } = req.query;
  if (!symbols) return res.status(400).json({ error: 'Falta parámetro symbols (CSV)' });

  const tickers = String(symbols).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean).slice(0, 250);
  if (!tickers.length) return res.status(400).json({ error: 'No se enviaron tickers válidos' });

  const BROWSER_HEADERS = {
    'User-Agent':      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept':          'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer':         'https://finance.yahoo.com/',
    'Origin':          'https://finance.yahoo.com',
  };

  // ── RSI-14 via Wilder's smoothing (correct implementation) ──────────────────
  function wilder_rsi(dailyReturns) {
    const period = 14;
    if (dailyReturns.length < period + 1) return 50;

    // Seed: simple average of first `period` gains/losses
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 0; i < period; i++) {
      const r = dailyReturns[i];
      if (r >= 0) avgGain += r;
      else        avgLoss += Math.abs(r);
    }
    avgGain /= period;
    avgLoss /= period;

    // Wilder's EMA over the remaining returns
    for (let i = period; i < dailyReturns.length; i++) {
      const r = dailyReturns[i];
      const gain = r >= 0 ? r : 0;
      const loss = r <  0 ? Math.abs(r) : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }

    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - (100 / (1 + rs));
  }

  // ── Fundamentals via quoteSummary ─────────────────────────────────────────
  async function fetchFundamentals(ticker) {
    try {
      const modules = 'summaryDetail,defaultKeyStatistics,financialData,price,assetProfile';
      const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=${modules}`;
      const r = await fetch(url, { headers: BROWSER_HEADERS });
      if (!r.ok) return null;
      const data = await r.json();
      const result = data.quoteSummary?.result?.[0];
      if (!result) return null;

      const detail    = result.summaryDetail     || {};
      const stats     = result.defaultKeyStatistics || {};
      const financial = result.financialData     || {};
      const price     = result.price             || {};
      const profile   = result.assetProfile      || {};

      const safe = (obj, key) => {
        const v = obj[key];
        if (v === null || v === undefined) return null;
        if (typeof v === 'object' && 'raw' in v) return v.raw ?? null;
        return typeof v === 'number' ? v : null;
      };

      const marketCap  = safe(price, 'marketCap');
      const freeCF     = safe(financial, 'freeCashflow');
      const fcfYield   = (freeCF && marketCap && marketCap > 0) ? freeCF / marketCap : null;

      return {
        trailingPE:      safe(detail,    'trailingPE'),
        forwardPE:       safe(detail,    'forwardPE'),
        pegRatio:        safe(stats,     'pegRatio'),
        priceToBook:     safe(detail,    'priceToBook'),
        priceToSales:    safe(detail,    'priceToSalesTrailing12Months'),
        roe:             safe(financial, 'returnOnEquity'),
        debtToEquity:    safe(financial, 'debtToEquity'),
        operatingMargins:safe(financial, 'operatingMargins'),
        profitMargins:   safe(financial, 'profitMargins'),
        revenueGrowth:   safe(financial, 'revenueGrowth'),
        earningsGrowth:  safe(financial, 'earningsGrowth'),
        targetMeanPrice: safe(financial, 'targetMeanPrice'),
        recommendationMean: safe(financial, 'recommendationMean'),
        marketCap,
        fcfYield,
        trailingEps:     safe(stats,     'trailingEps'),
        bookValue:       safe(stats,     'bookValue'),
      };
    } catch {
      return null;
    }
  }

  // ── Price metrics via chart v8 ─────────────────────────────────────────────
  async function fetchChartMetrics(ticker) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=1y&includePrePost=false`;
    const r = await fetch(url, { headers: BROWSER_HEADERS });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    const result = data.chart?.result?.[0];
    if (!result) {
      const msg = data.chart?.error?.description || 'Sin datos';
      throw new Error(msg);
    }

    const meta       = result.meta;
    const timestamps = result.timestamp || [];
    const closes = (result.indicators?.quote?.[0]?.close || [])
      .map((c, i) => ({ t: timestamps[i], c }))
      .filter((x) => x.c !== null && x.c !== undefined);

    if (closes.length < 30) throw new Error('Historial muy corto');

    const last = closes[closes.length - 1].c;
    const n    = closes.length;

    const pct = (fromIdx) => {
      if (fromIdx < 0 || fromIdx >= n) return null;
      const base = closes[fromIdx].c;
      return base > 0 ? ((last - base) / base) * 100 : null;
    };

    const dailyReturns = [];
    for (let i = 1; i < closes.length; i++) {
      dailyReturns.push((closes[i].c - closes[i - 1].c) / closes[i - 1].c);
    }

    const mean     = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
    const variance = dailyReturns.reduce((a, b) => a + (b - mean) ** 2, 0) / dailyReturns.length;
    const volatility = Math.sqrt(variance * 252) * 100;

    const high52 = meta.fiftyTwoWeekHigh ?? Math.max(...closes.map((x) => x.c));
    const low52  = meta.fiftyTwoWeekLow  ?? Math.min(...closes.map((x) => x.c));
    const rangePosition  = high52 !== low52 ? ((last - low52) / (high52 - low52)) * 100 : 50;
    const drawdownFromHigh = high52 > 0 ? ((last - high52) / high52) * 100 : 0;

    let peak = closes[0].c;
    let maxDrawdown1Y = 0;
    for (const point of closes) {
      peak = Math.max(peak, point.c);
      const dd = peak > 0 ? ((point.c - peak) / peak) * 100 : 0;
      if (dd < maxDrawdown1Y) maxDrawdown1Y = dd;
    }

    const ma200Window = closes.slice(-Math.min(200, n)).map((x) => x.c);
    const ma200      = ma200Window.reduce((a, b) => a + b, 0) / ma200Window.length;
    const aboveMA200 = ma200 > 0 ? ((last - ma200) / ma200) * 100 : 0;

    const spark = closes.slice(-60).map((x) => Number(x.c.toFixed(2)));

    // Volume metrics
    const volumes    = result.indicators?.quote?.[0]?.volume || [];
    const recentVol  = volumes.slice(-5).filter((v) => v).reduce((a, b) => a + b, 0) / 5;
    const avgVol     = volumes.filter((v) => v).reduce((a, b) => a + b, 0) / (volumes.filter((v) => v).length || 1);
    const volumeRatio = avgVol > 0 ? recentVol / avgVol : 1;

    // Correct RSI-14 via Wilder smoothing
    const rsi14 = wilder_rsi(dailyReturns);

    return {
      symbol:         meta.symbol || ticker,
      name:           meta.longName || meta.shortName || meta.symbol,
      price:          last,
      currency:       meta.currency || 'USD',
      chg1D:          n >= 2   ? pct(n - 2)   : null,
      chg1W:          n >= 6   ? pct(n - 6)   : null,
      chg1M:          n >= 22  ? pct(n - 22)  : null,
      chg3M:          n >= 64  ? pct(n - 64)  : null,
      chg6M:          n >= 126 ? pct(n - 126) : null,
      chg1Y:          pct(0),
      volatility:     Number(volatility.toFixed(2)),
      high52:         Number(high52.toFixed(2)),
      low52:          Number(low52.toFixed(2)),
      rangePosition:  Number(rangePosition.toFixed(1)),
      drawdownFromHigh: Number(drawdownFromHigh.toFixed(2)),
      maxDrawdown1Y:  Number(maxDrawdown1Y.toFixed(2)),
      ma200:          Number(ma200.toFixed(2)),
      aboveMA200:     Number(aboveMA200.toFixed(2)),
      volumeRatio:    Number(volumeRatio.toFixed(2)),
      rsi14:          Number(rsi14.toFixed(2)),
      spark,
      ok:             true,
    };
  }

  // ── Single ticker: chart + fundamentals in parallel ────────────────────────
  async function fetchOne(ticker) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const [chart, fundamentals] = await Promise.all([
          fetchChartMetrics(ticker),
          fetchFundamentals(ticker),
        ]);
        return { ...chart, fundamentals: fundamentals || null };
      } catch (err) {
        lastErr = err;
        if (attempt < 2) await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
      }
    }
    return { symbol: ticker, ok: false, error: lastErr?.message || 'failed', fundamentals: null };
  }

  // ── Chunked parallel execution ─────────────────────────────────────────────
  async function fetchChunked(tickers, chunkSize = 8) {
    const results = [];
    for (let i = 0; i < tickers.length; i += chunkSize) {
      const chunk = tickers.slice(i, i + chunkSize);
      const chunkResults = await Promise.all(chunk.map(fetchOne));
      results.push(...chunkResults);
    }
    return results;
  }

  try {
    const results = await fetchChunked(tickers);
    return res.status(200).json({
      count:    results.length,
      okCount:  results.filter((r) => r.ok).length,
      timestamp: Date.now(),
      data:     results,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Error en screener' });
  }
}
