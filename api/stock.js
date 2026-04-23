// Serverless function: obtiene datos de acciones/ETFs desde Yahoo Finance
// Endpoint: /api/stock?ticker=AAPL&type=history
//          /api/stock?ticker=AAPL&type=quote
//          /api/stock?q=apple&type=search

export default async function handler(req, res) {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');

  const { ticker, type = 'history', q, range = '2y', interval = '1mo' } = req.query;

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': 'https://finance.yahoo.com/',
    'Origin': 'https://finance.yahoo.com',
  };

  try {
    // --- BÚSQUEDA DE TICKERS ---
    if (type === 'search') {
      if (!q) return res.status(400).json({ error: 'Falta parámetro q' });
      const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=15&newsCount=0`;
      const r = await fetch(url, { headers });
      if (!r.ok) throw new Error(`Yahoo respondió ${r.status}`);
      const data = await r.json();
      const results = (data.quotes || [])
        .filter(x => x.symbol && (x.shortname || x.longname))
        .map(x => ({
          symbol: x.symbol,
          name: x.shortname || x.longname,
          exchange: x.exchDisp || x.exchange,
          type: x.quoteType,
        }));
      return res.status(200).json({ results });
    }

    if (!ticker) return res.status(400).json({ error: 'Falta parámetro ticker' });

    // --- COTIZACIÓN ACTUAL ---
    if (type === 'quote') {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=5d`;
      const r = await fetch(url, { headers });
      if (!r.ok) throw new Error(`Yahoo respondió ${r.status}`);
      const data = await r.json();
      const result = data.chart?.result?.[0];
      if (!result) throw new Error('Ticker no encontrado');
      const meta = result.meta;
      return res.status(200).json({
        symbol: meta.symbol,
        name: meta.longName || meta.shortName || meta.symbol,
        price: meta.regularMarketPrice,
        previousClose: meta.chartPreviousClose,
        change: meta.regularMarketPrice - meta.chartPreviousClose,
        changePercent: ((meta.regularMarketPrice - meta.chartPreviousClose) / meta.chartPreviousClose) * 100,
        currency: meta.currency,
        exchange: meta.exchangeName,
      });
    }

    // --- HISTÓRICO (para cálculo de volatilidad) ---
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${interval}&range=${range}`;
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error(`Yahoo respondió ${r.status}`);
    const data = await r.json();
    const result = data.chart?.result?.[0];
    if (!result) throw new Error('Ticker no encontrado o sin datos históricos');

    const timestamps = result.timestamp || [];
    const closes = result.indicators?.quote?.[0]?.close || [];

    // Limpiar valores null y calcular rendimientos porcentuales
    const prices = [];
    for (let i = 0; i < closes.length; i++) {
      if (closes[i] !== null && closes[i] !== undefined) {
        prices.push({ t: timestamps[i] * 1000, p: closes[i] });
      }
    }

    const returns = [];
    for (let i = 1; i < prices.length; i++) {
      const ret = ((prices[i].p - prices[i - 1].p) / prices[i - 1].p) * 100;
      returns.push(parseFloat(ret.toFixed(2)));
    }

    const meta = result.meta;
    return res.status(200).json({
      symbol: meta.symbol,
      name: meta.longName || meta.shortName || meta.symbol,
      currency: meta.currency,
      currentPrice: meta.regularMarketPrice,
      previousClose: meta.chartPreviousClose,
      prices,
      returns,
      interval,
      range,
    });

  } catch (err) {
    console.error('Stock API error:', err);
    return res.status(500).json({
      error: err.message || 'Error al obtener datos',
      hint: 'Verifica el ticker. Ejemplos: AAPL (Apple), SPY (S&P 500 ETF), WALMEX.MX (Walmart México), ECOPETROL.CL (Ecopetrol Colombia).'
    });
  }
}
