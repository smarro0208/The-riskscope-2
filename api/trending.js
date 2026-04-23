// Serverless: trending + gainers + losers del día (mercado US)
// Endpoint: /api/trending
// Pesca directamente de los screeners predefinidos de Yahoo Finance.

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  // Cache de 2 minutos — los trending cambian durante el día
  res.setHeader('Cache-Control', 's-maxage=120, stale-while-revalidate=240');

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': 'https://finance.yahoo.com/',
    'Origin': 'https://finance.yahoo.com',
  };

  async function fetchScreener(scrId, count = 18) {
    const url = `https://query1.finance.yahoo.com/v1/finance/screener/predefined/saved?scrIds=${scrId}&count=${count}`;
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    const quotes = data.finance?.result?.[0]?.quotes || [];
    return quotes.map(q => ({
      symbol: q.symbol,
      name: q.shortName || q.longName || q.symbol,
      sector: q.sector || q.sectorDisp || q.sectorName || 'Unknown',
      quoteType: q.quoteType || null,
      price: q.regularMarketPrice,
      change: q.regularMarketChange,
      changePercent: q.regularMarketChangePercent,
      volume: q.regularMarketVolume,
      marketCap: q.marketCap,
      currency: q.currency || 'USD',
    })).filter(q => q.price != null);
  }

  async function fetchTrending(count = 30) {
    const url = `https://query1.finance.yahoo.com/v1/finance/trending/US?count=${count}`;
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    const symbols = (data.finance?.result?.[0]?.quotes || []).map(q => q.symbol);
    return symbols;
  }

  try {
    const [gainers, losers, activeMost, trendingSymbols] = await Promise.all([
      fetchScreener('day_gainers', 24).catch(() => []),
      fetchScreener('day_losers', 24).catch(() => []),
      fetchScreener('most_actives', 20).catch(() => []),
      fetchTrending(30).catch(() => []),
    ]);

    const metaMap = new Map();
    [...gainers, ...losers, ...activeMost].forEach((item) => {
      metaMap.set(item.symbol, {
        t: item.symbol,
        n: item.name || item.symbol,
        s: item.sector || 'Unknown',
        e: item.quoteType === 'ETF' ? 'ETF' : 'STK',
        marketCap: item.marketCap ?? null,
      });
    });

    trendingSymbols.forEach((symbol) => {
      if (!metaMap.has(symbol)) {
        metaMap.set(symbol, {
          t: symbol,
          n: symbol,
          s: 'Unknown',
          e: 'STK',
          marketCap: null,
        });
      }
    });

    return res.status(200).json({
      timestamp: Date.now(),
      gainers,
      losers,
      mostActive: activeMost,
      trending: trendingSymbols,
      universe: [...metaMap.values()],
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Error en trending' });
  }
}
