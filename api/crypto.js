// Serverless function: obtiene datos de criptomonedas desde CoinGecko (API pública, gratis)
// Endpoint: /api/crypto?id=bitcoin&type=history
//          /api/crypto?id=bitcoin&type=quote
//          /api/crypto?q=ethereum&type=search

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');

  const { id, type = 'history', q, days = '365' } = req.query;

  try {
    // --- BÚSQUEDA ---
    if (type === 'search') {
      if (!q) return res.status(400).json({ error: 'Falta parámetro q' });
      const r = await fetch(`https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(q)}`);
      if (!r.ok) throw new Error(`CoinGecko respondió ${r.status}`);
      const data = await r.json();
      const results = (data.coins || []).slice(0, 10).map(c => ({
        id: c.id,
        symbol: c.symbol.toUpperCase(),
        name: c.name,
        rank: c.market_cap_rank,
      }));
      return res.status(200).json({ results });
    }

    if (!id) return res.status(400).json({ error: 'Falta parámetro id' });

    // --- COTIZACIÓN ACTUAL ---
    if (type === 'quote') {
      const r = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=usd&include_24hr_change=true&include_market_cap=true`);
      if (!r.ok) throw new Error(`CoinGecko respondió ${r.status}`);
      const data = await r.json();
      const coin = data[id];
      if (!coin) throw new Error('Moneda no encontrada');
      return res.status(200).json({
        id,
        price: coin.usd,
        change24h: coin.usd_24h_change,
        marketCap: coin.usd_market_cap,
        currency: 'USD',
      });
    }

    // --- HISTÓRICO ---
    const r = await fetch(`https://api.coingecko.com/api/v3/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${days}&interval=daily`);
    if (!r.ok) throw new Error(`CoinGecko respondió ${r.status}`);
    const data = await r.json();

    // CoinGecko devuelve [[timestamp, price], ...]
    // Nosotros queremos rendimientos mensuales
    const daily = data.prices || [];
    // Muestrear mensualmente (cada ~30 días)
    const monthly = [];
    for (let i = 0; i < daily.length; i += 30) {
      monthly.push({ t: daily[i][0], p: daily[i][1] });
    }
    // Asegurar que incluimos el último precio
    if (daily.length > 0 && monthly[monthly.length - 1]?.t !== daily[daily.length - 1][0]) {
      monthly.push({ t: daily[daily.length - 1][0], p: daily[daily.length - 1][1] });
    }

    const returns = [];
    for (let i = 1; i < monthly.length; i++) {
      const ret = ((monthly[i].p - monthly[i - 1].p) / monthly[i - 1].p) * 100;
      returns.push(parseFloat(ret.toFixed(2)));
    }

    return res.status(200).json({
      id,
      symbol: id.toUpperCase(),
      name: id,
      currency: 'USD',
      currentPrice: daily.length ? daily[daily.length - 1][1] : null,
      prices: monthly,
      returns,
      interval: '1mo',
      range: `${days}d`,
    });

  } catch (err) {
    console.error('Crypto API error:', err);
    return res.status(500).json({
      error: err.message || 'Error al obtener datos',
      hint: 'Usa el ID de CoinGecko, no el símbolo. Ejemplos: bitcoin, ethereum, solana, cardano.'
    });
  }
}
