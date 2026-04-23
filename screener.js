let screenerData = [];
let previousSnapshot = null;
let lastUpdateTime = null;
let screenerInterval = null;
let updateCounterInterval = null;
let liveSearchTimer = null;
let marketNewsInterval = null;
let marketEventsInterval = null;
let screenerFilters = {
  sector: 'all',
  sortBy: 'analysis',
  sortDir: 'desc',
  minScore: 0,
  search: '',
};

const AUTO_REFRESH_MS = 5 * 60 * 1000;
const U = () => window.riskUtils;
const E = () => window.riskEngine;

function firstFinite(...values) {
  for (const value of values) {
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function firstText(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function formatMinutesAgo(value) {
  return Number.isFinite(value) ? `hace ${value} min` : 'hace instantes';
}

function formatLiveMetric(value, digits = 1, fallback = 'Sin reporte live') {
  return Number.isFinite(value) ? value.toFixed(digits) : fallback;
}

function formatDualMetric(a, b, digits = 1) {
  const left = Number.isFinite(a) ? a.toFixed(digits) : 'Sin reporte';
  const right = Number.isFinite(b) ? b.toFixed(digits) : 'Sin reporte';
  return `${left} / ${right}`;
}

function formatCompactMetric(value, fallback = 'Sin reporte live') {
  const formatted = E()?.fmtMoneyCompact(value);
  return formatted && formatted !== '—' ? formatted : fallback;
}

function liveText(value, fallback = 'Sin dato live') {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'number' && Number.isNaN(value)) return fallback;
  const text = String(value).trim();
  return text ? text : fallback;
}

function renderStatMiniGrid(cards) {
  return cards.map((card) => `
    <div class="stat-mini">
      <div class="stat-label">${card.label}</div>
      <div class="stat-value"${card.color ? ` style="color:${card.color}"` : ''}>${card.value}</div>
    </div>
  `).join('');
}

function renderCompanyMeta(entries) {
  const visible = entries.filter((entry) => entry && entry.value);
  if (!visible.length) return '';
  return `
    <div class="company-meta">
      ${visible.map((entry) => `<span><strong>${entry.label}:</strong> ${entry.value}</span>`).join('')}
    </div>
  `;
}

function mergeLiveInfo(info, item = {}) {
  const fundamentals = item.fundamentals || {};
  return {
    ...fundamentals,
    ...(info || {}),
    symbol: firstText(info?.symbol, item.symbol, item.t),
    name: firstText(info?.name, item.n, item.name, item.symbol),
    sector: firstText(info?.sector, item.s),
    industry: firstText(info?.industry),
    country: firstText(info?.country),
    summary: firstText(info?.summary),
    marketCap: firstFinite(info?.marketCap, fundamentals.marketCap, item.marketCap),
    trailingPE: firstFinite(info?.trailingPE, fundamentals.trailingPE),
    forwardPE: firstFinite(info?.forwardPE, fundamentals.forwardPE),
    pegRatio: firstFinite(info?.pegRatio, fundamentals.pegRatio),
    targetMeanPrice: firstFinite(info?.targetMeanPrice, fundamentals.targetMeanPrice),
    priceToSales: firstFinite(info?.priceToSales, fundamentals.priceToSales),
    priceToBook: firstFinite(info?.priceToBook, fundamentals.priceToBook),
    revenueGrowth: firstFinite(info?.revenueGrowth, fundamentals.revenueGrowth),
    earningsGrowth: firstFinite(info?.earningsGrowth, fundamentals.earningsGrowth),
    profitMargins: firstFinite(info?.profitMargins, fundamentals.profitMargins),
    operatingMargins: firstFinite(info?.operatingMargins, fundamentals.operatingMargins),
    returnOnEquity: firstFinite(info?.returnOnEquity, fundamentals.returnOnEquity, fundamentals.roe),
    debtToEquity: firstFinite(info?.debtToEquity, fundamentals.debtToEquity),
    employees: firstFinite(info?.employees),
  };
}

function getTrackedUniverse() {
  return E() ? E().mergeUniverse(E().getBaseUniverse(), E().getCustomUniverse()) : [];
}

async function getMarketContext() {
  return E() ? E().loadMarketContext() : null;
}

function findMeta(symbol) {
  return getTrackedUniverse().find((item) => item.t === symbol) || {};
}

function formatElapsed(ms) {
  if (ms < 0) ms = 0;
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function updateStatusLine(okCount, failCount) {
  const statusEl = document.getElementById('screener-status');
  if (!statusEl || !lastUpdateTime) return;

  const elapsedMs = Date.now() - lastUpdateTime;
  const elapsed = formatElapsed(elapsedMs);
  const next = formatElapsed(Math.max(0, AUTO_REFRESH_MS - elapsedMs));
  statusEl.innerHTML = `
    <span class="pulse"></span>
    <strong>${okCount}</strong> acciones evaluadas en vivo
    ${failCount ? ` · ${failCount} sin datos` : ''}
    · actualizado hace <strong>${elapsed}</strong>
    · proximo refresh en ${next}
  `;
}

function trackSectorRanks(data) {
  const bySector = {};
  data.filter((item) => item.ok && item.s !== 'ETF').forEach((item) => {
    (bySector[item.s] = bySector[item.s] || []).push(item);
  });
  Object.values(bySector).forEach((items) => {
    items.sort((a, b) => (b.analysis?.total ?? 0) - (a.analysis?.total ?? 0));
    items.forEach((item, index) => {
      item.sectorRank = index + 1;
      item.sectorSize = items.length;
    });
  });
}

function buildSnapshot(data) {
  return Object.fromEntries(data.filter((item) => item.ok).map((item) => [item.symbol, {
    total: item.analysis?.total ?? 0,
    favorable: item.analysis?.clearVerdict,
    volatility: item.volatility ?? 0,
  }]));
}

function detectChanges(prev) {
  if (!prev || typeof window.showToast !== 'function') return;
  const alerts = [];
  screenerData.filter((item) => item.ok && item.analysis).forEach((item) => {
    const before = prev[item.symbol];
    if (!before) return;
    const now = item.analysis.total;
    if (before.total < 72 && now >= 72) {
      alerts.push({
        priority: 100,
        type: 'opportunity',
        ticker: item.symbol,
        title: 'Esta accion acaba de volverse favorable',
        body: `${item.symbol} subio a ${now}/100 y ya entra en zona de compra.`,
      });
    } else if (before.total >= 72 && now < 60) {
      alerts.push({
        priority: 95,
        type: 'risk',
        ticker: item.symbol,
        title: 'Tu accion perdio condiciones favorables',
        body: `${item.symbol} salio de la zona fuerte y ahora marca ${now}/100.`,
      });
    } else if ((item.volatility ?? 0) - (before.volatility ?? 0) >= 6) {
      alerts.push({
        priority: 80,
        type: 'risk',
        ticker: item.symbol,
        title: 'Riesgo subiendo',
        body: `${item.symbol} acelero su volatilidad y pide mas cautela.`,
      });
    }
  });

  alerts.sort((a, b) => b.priority - a.priority);
  alerts.slice(0, 3).forEach((alert) => window.showToast(alert));
}

function renderHeroPicks() {
  const el = document.getElementById('hero-top-picks');
  if (!el) return;
  const picks = [...screenerData]
    .filter((item) => item.ok && item.analysis)
    .sort((a, b) => (b.analysis.total ?? 0) - (a.analysis.total ?? 0))
    .slice(0, 4);

  if (!picks.length) {
    el.innerHTML = '';
    return;
  }

  el.innerHTML = `
    <div class="hero-label">TOP OPORTUNIDADES DEL DIA</div>
    <div class="hero-grid">
      ${picks.map((item, index) => `
        <div class="hero-card" onclick="mostrarDetalleStock('${item.symbol}')">
          <div class="hero-rank">#${index + 1}</div>
          <div class="hero-emoji">${item.symbol.slice(0, 3)}</div>
          <div class="hero-ticker">${item.symbol}</div>
          <div class="hero-name">${item.n || item.name}</div>
          <div class="hero-score" style="color:${item.analysis.total >= 72 ? 'var(--success)' : 'var(--warning)'}">
            <strong>${item.analysis.total}</strong><span style="font-size:0.6em;">/100</span>
          </div>
          <div class="hero-badge">${item.analysis.favorability} · ${item.analysis.probability}% positivo</div>
          <div class="hero-stats">
            <span style="color:${U().pctColor(item.chg1M)}">1M: ${U().fmtPct(item.chg1M)}</span>
            <span>${item.analysis.valuation.label}</span>
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

function renderRow(item) {
  const scoreColor = item.analysis.total >= 72 ? 'var(--success)' : item.analysis.total >= 52 ? 'var(--warning)' : 'var(--danger)';
  return `
    <tr class="screener-row" onclick="mostrarDetalleStock('${item.symbol}')">
      <td><span class="stock-emoji">${item.symbol.slice(0, 2)}</span> <strong>${item.symbol}</strong></td>
      <td class="muted-cell">
        <div>${item.n || item.name}</div>
        <div class="table-subline">${item.analysis.finalAction} · ${item.analysis.probability}% positivo</div>
      </td>
      <td class="sector-tag">${item.s || 'Unknown'}</td>
      <td>${U().fmtPrice(item.price, item.currency)}</td>
      <td style="color:${U().pctColor(item.chg1M)}">${U().fmtPct(item.chg1M)}</td>
      <td style="color:${U().pctColor(item.chg6M)}">${U().fmtPct(item.chg6M)}</td>
      <td>
        <div class="inline-pill ${item.analysis.valuation.label === 'Barata' ? 'pill-positive' : item.analysis.valuation.label === 'Cara' ? 'pill-negative' : 'pill-neutral'}">${item.analysis.valuation.label}</div>
      </td>
      <td>
        <div class="inline-pill ${item.analysis.risk.level === 'Bajo' ? 'pill-positive' : item.analysis.risk.level === 'Alto' ? 'pill-negative' : 'pill-neutral'}">${item.analysis.risk.level}</div>
        <div class="table-subline">Caida probable ${U().fmtPct(item.analysis.risk.probableDrop)}</div>
      </td>
      <td>
        <div class="score-pill" style="background:${scoreColor}22;color:${scoreColor};border:1px solid ${scoreColor};">
          <strong>${item.analysis.total}</strong>/100
        </div>
        <div class="score-badge">${item.analysis.favorability}</div>
      </td>
    </tr>
  `;
}

function renderScreener() {
  const tbody = document.getElementById('screener-tbody');
  if (!tbody) return;

  let rows = screenerData.filter((item) => item.ok && item.analysis);
  if (screenerFilters.sector !== 'all') rows = rows.filter((item) => item.s === screenerFilters.sector);
  if (screenerFilters.minScore > 0) rows = rows.filter((item) => item.analysis.total >= screenerFilters.minScore);
  if (screenerFilters.search) {
    const q = screenerFilters.search.toLowerCase();
    rows = rows.filter((item) => item.symbol.toLowerCase().includes(q) || (item.n || item.name || '').toLowerCase().includes(q));
  }

  rows.sort((a, b) => {
    let va = 0;
    let vb = 0;
    switch (screenerFilters.sortBy) {
      case 'chg1M':
        va = a.chg1M ?? -999;
        vb = b.chg1M ?? -999;
        break;
      case 'chg6M':
        va = a.chg6M ?? -999;
        vb = b.chg6M ?? -999;
        break;
      case 'valuation':
        va = a.analysis.valuation.score;
        vb = b.analysis.valuation.score;
        break;
      case 'risk':
        va = -a.analysis.risk.probableDrop;
        vb = -b.analysis.risk.probableDrop;
        break;
      default:
        va = a.analysis.total;
        vb = b.analysis.total;
    }
    return screenerFilters.sortDir === 'desc' ? vb - va : va - vb;
  });

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:40px;color:var(--text-muted);">Ninguna accion coincide con los filtros.</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map(renderRow).join('');
}

function renderWatchlist() {
  const chips = document.getElementById('watchlist-chips');
  const count = document.getElementById('watchlist-count');
  if (!chips || !count || !E()) return;
  const items = E().getCustomUniverse();
  count.textContent = `${items.length} tickers extra`;
  chips.innerHTML = items.length ? items.map((item) => `
    <button class="watchlist-chip" onclick="removeTrackedTicker('${item.t}')">
      ${item.t} <span>✕</span>
    </button>
  `).join('') : '<span class="muted-small">Sin tickers extra todavia.</span>';
}

function renderSearchResults(results) {
  const el = document.getElementById('live-search-results');
  if (!el) return;
  if (!results.length) {
    el.innerHTML = '<div class="live-search-empty">No encontre resultados. Prueba con el ticker exacto.</div>';
    return;
  }
  el.innerHTML = results.slice(0, 8).map((item) => `
    <div class="live-search-item">
      <div>
        <div class="live-search-symbol">${item.t}</div>
        <div class="live-search-name">${item.n}</div>
      </div>
      <div class="live-search-actions">
        <button class="secondary" onclick="analyzeTickerNow('${item.t}', '${(item.n || '').replace(/'/g, "\\'")}', '${item.s || 'Unknown'}')">Abrir</button>
        <button class="btn-primary small-btn" onclick="trackTickerNow('${item.t}', '${(item.n || '').replace(/'/g, "\\'")}', '${item.s || 'Unknown'}')">Seguir</button>
      </div>
    </div>
  `).join('');
}

async function handleLiveSearch(query) {
  const el = document.getElementById('live-search-results');
  if (!query || !E()) return;
  el.innerHTML = '<div class="live-search-empty">Buscando ticker en vivo...</div>';
  try {
    const results = await E().searchTickers(query);
    renderSearchResults(results);
  } catch (err) {
    el.innerHTML = `<div class="live-search-empty">No pude buscar ahora mismo: ${err.message}</div>`;
  }
}

function setupLiveSearch() {
  const input = document.getElementById('live-search-query');
  const button = document.getElementById('live-search-btn');
  if (!input || !button) return;

  button.addEventListener('click', () => handleLiveSearch(input.value.trim()));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') handleLiveSearch(input.value.trim());
  });
  input.addEventListener('input', () => {
    clearTimeout(liveSearchTimer);
    const value = input.value.trim();
    if (value.length < 2) {
      document.getElementById('live-search-results').innerHTML = '';
      return;
    }
    liveSearchTimer = setTimeout(() => handleLiveSearch(value), 350);
  });
}

function scoreBar(label, value, max, detail) {
  const pct = max ? (value / max) * 100 : 0;
  const color = pct >= 60 ? 'var(--success)' : pct >= 35 ? 'var(--warning)' : 'var(--danger)';
  return `
    <div class="score-row">
      <div class="score-row-label">${label}</div>
      <div class="score-row-bar"><div class="score-row-fill" style="width:${pct}%;background:${color};"></div></div>
      <div class="score-row-value">${value.toFixed(1)}/${max}</div>
      <div class="score-row-detail">${detail}</div>
    </div>
  `;
}

function buildSignals(item) {
  const signals = [];
  if (item.analysis.total >= 72) signals.push('Esta accion acaba de volverse favorable si mantiene resultados y sector fuerte.');
  if (item.analysis.total < 60) signals.push('Tu accion perdio condiciones favorables si ya la traes con una entrada reciente.');
  if (item.analysis.risk.level === 'Alto') signals.push('Riesgo subiendo: el movimiento puede ser violento en ambas direcciones.');
  if (item.volumeRatio > 1.5) signals.push(`Volumen inusual: ${item.volumeRatio.toFixed(1)}x sobre el promedio.`);
  if (!signals.length) signals.push('Sin alerta critica ahora mismo, pero sigue resultados y tono de mercado.');
  return signals;
}

function buildBackground(info) {
  if (!info) return 'No pude cargar el perfil de la empresa en este momento.';
  if (info.summary) return info.summary;
  const parts = [];
  if (info.sector) parts.push(`Opera en ${info.sector}`);
  if (info.industry) parts.push(`dentro de ${info.industry}`);
  if (info.country) parts.push(`con base en ${info.country}`);
  return parts.length ? `${info.name || info.symbol} ${parts.join(' ')}.` : `${info.name || info.symbol || 'La empresa'} no reporta un resumen corporativo detallado en la fuente live.`;
}

function renderImpactGroup(title, items, type = 'neutral') {
  if (!items || !items.length) return '';
  return `
    <div class="impact-group">
      <div class="impact-group-label">${title}</div>
      <div class="impact-chip-row">
        ${items.map((item) => `<span class="impact-chip impact-${type}">${item}</span>`).join('')}
      </div>
    </div>
  `;
}

function renderImpactDetails(title, items, type = 'neutral') {
  if (!items || !items.length) return '';
  return `
    <div class="impact-group">
      <div class="impact-group-label">${title}</div>
      <div class="impact-chip-row impact-detail-row">
        ${items.map((item) => `
          <div class="impact-detail impact-${type}">
            <div class="impact-detail-head">
              <span class="impact-detail-ticker">${item.ticker}</span>
              <span class="impact-detail-horizon">${item.horizon || item.windowLabel || '1-5 dias'}</span>
            </div>
            <div class="impact-detail-why">${item.why || 'Impacto derivado del tema dominante de la noticia.'}</div>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function renderNews(news) {
  if (!news.length) return '<p style="color:var(--text-muted);font-size:0.9em;">No hay noticias recientes disponibles.</p>';
  return news.map((item) => {
    const date = item.publishTime ? new Date(item.publishTime).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    return `
      <a class="news-item" href="${item.link}" target="_blank" rel="noopener">
        <div class="news-headline-row">
          <div class="news-title">${item.title}</div>
          <div class="news-score">${item.relevanceScore || 0}</div>
        </div>
        <div class="news-meta">${item.publisher}${date ? ` · ${date}` : ''} · ${item.urgency || 'Media'} ↗</div>
        <div class="news-why">${item.whyItMatters || ''}</div>
        <div class="news-impact-grid">
          ${renderImpactGroup('Beneficia', item.positiveTickers, 'positive')}
          ${renderImpactGroup('Perjudica', item.negativeTickers, 'negative')}
          ${renderImpactGroup('Sectores +', item.positiveSectors, 'positive')}
          ${renderImpactGroup('Sectores -', item.negativeSectors, 'negative')}
        </div>
        ${renderImpactDetails('Razonamiento alcista', item.positiveImpacts, 'positive')}
        ${renderImpactDetails('Razonamiento bajista', item.negativeImpacts, 'negative')}
      </a>
    `;
  }).join('');
}

function renderTickerEvents(events) {
  const cleanEvents = [...new Map((events || []).map((event) => {
    const key = [event.scope || '', event.type || '', event.symbol || '', event.date || '', event.title || ''].join('|');
    return [key, event];
  })).values()];
  if (!cleanEvents.length) return '<p style="color:var(--text-muted);font-size:0.9em;">No hay eventos inmediatos cargados para este ticker.</p>';
  return cleanEvents.map((event) => `
    <div class="news-item event-inline-item">
      <div class="news-headline-row">
        <div class="news-title">${event.title}</div>
        <div class="news-score">${event.daysText || 'Hoy'}</div>
      </div>
      <div class="news-meta">${event.scope === 'macro' ? 'Macro' : (event.symbol || 'Ticker')} · ${event.dateLabel || ''} · ${event.impact || 'Media'}</div>
      <div class="news-why">${event.summary || ''}</div>
      <div class="news-impact-grid">
        ${renderImpactGroup('Tipo', [event.label || event.type], event.bias === 'headwind' ? 'negative' : event.bias === 'tailwind' ? 'positive' : 'neutral')}
        ${renderImpactGroup('Sectores', event.sectors || [], 'neutral')}
      </div>
    </div>
  `).join('');
}

async function cargarCalendarioEventos(symbols = [], silent = false) {
  if (!E()) return;
  if (location.protocol === 'file:') return;
  const el = document.getElementById('event-calendar');
  if (!el) return;
  if (!silent) {
    el.innerHTML = '<div class="hero-loading">Construyendo calendario de eventos que mueven mercado...</div>';
  }
  try {
    await E().loadEventCalendar(symbols);
  } catch (err) {
    if (!silent) {
      el.innerHTML = '<div class="hero-loading">No pude cargar el calendario de eventos.</div>';
    }
  }
}

async function cargarRadarNoticias(silent = false) {
  const container = document.getElementById('market-news-radar');
  if (!container) return;
  if (location.protocol === 'file:') {
    container.innerHTML = '';
    return;
  }

  if (!silent) {
    container.innerHTML = '<div class="hero-loading">Armando radar de noticias relevantes...</div>';
  }

  try {
    const tracked = getTrackedUniverse().map((item) => item.t).join(',');
    const response = await fetch(`/api/news?scope=market&symbols=${encodeURIComponent(tracked)}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (E()?.state) {
      E().state.liveGlobalNews = payload.news || [];
    }
    const updated = new Date(payload.updatedAt || Date.now()).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
    container.innerHTML = `
      <div class="news-radar-head">
        <div>
          <div class="hero-label">RADAR DE NOTICIAS</div>
          <h3>Las noticias que hoy sí pueden mover acciones</h3>
        </div>
        <div class="market-news-ts">Actualizado ${updated} · Auto cada 1 min</div>
      </div>
      <div class="market-news-grid">
        ${(payload.news || []).slice(0, 6).map((item) => `
          <a class="news-card" href="${item.link}" target="_blank" rel="noopener">
            <div class="news-card-topline">
              <span class="impact-chip ${item.direction === 'Positiva' ? 'impact-positive' : item.direction === 'Negativa' ? 'impact-negative' : 'impact-neutral'}">${item.direction || 'Mixta'}</span>
              <span class="news-card-score">Relevancia ${item.relevanceScore || 0}</span>
            </div>
            <div class="news-card-title">${item.title}</div>
            <div class="news-card-meta">${item.publisher} · ${formatMinutesAgo(item.minutesAgo)} · ${item.urgency || 'Media'} · ${item.primaryHorizon || '1-7 dias'}</div>
            <div class="news-card-why">${item.whyItMatters || ''}</div>
            ${renderImpactGroup('Beneficia', item.positiveTickers, 'positive')}
            ${renderImpactGroup('Perjudica', item.negativeTickers, 'negative')}
            ${renderImpactDetails('Por qué impacta', [...(item.positiveImpacts || []).slice(0, 1), ...(item.negativeImpacts || []).slice(0, 1)], item.direction === 'Negativa' ? 'negative' : item.direction === 'Positiva' ? 'positive' : 'neutral')}
          </a>
        `).join('')}
      </div>
    `;
  } catch (err) {
    if (!silent) {
      container.innerHTML = '<div class="hero-loading">No pude cargar el radar de noticias ahora mismo.</div>';
    }
  }
}

async function fetchLiveSymbol(symbol) {
  const response = await fetch(`/api/screener?symbols=${encodeURIComponent(symbol)}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = await response.json();
  const stock = payload.data?.[0];
  if (!stock?.ok) throw new Error(`No encontre datos para ${symbol}`);
  return stock;
}

window.mostrarDetalleStock = async function(symbol) {
  const modal = document.getElementById('stock-detail-modal');
  const content = document.getElementById('stock-detail-content');
  modal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  modal.scrollTop = 0;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  content.innerHTML = `<h2>${symbol}</h2><p>Construyendo analisis en vivo...</p>`;

  try {
    let item = screenerData.find((row) => row.symbol === symbol);
    if (!item && typeof window.smallcapsData === 'function') {
      item = window.smallcapsData().find((row) => row.symbol === symbol);
    }

    const marketContext = await getMarketContext();
    if (!item) {
      const live = await fetchLiveSymbol(symbol);
      const meta = findMeta(symbol);
      const scoreObj = U().calcularScore(live, meta.s || 'Unknown');
      item = { ...meta, ...live, scoreObj };
    }

    const [infoResponse, newsResponse, eventResponse, mlPrediction] = await Promise.all([
      fetch(`/api/asset-info?ticker=${encodeURIComponent(symbol)}`),
      fetch(`/api/news?ticker=${encodeURIComponent(symbol)}&symbols=${encodeURIComponent(getTrackedUniverse().map((row) => row.t).join(','))}`),
      fetch(`/api/events?ticker=${encodeURIComponent(symbol)}&scope=ticker`),
      E()?.loadMlPrediction ? E().loadMlPrediction(symbol, '20d') : Promise.resolve(null),
    ]);
    const info = infoResponse.ok ? await infoResponse.json() : null;
    const newsPayload = newsResponse.ok ? await newsResponse.json() : { news: [] };
    const eventsPayload = eventResponse.ok ? await eventResponse.json() : { events: [] };
    const liveInfo = mergeLiveInfo(info, item);
    const analysis = E() ? E().buildInvestmentCase(item, liveInfo, marketContext, liveInfo.sector || item.s || 'Unknown', mlPrediction) : item.analysis;

    const explanation = analysis.explanation.slice(0, 5).map((line) => `<li>${line}</li>`).join('');
    const risks = analysis.risks.map((line) => `<li>${line}</li>`).join('');
    const thesis = analysis.thesis.map((line) => `<li>${line}</li>`).join('');
    const signals = buildSignals({ ...item, analysis }).map((line) => `<li>${line}</li>`).join('');
    const scoreColor = analysis.total >= 72 ? 'var(--success)' : analysis.total >= 52 ? 'var(--warning)' : 'var(--danger)';
    const rankLabel = item.sectorRank ? ` · #${item.sectorRank} de ${item.sectorSize} en ${item.s}` : '';
    const trailingForwardPE = formatDualMetric(liveInfo.trailingPE, liveInfo.forwardPE, 1);
    const employeeCount = Number.isFinite(liveInfo.employees) ? formatCompactMetric(liveInfo.employees, null) : '';
    const volatilityText = Number.isFinite(item.volatility) ? `${item.volatility.toFixed(1)}%` : '';
    const mlConfidence = liveText(mlPrediction?.confidence, 'Modelo en observacion');
    const mlFavorability = mlPrediction?.favorability != null ? `${mlPrediction.favorability}/100` : 'Pendiente';
    const mlOutperform = mlPrediction?.outperformProb != null ? `${(mlPrediction.outperformProb * 100).toFixed(0)}%` : 'Pendiente';
    const mlDrawdown = mlPrediction?.drawdownRisk != null ? `${(mlPrediction.drawdownRisk * 100).toFixed(0)}%` : 'Pendiente';
    const mlRiskAdjusted = mlPrediction?.riskAdjusted != null ? mlPrediction.riskAdjusted.toFixed(1) : 'Pendiente';
    const screenerCards = [
      { label: 'Precio', value: U().fmtPrice(item.price, item.currency) },
      { label: '1 mes', value: U().fmtPct(item.chg1M), color: U().pctColor(item.chg1M) },
      { label: '6 meses', value: U().fmtPct(item.chg6M), color: U().pctColor(item.chg6M) },
      { label: 'RSI / sentimiento', value: analysis.sentiment.label },
      { label: 'Calidad fundamental', value: analysis.quality.label },
    ];

    if (Number.isFinite(liveInfo.trailingPE) || Number.isFinite(liveInfo.forwardPE)) {
      screenerCards.push({ label: 'Trailing / Forward PE', value: trailingForwardPE });
    }
    if (Number.isFinite(liveInfo.pegRatio)) {
      screenerCards.push({ label: 'PEG', value: formatLiveMetric(liveInfo.pegRatio, 2) });
    }
    if (Number.isFinite(analysis.upsideToTarget)) {
      screenerCards.push({ label: 'Upside a target', value: U().fmtPct(analysis.upsideToTarget) });
    }
    if (Number.isFinite(liveInfo.marketCap)) {
      screenerCards.push({ label: 'Market cap', value: formatCompactMetric(liveInfo.marketCap) });
    }
    if (Number.isFinite(liveInfo.priceToSales)) {
      screenerCards.push({ label: 'Price / Sales', value: formatLiveMetric(liveInfo.priceToSales, 2) });
    }
    if (Number.isFinite(liveInfo.priceToBook)) {
      screenerCards.push({ label: 'Price / Book', value: formatLiveMetric(liveInfo.priceToBook, 2) });
    }

    const companyMeta = renderCompanyMeta([
      { label: 'Industria', value: firstText(liveInfo.industry) },
      { label: 'Pais', value: firstText(liveInfo.country) },
      { label: 'Empleados', value: employeeCount },
    ]);

    content.innerHTML = `
      <h2>${item.symbol} · ${liveText(liveInfo.name, item.n || item.name || item.symbol)}</h2>
      <p style="color:var(--text-muted);margin-bottom:20px;">${liveText(liveInfo.sector, item.s || 'Mercado general')}${rankLabel}</p>

      <div class="analysis-headline">
        <div class="analysis-score-card">
          <div class="analysis-score-label">FAVORABILIDAD HOY</div>
          <div class="analysis-score-value" style="color:${scoreColor}">${analysis.total}/100</div>
          <div class="analysis-score-sub">${analysis.clearVerdict}</div>
        </div>
        <div class="analysis-main-grid">
          <div class="analysis-mini-card">
            <span>Nivel</span>
            <strong>${analysis.favorability}</strong>
          </div>
          <div class="analysis-mini-card">
            <span>Probabilidad positiva</span>
            <strong>${analysis.probability}%</strong>
          </div>
          <div class="analysis-mini-card">
            <span>Valuacion actual</span>
            <strong>${analysis.valuation.label}</strong>
          </div>
          <div class="analysis-mini-card">
            <span>Conviccion</span>
            <strong>${analysis.conviction}/10</strong>
          </div>
          <div class="analysis-mini-card">
            <span>Riesgo de evento</span>
            <strong>${analysis.eventImpact.eventRisk}</strong>
          </div>
          <div class="analysis-mini-card">
            <span>Calidad</span>
            <strong>${analysis.quality.label}</strong>
          </div>
        </div>
      </div>

      ${mlPrediction ? `
      <div class="analysis-section-card">
        <div class="hero-label">MOTOR ML · ${mlPrediction.horizon || '20d'} · Confianza: ${mlConfidence}</div>
        <div class="grid-4" style="margin-bottom:12px;">
          ${renderStatMiniGrid([
            { label: 'Favorabilidad ML', value: mlFavorability, color: (mlPrediction.favorability||0)>=65?'var(--success)':(mlPrediction.favorability||0)>=45?'var(--warning)':'var(--danger)' },
            { label: 'Prob. de superar mercado', value: mlOutperform },
            { label: 'Riesgo de caida fuerte', value: mlDrawdown, color: (mlPrediction.drawdownRisk||0)>0.5?'var(--danger)':(mlPrediction.drawdownRisk||0)>0.3?'var(--warning)':'var(--success)' },
            { label: 'Score ajustado por riesgo', value: mlRiskAdjusted },
          ])}
        </div>
        ${mlPrediction.topFactors?.length ? `
        <div class="hero-label" style="margin-top:8px;">FACTORES CLAVE</div>
        <div class="impact-chip-row" style="flex-wrap:wrap;gap:6px;margin-top:4px;">
          ${mlPrediction.topFactors.map((factor) => `<span class="impact-chip impact-neutral">${typeof factor === 'string' ? factor : factor?.name || 'Factor'}</span>`).join('')}
        </div>` : ''}
      </div>
      ` : ''}

      <div class="analysis-section-grid">
        <div class="analysis-section-card">
          <div class="hero-label">RESPUESTA DIRECTA</div>
          <h3>Que tan favorable es invertir en ${item.symbol} hoy</h3>
          <ol class="analysis-list numbered">
            <li><strong>Nivel de favorabilidad:</strong> ${analysis.favorability}</li>
            <li><strong>Probabilidad estimada de resultado positivo:</strong> ${analysis.probability}%</li>
          </ol>
          <ul class="analysis-list">${explanation}</ul>
        </div>
        <div class="analysis-section-card">
          <div class="hero-label">VEREDICTO FINAL</div>
          <h3>${analysis.finalAction}</h3>
          <div class="verdict-grid">
            <div><span>Veredicto claro</span><strong>${analysis.finalAction}</strong></div>
            <div><span>Momento</span><strong>${analysis.clearVerdict}</strong></div>
            <div><span>Horizonte recomendado</span><strong>${analysis.horizon}</strong></div>
            <div><span>Evento que la tumba</span><strong>${analysis.crashEvent}</strong></div>
          </div>
        </div>
      </div>

      <div class="analysis-section-grid">
        <div class="analysis-section-card">
          <div class="hero-label">TESIS DE INVERSION</div>
          <ul class="analysis-list">${thesis}</ul>
          <p class="analysis-footnote"><strong>Que tiene que pasar para que suba:</strong> ${analysis.catalyst}</p>
        </div>
        <div class="analysis-section-card">
          <div class="hero-label">RIESGOS CLAVE</div>
          <ul class="analysis-list">${risks}</ul>
          <p class="analysis-footnote"><strong>Evento que la puede tumbar:</strong> ${analysis.crashEvent}</p>
        </div>
      </div>

      <div class="analysis-section-card">
        <div class="hero-label">ANALISIS DE RIESGO REAL</div>
        <div class="grid-4">
          <div class="stat-mini"><div class="stat-label">Peor escenario estimado</div><div class="stat-value" style="color:var(--danger)">${U().fmtPct(analysis.risk.worstCase)}</div></div>
          <div class="stat-mini"><div class="stat-label">Caida probable</div><div class="stat-value" style="color:var(--warning)">${U().fmtPct(analysis.risk.probableDrop)}</div></div>
          <div class="stat-mini"><div class="stat-label">Nivel de volatilidad</div><div class="stat-value">${analysis.risk.level}</div></div>
          <div class="stat-mini"><div class="stat-label">Drawdown historico</div><div class="stat-value">${U().fmtPct(-(analysis.risk.maxDrawdown || 0))}</div></div>
        </div>
      </div>

      <div class="analysis-section-card">
        <div class="hero-label">SCREENER AVANZADO</div>
        <div class="grid-4">
          ${renderStatMiniGrid(screenerCards)}
        </div>

        <h3 style="margin-top:20px;">Desglose del puntaje</h3>
        <div class="score-breakdown">
          ${scoreBar('Momentum 1 mes', item.scoreObj?.breakdown?.momentum1M ?? 0, 18, U().fmtPct(item.chg1M))}
          ${scoreBar('Momentum 3 meses', item.scoreObj?.breakdown?.momentum3M ?? 0, 16, U().fmtPct(item.chg3M))}
          ${scoreBar('Momentum 6 meses', item.scoreObj?.breakdown?.momentum6M ?? 0, 12, U().fmtPct(item.chg6M))}
          ${scoreBar('Valuacion', analysis.valuation.score / 5, 20, analysis.valuation.reason)}
          ${scoreBar('Riesgo', (100 + analysis.risk.probableDrop) / 5, 20, volatilityText ? `Vol ${volatilityText}` : analysis.risk.level)}
          ${scoreBar('Contexto', Math.max(0, Math.min(40, analysis.total - (item.scoreObj?.total ?? 0) + 20)), 40, analysis.sentiment.reason)}
        </div>
      </div>

      <div class="analysis-section-grid">
        <div class="analysis-section-card">
          <div class="hero-label">CATALIZADORES Y CALENDARIO</div>
          <p class="analysis-footnote">Eventos cercanos que pueden mover la accion o cambiar el apetito del mercado.</p>
          <div class="news-list">${renderTickerEvents(eventsPayload.events || [])}</div>
        </div>
        <div class="analysis-section-card">
          <div class="hero-label">BACKGROUND DE LA EMPRESA</div>
          <p>${buildBackground(liveInfo)}</p>
          ${companyMeta}
        </div>
        <div class="analysis-section-card">
          <div class="hero-label">ALERTAS INTELIGENTES</div>
          <ul class="analysis-list">${signals}</ul>
        </div>
      </div>

      <div class="analysis-section-card">
        <div class="hero-label">NOTICIAS EN VIVO</div>
        <p class="analysis-footnote">Ordenadas por relevancia real y con lectura automática de qué acciones o sectores podrían salir beneficiados o perjudicados.</p>
        <div class="news-list">${renderNews(newsPayload.news || [])}</div>
      </div>
    `;
    modal.scrollTop = 0;
  } catch (err) {
    content.innerHTML = `<h2>${symbol}</h2><p style="color:var(--danger);">No pude construir el analisis: ${err.message}</p>`;
    modal.scrollTop = 0;
  }
};

window.cerrarDetalle = function() {
  document.getElementById('stock-detail-modal').classList.add('hidden');
  document.body.style.overflow = '';
};

document.addEventListener('click', (event) => {
  const modal = document.getElementById('stock-detail-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  if (event.target === modal) {
    window.cerrarDetalle();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    const modal = document.getElementById('stock-detail-modal');
    if (modal && !modal.classList.contains('hidden')) {
      window.cerrarDetalle();
    }
  }
});

window.refrescarScreener = function() {
  cargarScreener(true);
};

window.aplicarFiltros = function() {
  screenerFilters.sector = document.getElementById('filter-sector').value;
  screenerFilters.sortBy = document.getElementById('filter-sort').value;
  screenerFilters.sortDir = document.getElementById('filter-dir').value;
  screenerFilters.minScore = parseInt(document.getElementById('filter-minscore').value || 0, 10);
  screenerFilters.search = document.getElementById('filter-search').value.trim();
  renderScreener();
};

window.limpiarFiltros = function() {
  document.getElementById('filter-sector').value = 'all';
  document.getElementById('filter-sort').value = 'analysis';
  document.getElementById('filter-dir').value = 'desc';
  document.getElementById('filter-minscore').value = 0;
  document.getElementById('minscore-val').textContent = '0';
  document.getElementById('filter-search').value = '';
  aplicarFiltros();
};

window.trackTickerNow = async function(symbol, name, sector) {
  if (!E()) return;
  E().addTickerToUniverse({ t: symbol, n: name || symbol, s: sector || 'Unknown', e: 'STK' });
  renderWatchlist();
  document.getElementById('live-search-results').innerHTML = `<div class="live-search-empty">${symbol} agregado a tu cobertura.</div>`;
  await cargarScreener(true, true);
};

window.removeTrackedTicker = async function(symbol) {
  if (!E()) return;
  E().removeTickerFromUniverse(symbol);
  renderWatchlist();
  await cargarScreener(true, true);
};

window.analyzeTickerNow = async function(symbol, name, sector) {
  if (E()) {
    E().addTickerToUniverse({ t: symbol, n: name || symbol, s: sector || 'Unknown', e: 'STK' });
    renderWatchlist();
    await cargarScreener(true, true);
  }
  await window.mostrarDetalleStock(symbol);
};

async function cargarScreener(force = false, silent = false) {
  const statusEl = document.getElementById('screener-status');
  const tbody = document.getElementById('screener-tbody');
  const heroEl = document.getElementById('hero-top-picks');
  if (E()) await E().loadBaseUniverse(force);
  const universe = getTrackedUniverse();

  if (!statusEl || !tbody) return;
  if (!silent) {
    statusEl.innerHTML = `<span class="pulse"></span> Evaluando ${universe.length} tickers en vivo...`;
    if (!screenerData.length) {
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:40px;color:var(--text-muted);">Cargando mercado en vivo...</td></tr>';
      if (heroEl) heroEl.innerHTML = '<div class="hero-loading">Calculando oportunidades del dia...</div>';
    }
  }

  if (location.protocol === 'file:') {
    statusEl.textContent = 'Abre la app desplegada en Vercel para ver datos en vivo.';
    return;
  }

  try {
    const prioritySymbols = [...new Set([
      ...getTrackedUniverse().slice(0, 8).map((item) => item.t),
      ...screenerData.slice(0, 6).map((item) => item.symbol),
    ])].filter(Boolean).slice(0, 18);
    const [marketContext, _calendar, mlBatch] = await Promise.all([
      getMarketContext(),
      E() ? E().loadEventCalendar(prioritySymbols) : Promise.resolve(null),
      E()?.loadMlPredictions ? E().loadMlPredictions(universe.map((item) => item.t), '20d', force) : Promise.resolve({}),
    ]);
    const symbols = universe.map((item) => item.t).join(',');
    const response = await fetch(`/api/screener?symbols=${symbols}${force ? `&t=${Date.now()}` : ''}`);
    if (!response.ok) throw new Error(`API respondio ${response.status}`);
    const payload = await response.json();
    if (!payload.data) throw new Error('Respuesta vacia');

    previousSnapshot = screenerData.length ? buildSnapshot(screenerData) : null;
    screenerData = payload.data.map((row) => {
      const meta = findMeta(row.symbol);
      if (!row.ok) return { ...meta, ...row };
      const sector = meta.s || 'Unknown';
      const scoreObj = U().calcularScore(row, sector);
      const analysis = E() ? E().buildInvestmentCase({ ...row, scoreObj }, row.fundamentals || {}, marketContext, sector, mlBatch?.[row.symbol] || null) : null;
      return { ...meta, ...row, s: sector, scoreObj, analysis };
    });

    trackSectorRanks(screenerData);
    lastUpdateTime = payload.timestamp;
    updateStatusLine(screenerData.filter((row) => row.ok).length, screenerData.filter((row) => !row.ok).length);
    renderHeroPicks();
    renderScreener();
    renderWatchlist();
    cargarCalendarioEventos(prioritySymbols, true);
    if (E()) {
      E().syncPickHistory(screenerData, marketContext);
      E().renderTrackingPanel();
    }
    if (silent) detectChanges(previousSnapshot);
  } catch (err) {
    if (!silent) {
      statusEl.textContent = `No pude cargar el screener: ${err.message}`;
    }
  }
}

function initScreener() {
  const sectorSel = document.getElementById('filter-sector');
  if (sectorSel) {
    sectorSel.innerHTML = '<option value="all">Todos los sectores</option>';
    const sectors = [...new Set(getTrackedUniverse().map((item) => item.s || 'Unknown'))].sort();
    sectors.forEach((sector) => {
      const opt = document.createElement('option');
      opt.value = sector;
      opt.textContent = sector;
      sectorSel.appendChild(opt);
    });
  }

  setupLiveSearch();
  renderWatchlist();
  cargarScreener(false, false);
  cargarRadarNoticias(false);
  cargarCalendarioEventos(getTrackedUniverse().slice(0, 12).map((item) => item.t), false);

  if (screenerInterval) clearInterval(screenerInterval);
  screenerInterval = setInterval(() => cargarScreener(true, true), AUTO_REFRESH_MS);

  if (marketNewsInterval) clearInterval(marketNewsInterval);
  marketNewsInterval = setInterval(() => cargarRadarNoticias(true), 60 * 1000);

  if (marketEventsInterval) clearInterval(marketEventsInterval);
  marketEventsInterval = setInterval(() => cargarCalendarioEventos(getTrackedUniverse().slice(0, 12).map((item) => item.t), true), 5 * 60 * 1000);

  if (updateCounterInterval) clearInterval(updateCounterInterval);
  updateCounterInterval = setInterval(() => {
    if (lastUpdateTime) updateStatusLine(screenerData.filter((row) => row.ok).length, screenerData.filter((row) => !row.ok).length);
  }, 15000);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (screenerInterval) clearInterval(screenerInterval);
      screenerInterval = null;
      if (marketNewsInterval) clearInterval(marketNewsInterval);
      marketNewsInterval = null;
      if (marketEventsInterval) clearInterval(marketEventsInterval);
      marketEventsInterval = null;
      return;
    }
    if (!screenerInterval) {
      cargarScreener(true, true);
      screenerInterval = setInterval(() => cargarScreener(true, true), AUTO_REFRESH_MS);
    }
    if (!marketNewsInterval) {
      cargarRadarNoticias(true);
      marketNewsInterval = setInterval(() => cargarRadarNoticias(true), 60 * 1000);
    }
    if (!marketEventsInterval) {
      cargarCalendarioEventos(getTrackedUniverse().slice(0, 12).map((item) => item.t), true);
      marketEventsInterval = setInterval(() => cargarCalendarioEventos(getTrackedUniverse().slice(0, 12).map((item) => item.t), true), 5 * 60 * 1000);
    }
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initScreener);
else initScreener();

window.cargarScreener = cargarScreener;
window.screenerDataFn = () => screenerData;
