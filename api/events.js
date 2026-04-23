const FED_CALENDAR_URL = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
const MONTHS = {
  january: 0,
  february: 1,
  march: 2,
  april: 3,
  may: 4,
  june: 5,
  july: 6,
  august: 7,
  september: 8,
  october: 9,
  november: 10,
  december: 11,
};

const MONTH_ALIASES = Object.keys(MONTHS);

function fmtDate(ts, includeTime = true) {
  if (!ts) return '';
  if (!includeTime) {
    return new Date(ts).toLocaleDateString('es-MX', {
      month: 'short',
      day: 'numeric',
    });
  }
  return new Date(ts).toLocaleString('es-MX', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function daysUntil(ts) {
  if (!ts) return null;
  return Math.round((ts - Date.now()) / 86400000);
}

function daysLabel(ts) {
  const days = daysUntil(ts);
  if (days === null) return 'Sin fecha';
  if (days <= 0) return 'Hoy';
  if (days === 1) return 'Mañana';
  return `En ${days} dias`;
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function dedupeEvents(events) {
  const seen = new Set();
  return (events || []).filter((event) => {
    const key = [
      event.meetingCode || '',
      event.scope || '',
      event.type || '',
      event.symbol || '',
      event.date || '',
      event.title || '',
    ].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function extractFedSection(text, year) {
  const markerRegex = /(\d{4}) FOMC Meetings/g;
  const matches = [...String(text || '').matchAll(markerRegex)];
  const currentIndex = matches.findIndex((match) => Number(match[1]) === year);
  if (currentIndex === -1) return '';
  const startIndex = matches[currentIndex].index ?? -1;
  const endIndex = matches[currentIndex + 1]?.index ?? text.length;
  if (startIndex < 0) return '';
  return text.slice(startIndex, endIndex);
}

function parseMeetingMonthLabel(line) {
  const normalized = String(line || '').toLowerCase().trim();
  const directMatch = MONTH_ALIASES.find((month) => normalized === month);
  if (directMatch) {
    return { startMonth: directMatch, endMonth: directMatch, display: directMatch };
  }

  const crossMatch = normalized.match(/^([a-z]+)\s*\/\s*([a-z]+)$/);
  if (crossMatch && MONTHS[crossMatch[1]] !== undefined && MONTHS[crossMatch[2]] !== undefined) {
    return {
      startMonth: crossMatch[1],
      endMonth: crossMatch[2],
      display: `${crossMatch[1]}/${crossMatch[2]}`,
    };
  }

  return null;
}

function parseFedMeetings(text, year) {
  const section = extractFedSection(text, year)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  if (!section.length) return [];

  const events = [];
  for (let i = 0; i < section.length - 1; i += 1) {
    const monthInfo = parseMeetingMonthLabel(section[i]);
    const rangeLine = section[i + 1];
    if (!monthInfo || !/^\d{1,2}\s*-\s*\d{1,2}\*?$/.test(rangeLine)) continue;

    const isSepMeeting = rangeLine.includes('*');
    const [, startDayRaw, endDayRaw] = rangeLine.replace('*', '').match(/^(\d{1,2})\s*-\s*(\d{1,2})$/) || [];
    const startDay = Number(startDayRaw);
    const endDay = Number(endDayRaw);
    if (!startDay || !endDay) continue;

    const startMonthIndex = MONTHS[monthInfo.startMonth];
    const explicitEndMonthIndex = MONTHS[monthInfo.endMonth];
    const endMonthIndex = explicitEndMonthIndex !== startMonthIndex || endDay < startDay
      ? explicitEndMonthIndex
      : startMonthIndex;
    const date = Date.UTC(year, endMonthIndex, endDay, 18, 0, 0);
    const startDate = Date.UTC(year, startMonthIndex, startDay, 18, 0, 0);
    events.push({
      scope: 'macro',
      type: 'macro',
      label: isSepMeeting ? 'FOMC + SEP' : 'FOMC',
      title: `Decision de la Fed de ${section[i]}`,
      impact: 'Alta',
      bias: 'neutral',
      sectors: ['Financial Services', 'Technology', 'Real Estate'],
      date,
      startDate,
      endDate: date,
      meetingCode: `fomc-${year}-${startMonthIndex + 1}-${startDay}-${endMonthIndex + 1}-${endDay}`,
      dateLabel: fmtDate(date, false),
      daysText: daysLabel(date),
      summary: 'La decision de tasas y el tono de Powell suelen mover multiples, rotacion sectorial y apetito por riesgo.',
      source: 'Federal Reserve',
      sourceUrl: FED_CALENDAR_URL,
    });
  }

  return dedupeEvents(events).filter((event) => daysUntil(event.date) >= -2);
}

async function fetchFedMacroEvents(headers) {
  const response = await fetch(FED_CALENDAR_URL, { headers });
  if (!response.ok) throw new Error(`Fed respondió ${response.status}`);
  const html = await response.text();
  const text = stripHtml(html);
  return parseFedMeetings(text, new Date().getUTCFullYear());
}

async function fetchTickerEvents(ticker, headers) {
  const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=calendarEvents,price,summaryDetail,assetProfile`;
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`Yahoo respondió ${response.status}`);
  const data = await response.json();
  const result = data.quoteSummary?.result?.[0];
  if (!result) throw new Error('Ticker no encontrado');

  const price = result.price || {};
  const calendar = result.calendarEvents || {};
  const detail = result.summaryDetail || {};
  const profile = result.assetProfile || {};
  const earningsDates = (calendar.earnings?.earningsDate || [])
    .map((item) => item?.raw)
    .filter(Boolean)
    .sort((a, b) => a - b);

  const events = [];
  const firstEarningsDate = earningsDates[0] ? earningsDates[0] * 1000 : null;
  if (firstEarningsDate) {
    events.push({
      scope: 'ticker',
      type: 'earnings',
      label: 'Earnings',
      title: `${price.longName || price.shortName || ticker} reporta resultados`,
      symbol: price.symbol || ticker,
      companyName: price.longName || price.shortName || ticker,
      sectors: profile.sector ? [profile.sector] : [],
      date: firstEarningsDate,
      dateLabel: fmtDate(firstEarningsDate),
      daysText: daysLabel(firstEarningsDate),
      impact: 'Alta',
      bias: 'neutral',
      summary: 'Resultados y guidance pueden resetear por completo la tesis de corto plazo.',
      source: 'Yahoo Finance',
      sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}`,
      earningsAverage: calendar.earnings?.earningsAverage?.raw ?? null,
      revenueAverage: calendar.earnings?.revenueAverage?.raw ?? null,
    });
  }

  if (detail.exDividendDate?.raw) {
    const exDividendDate = detail.exDividendDate.raw * 1000;
    events.push({
      scope: 'ticker',
      type: 'dividend',
      label: 'Ex-Dividend',
      title: `${price.longName || price.shortName || ticker} entra ex-dividendo`,
      symbol: price.symbol || ticker,
      companyName: price.longName || price.shortName || ticker,
      sectors: profile.sector ? [profile.sector] : [],
      date: exDividendDate,
      dateLabel: fmtDate(exDividendDate),
      daysText: daysLabel(exDividendDate),
      impact: 'Media',
      bias: 'neutral',
      summary: 'Puede mover el precio de corto plazo y afectar entradas por flujo de dividendos.',
      source: 'Yahoo Finance',
      sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}`,
    });
  }

  return dedupeEvents(events).filter((event) => daysUntil(event.date) >= -2);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');

  const { ticker, scope = ticker ? 'ticker' : 'market', symbols = '' } = req.query;
  const symbolList = String(symbols).split(',').map((item) => item.trim().toUpperCase()).filter(Boolean).slice(0, 18);

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: 'https://finance.yahoo.com/',
    Origin: 'https://finance.yahoo.com',
  };

  try {
    const macroEvents = await fetchFedMacroEvents(headers).catch((err) => {
      console.warn('[events] Fed calendar fetch failed:', err?.message || err);
      return [];
    });
    let tickerEvents = [];

    if (scope === 'ticker' && ticker) {
      tickerEvents = await fetchTickerEvents(ticker, headers).catch((err) => {
        console.warn(`[events] ticker fetch failed for ${ticker}:`, err?.message || err);
        return [];
      });
    } else if (symbolList.length) {
      const batches = await Promise.all(
        symbolList.map((symbol) => fetchTickerEvents(symbol, headers).catch((err) => {
          console.warn(`[events] ticker fetch failed for ${symbol}:`, err?.message || err);
          return [];
        }))
      );
      tickerEvents = batches.flat();
    }

    const events = dedupeEvents([...macroEvents, ...tickerEvents])
      .sort((a, b) => {
        const da = daysUntil(a.date);
        const db = daysUntil(b.date);
        if (Math.abs(da) !== Math.abs(db)) return Math.abs(da) - Math.abs(db);
        return (a.date || 0) - (b.date || 0);
      })
      .slice(0, scope === 'ticker' ? 8 : 14);

    return res.status(200).json({
      scope,
      ticker: ticker || null,
      trackedSymbols: symbolList,
      updatedAt: Date.now(),
      events,
      sources: {
        macro: FED_CALENDAR_URL,
        marketData: 'https://finance.yahoo.com',
      },
    });
  } catch (err) {
    return res.status(500).json({
      error: err.message || 'No pude cargar eventos',
      updatedAt: Date.now(),
      events: [],
    });
  }
}
