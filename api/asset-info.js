// Serverless function: obtiene sector, industria y país de una acción desde Yahoo Finance
// Endpoint: /api/asset-info?ticker=AAPL

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');

  const { ticker } = req.query;
  if (!ticker) return res.status(400).json({ error: 'Falta parámetro ticker' });

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': 'https://finance.yahoo.com/',
    'Origin': 'https://finance.yahoo.com',
  };

  try {
    const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=assetProfile,summaryProfile,price,defaultKeyStatistics,financialData,summaryDetail`;
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error(`Yahoo respondió ${r.status}`);
    const data = await r.json();
    const result = data.quoteSummary?.result?.[0];
    if (!result) throw new Error('Ticker no encontrado');

    const profile = result.assetProfile || result.summaryProfile || {};
    const price = result.price || {};
    const stats = result.defaultKeyStatistics || {};
    const financial = result.financialData || {};
    const detail = result.summaryDetail || {};

    return res.status(200).json({
      symbol: price.symbol || ticker,
      name: price.longName || price.shortName || ticker,
      sector: profile.sector || null,
      industry: profile.industry || null,
      country: profile.country || null,
      city: profile.city || null,
      website: profile.website || null,
      summary: profile.longBusinessSummary?.slice(0, 520) || null,
      employees: profile.fullTimeEmployees || null,
      currency: price.currency || null,
      exchange: price.exchangeName || null,
      marketCap: price.marketCap?.raw || null,
      quoteType: price.quoteType || null,
      trailingPE: detail.trailingPE?.raw ?? null,
      forwardPE: detail.forwardPE?.raw ?? null,
      pegRatio: stats.pegRatio?.raw ?? null,
      priceToSales: detail.priceToSalesTrailing12Months?.raw ?? null,
      priceToBook: detail.priceToBook?.raw ?? null,
      beta: stats.beta?.raw ?? null,
      targetMeanPrice: financial.targetMeanPrice?.raw ?? null,
      recommendationMean: financial.recommendationMean?.raw ?? null,
      recommendationKey: financial.recommendationKey || null,
      revenueGrowth: financial.revenueGrowth?.raw ?? null,
      earningsGrowth: financial.earningsGrowth?.raw ?? null,
      profitMargins: financial.profitMargins?.raw ?? null,
      operatingMargins: financial.operatingMargins?.raw ?? null,
      returnOnEquity: financial.returnOnEquity?.raw ?? null,
      debtToEquity: financial.debtToEquity?.raw ?? null,
    });
  } catch (err) {
    console.error('Asset info error:', err);
    return res.status(500).json({
      error: err.message || 'Error al obtener información',
      ticker,
    });
  }
}
