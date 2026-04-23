const MARKET_QUERIES = [
  'stock market',
  'Federal Reserve rates',
  'inflation market',
  'earnings stocks',
  'AI semiconductors',
  'oil market geopolitics',
  'banking liquidity',
  'jobs market payrolls',
  'tariffs trade market',
  'treasury yields stocks',
  'commodity prices market',
];

const THEME_RULES = [
  {
    id: 'rates',
    label: 'Tasas',
    keywords: ['federal reserve', 'fed', 'rates', 'yield', 'treasury', 'bond', 'inflation', 'cpi', 'ppi', 'powell', 'tasas', 'reserva federal', 'inflacion', 'inflación', 'rendimiento', 'bonos', 'tesoro'],
    positiveSectors: ['Financial Services', 'Consumer Defensive'],
    negativeSectors: ['Technology', 'Utilities', 'Real Estate'],
    positiveTickers: ['JPM', 'BAC', 'WFC', 'GS', 'KO', 'PG', 'WMT'],
    negativeTickers: ['AAPL', 'NVDA', 'MSFT', 'QQQ', 'NEE', 'DUK', 'AMT'],
    why: 'Mueve múltiplos, costo de capital y apetito por growth.',
    horizon: '1-10 dias',
    windowLabel: 'Corto plazo',
    basis: 'Basado en la sensibilidad historica de growth, utilities y bancos a cambios rapidos en Treasury yields.',
    positiveReason: 'El sector financiero y defensivo suele absorber mejor un entorno de tasas altas o inciertas.',
    negativeReason: 'Las valuaciones de duration larga suelen comprimirse cuando suben los rendimientos.',
  },
  {
    id: 'ai',
    label: 'IA / Semis',
    keywords: ['ai', 'artificial intelligence', 'semiconductor', 'chip', 'gpu', 'data center', 'cloud', 'ia', 'inteligencia artificial', 'semiconductores', 'nube', 'centro de datos'],
    positiveSectors: ['Technology', 'Utilities', 'Communication Services'],
    negativeSectors: ['Financial Services'],
    positiveTickers: ['NVDA', 'AMD', 'AVGO', 'MSFT', 'AMZN', 'META', 'TSM'],
    negativeTickers: ['IBM'],
    why: 'Redistribuye capital hacia infraestructura, software y electricidad.',
    horizon: '2-8 semanas',
    windowLabel: 'Medio plazo',
    basis: 'Basado en la persistencia historica del capex en chips, cloud y demanda electrica cuando se acelera el ciclo de IA.',
    positiveReason: 'Los proveedores de chips, cloud y data centers suelen capturar el flujo inicial de capital.',
    negativeReason: 'Los jugadores rezagados suelen quedar presionados cuando el mercado concentra retornos en lideres.',
  },
  {
    id: 'energy',
    label: 'Energía / Petróleo',
    keywords: ['oil', 'crude', 'opec', 'barrel', 'gas', 'lng', 'energy', 'refinery', 'petroleo', 'petróleo', 'crudo', 'barril', 'energia', 'energía', 'refineria', 'refinería'],
    positiveSectors: ['Energy'],
    negativeSectors: ['Consumer Cyclical', 'Utilities'],
    positiveTickers: ['XOM', 'CVX', 'COP', 'OXY'],
    negativeTickers: ['DAL', 'UAL', 'AAL', 'TSLA'],
    why: 'Impacta márgenes, inflación y percepción de riesgo global.',
    horizon: '1-15 dias',
    windowLabel: 'Corto plazo',
    basis: 'Basado en la reaccion historica de petroleras, aerolineas y consumo al movimiento del crudo y costos de energia.',
    positiveReason: 'Productores de energia suelen beneficiarse rapido de un repunte del crudo y gas.',
    negativeReason: 'Transportes y consumo discrecional suelen resentir el aumento de costos energéticos.',
  },
  {
    id: 'banks',
    label: 'Banca / Liquidez',
    keywords: ['bank', 'lender', 'credit', 'deposit', 'loan', 'liquidity', 'default', 'banco', 'banca', 'credito', 'crédito', 'prestamo', 'préstamo', 'deposito', 'depósito', 'liquidez', 'impago'],
    positiveSectors: ['Consumer Defensive'],
    negativeSectors: ['Financial Services', 'Real Estate'],
    positiveTickers: ['KO', 'PG', 'WMT'],
    negativeTickers: ['JPM', 'BAC', 'WFC', 'SPG', 'O'],
    why: 'Cambia la percepción de riesgo y la disponibilidad de financiamiento.',
    horizon: '3-15 dias',
    windowLabel: 'Corto plazo',
    basis: 'Basado en la respuesta historica de banca y real estate a estres de fondeo, spreads y percepcion de credito.',
    positiveReason: 'Los sectores defensivos tienden a captar flujo cuando crece el estres financiero.',
    negativeReason: 'Bancos y real estate suelen sufrir primero cuando aumenta el riesgo de liquidez.',
  },
  {
    id: 'geopolitics',
    label: 'Geopolítica',
    keywords: ['war', 'conflict', 'ukraine', 'russia', 'middle east', 'taiwan', 'china', 'sanction', 'missile', 'guerra', 'conflicto', 'ucrania', 'rusia', 'medio oriente', 'taiwán', 'sancion', 'sanción', 'misil'],
    positiveSectors: ['Energy', 'Industrials', 'Basic Materials'],
    negativeSectors: ['Technology', 'Consumer Cyclical'],
    positiveTickers: ['LMT', 'RTX', 'XOM', 'CVX', 'NEM'],
    negativeTickers: ['AAPL', 'TSLA', 'AMZN', 'NKE'],
    why: 'Eleva primas de riesgo, defensa, energía y refugios.',
    horizon: '1-4 semanas',
    windowLabel: 'Corto a medio plazo',
    basis: 'Basado en patrones historicos de flight-to-safety, defensa, energia y castigo a cadenas globales sensibles.',
    positiveReason: 'Defensa, energia y refugios suelen capturar el impacto inicial del riesgo geopolitico.',
    negativeReason: 'Empresas con supply chains globales y consumo sensible suelen resentir la incertidumbre.',
  },
  {
    id: 'earnings',
    label: 'Resultados',
    keywords: ['earnings', 'guidance', 'revenue', 'profit', 'forecast', 'beat', 'miss', 'resultados', 'utilidades', 'ingresos', 'ganancias', 'pronostico', 'pronóstico', 'superar', 'decepcion', 'decepción'],
    positiveSectors: [],
    negativeSectors: [],
    positiveTickers: [],
    negativeTickers: [],
    why: 'Puede resetear por completo la tesis de inversión de corto plazo.',
    horizon: '1-5 dias',
    windowLabel: 'Muy corto plazo',
    basis: 'Basado en la reaccion inmediata y estadisticamente mas fuerte de precio tras resultados y guidance.',
    positiveReason: 'Un beat con guidance fuerte suele extender momentum de corto plazo.',
    negativeReason: 'Un miss o guidance flojo puede romper la tesis en una sola sesion.',
  },
];

const POSITIVE_WORDS = [
  'beat', 'surge', 'strong', 'growth', 'gain', 'record', 'upgrade', 'wins', 'expands', 'rally',
  'supera', 'superar', 'fuerte', 'crecimiento', 'avanza', 'avance', 'récord', 'record', 'mejora', 'gana', 'expansion', 'expansión', 'repunte', 'impulso',
];
const NEGATIVE_WORDS = [
  'miss', 'fall', 'slump', 'cut', 'downgrade', 'warning', 'decline', 'weak', 'lawsuit', 'default', 'plunge',
  'decepciona', 'decepción', 'decepcion', 'cae', 'caida', 'caída', 'desplome', 'recorte', 'rebaja', 'alerta', 'debil', 'débil', 'demanda', 'impago', 'hundimiento',
];

function unique(items) {
  return [...new Set(items.filter(Boolean))];
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTicker(value) {
  return String(value || '').trim().toUpperCase();
}

function minutesAgo(ts) {
  if (!ts) return null;
  return Math.max(0, Math.round((Date.now() - ts) / 60000));
}

function sentimentScore(text) {
  const normalized = text.toLowerCase();
  let score = 0;
  POSITIVE_WORDS.forEach((word) => { if (normalized.includes(word)) score += 1; });
  NEGATIVE_WORDS.forEach((word) => { if (normalized.includes(word)) score -= 1; });
  return score;
}

function matchThemes(text) {
  const normalized = text.toLowerCase();
  return THEME_RULES.filter((rule) => rule.keywords.some((keyword) => normalized.includes(keyword)));
}

function mentionsTicker(text, ticker) {
  if (!ticker) return false;
  const regex = new RegExp(`\\b${escapeRegExp(ticker)}\\b`, 'i');
  return regex.test(text);
}

function mentionsCompanyAlias(text, aliases) {
  const normalized = String(text || '').toLowerCase();
  return aliases.some((alias) => {
    const clean = String(alias || '').trim().toLowerCase();
    if (clean.length < 4) return false;
    return normalized.includes(clean);
  });
}

function isTickerSpecific(newsItem, ticker, aliases = []) {
  const normalizedTicker = normalizeTicker(ticker);
  const articleText = `${newsItem.title || ''} ${newsItem.summary || ''}`.trim();
  const relatedTickers = (newsItem.relatedTickers || []).map(normalizeTicker);
  return (
    relatedTickers.includes(normalizedTicker) ||
    mentionsTicker(articleText, normalizedTicker) ||
    mentionsCompanyAlias(articleText, aliases)
  );
}

function buildImpactEntries(themes, direction, relatedTickers, sentimentMagnitude) {
  const entries = [];
  themes.forEach((theme) => {
    const tickers = direction === 'positive' ? theme.positiveTickers : theme.negativeTickers;
    const reason = direction === 'positive' ? theme.positiveReason : theme.negativeReason;
    tickers.forEach((ticker) => {
      entries.push({
        ticker,
        horizon: theme.horizon,
        windowLabel: theme.windowLabel,
        why: reason || theme.why,
        confidence: clamp(58 + (sentimentMagnitude * 6), 52, 88),
      });
    });
  });

  relatedTickers.forEach((ticker) => {
    entries.push({
      ticker,
      horizon: themes[0]?.horizon || '1-5 dias',
      windowLabel: themes[0]?.windowLabel || 'Muy corto plazo',
      why: 'Impacto directo por mencion explicita de la accion en una noticia de alta relevancia.',
      confidence: clamp(72 + (sentimentMagnitude * 5), 68, 94),
    });
  });

  const deduped = [];
  const seen = new Set();
  entries.forEach((entry) => {
    const key = entry.ticker;
    if (seen.has(key)) return;
    seen.add(key);
    deduped.push(entry);
  });
  return deduped.slice(0, 6);
}

function deriveImpact(newsItem, trackedSymbols) {
  const text = `${newsItem.title || ''} ${newsItem.summary || ''}`.trim();
  const normalizedText = text.toLowerCase();
  const themes = matchThemes(text);
  const sentiment = sentimentScore(text);
  const related = unique([...(newsItem.relatedTickers || []), ...trackedSymbols.filter((symbol) => normalizedText.includes(symbol.toLowerCase()))]);

  const positiveTickers = [];
  const negativeTickers = [];
  const positiveSectors = [];
  const negativeSectors = [];

  themes.forEach((theme) => {
    positiveTickers.push(...theme.positiveTickers);
    negativeTickers.push(...theme.negativeTickers);
    positiveSectors.push(...theme.positiveSectors);
    negativeSectors.push(...theme.negativeSectors);
  });

  if (sentiment > 0 && related.length) positiveTickers.push(...related);
  if (sentiment < 0 && related.length) negativeTickers.push(...related);

  const sentimentMagnitude = Math.max(1, Math.abs(sentiment));

  const relevanceScore = Math.min(
    100,
    28 +
    (themes.length * 14) +
    (related.length * 9) +
    Math.max(0, 18 - Math.min(minutesAgo(newsItem.publishTime) ?? 18, 18)) +
    (Math.abs(sentiment) * 8)
  );

  const urgency = (minutesAgo(newsItem.publishTime) ?? 999) <= 30 ? 'Alta' : (minutesAgo(newsItem.publishTime) ?? 999) <= 180 ? 'Media' : 'Baja';
  const direction = sentiment > 0 ? 'Positiva' : sentiment < 0 ? 'Negativa' : 'Mixta';
  const whyItMatters = themes.length
    ? unique(themes.map((theme) => theme.why)).slice(0, 2).join(' ')
    : 'Puede cambiar el flujo del mercado o de acciones relacionadas en el corto plazo.';
  const primaryTheme = themes[0] || null;
  const primaryHorizon = primaryTheme?.horizon || '1-7 dias';
  const windowLabel = primaryTheme?.windowLabel || 'Corto plazo';
  const statisticalBasis = primaryTheme?.basis || 'Basado en patrones historicos de reaccion sectorial a noticias macro y corporativas.';
  const confidenceScore = clamp(
    46 +
    (themes.length * 11) +
    (related.length * 9) +
    (sentimentMagnitude * 6) +
    Math.max(0, 10 - Math.floor((minutesAgo(newsItem.publishTime) ?? 240) / 30)),
    40,
    96
  );
  const positiveImpacts = buildImpactEntries(themes, 'positive', sentiment > 0 ? related : [], sentimentMagnitude);
  const negativeImpacts = buildImpactEntries(themes, 'negative', sentiment < 0 ? related : [], sentimentMagnitude);

  return {
    themes: unique(themes.map((theme) => theme.label)),
    relevanceScore,
    confidenceScore,
    urgency,
    direction,
    primaryHorizon,
    windowLabel,
    statisticalBasis,
    positiveTickers: unique(positiveTickers).slice(0, 6),
    negativeTickers: unique(negativeTickers).slice(0, 6),
    positiveImpacts,
    negativeImpacts,
    positiveSectors: unique(positiveSectors).slice(0, 4),
    negativeSectors: unique(negativeSectors).slice(0, 4),
    whyItMatters,
  };
}

async function fetchYahooSearch(query, headers, options = {}) {
  const {
    newsCount = 8,
    quotesCount = 0,
  } = options;
  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&newsCount=${newsCount}&quotesCount=${quotesCount}&enableNavLinks=false&enableEnhancedTrivialQuery=true`;
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`Yahoo respondió ${response.status}`);
  return response.json();
}

function mapNewsItem(item) {
  return {
    title: item.title,
    publisher: item.publisher || 'Yahoo Finance',
    link: item.link,
    publishTime: item.providerPublishTime ? item.providerPublishTime * 1000 : null,
    thumbnail: item.thumbnail?.resolutions?.[0]?.url || null,
    summary: item.summary || '',
    relatedTickers: item.relatedTickers || [],
  };
}

function extractCompanyAliases(quotes, ticker) {
  const normalizedTicker = normalizeTicker(ticker);
  const exactQuote = (quotes || []).find((quote) => normalizeTicker(quote.symbol) === normalizedTicker) || (quotes || [])[0];
  if (!exactQuote) return [];
  return unique([
    exactQuote.shortname,
    exactQuote.longname,
    exactQuote.symbol,
  ]).filter((value) => String(value || '').trim().length >= 2);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120');

  const { ticker, scope = ticker ? 'ticker' : 'market', symbols = '' } = req.query;
  const trackedSymbols = String(symbols).split(',').map((item) => item.trim().toUpperCase()).filter(Boolean).slice(0, 80);

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: 'https://finance.yahoo.com/',
    Origin: 'https://finance.yahoo.com',
  };

  try {
    let rawNews = [];
    let tickerAliases = [];

    if (scope === 'market') {
      const batches = await Promise.all(
        MARKET_QUERIES.map((query) => fetchYahooSearch(query, headers, { newsCount: 7 }).catch(() => ({ news: [] })))
      );
      rawNews = batches.flatMap((batch) => batch.news || []);
    } else {
      const search = await fetchYahooSearch(ticker, headers, { newsCount: 12, quotesCount: 6 });
      rawNews = search.news || [];
      tickerAliases = extractCompanyAliases(search.quotes || [], ticker);
    }

    const seen = new Set();
    const news = rawNews
      .filter((item) => item.title && item.link)
      .map(mapNewsItem)
      .filter((item) => {
        const key = item.link || item.title;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .filter((item) => {
        if (scope === 'market') return true;
        return isTickerSpecific(item, ticker, tickerAliases);
      })
      .map((item) => {
        const impact = deriveImpact(item, trackedSymbols);
        const directTickerMatch = scope === 'ticker'
          ? isTickerSpecific(item, ticker, tickerAliases)
          : false;
        return {
          ...item,
          minutesAgo: minutesAgo(item.publishTime),
          directTickerMatch,
          ...impact,
        };
      })
      .sort((a, b) => {
        if ((b.directTickerMatch ? 1 : 0) !== (a.directTickerMatch ? 1 : 0)) {
          return (b.directTickerMatch ? 1 : 0) - (a.directTickerMatch ? 1 : 0);
        }
        if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
        return (b.publishTime || 0) - (a.publishTime || 0);
      })
      .slice(0, scope === 'market' ? 10 : 8);

    return res.status(200).json({
      scope,
      ticker: ticker || null,
      count: news.length,
      updatedAt: Date.now(),
      news,
    });
  } catch (err) {
    return res.status(500).json({
      error: err.message || 'Error al obtener noticias',
      news: [],
      updatedAt: Date.now(),
    });
  }
}
