let geoRefreshInterval = null;

function getGeoUniverseSymbols() {
  if (window.riskEngine?.mergeUniverse && window.riskEngine?.getCustomUniverse) {
    return window.riskEngine
      .mergeUniverse(window.riskEngine.getBaseUniverse(), window.riskEngine.getCustomUniverse())
      .map((item) => item.t)
      .filter(Boolean)
      .slice(0, 30);
  }
  return [];
}

function summarizeDirection(news, events) {
  const score = [...news, ...events].reduce((acc, item) => {
    if (item.direction === 'Positiva' || item.bias === 'tailwind') return acc + 1;
    if (item.direction === 'Negativa' || item.bias === 'headwind') return acc - 1;
    return acc;
  }, 0);

  if (score >= 2) return 'Sesgo pro-riesgo';
  if (score <= -2) return 'Sesgo defensivo';
  return 'Sesgo mixto';
}

function renderSummaryBoard(news, events, updatedAt) {
  const board = document.getElementById('geo-summary-board');
  if (!board) return;

  if (!news.length && !events.length) {
    board.innerHTML = '<div class="hero-loading">No pude construir el tablero global en vivo.</div>';
    return;
  }

  const positiveSectors = {};
  const negativeSectors = {};
  news.forEach((item) => {
    (item.positiveSectors || []).forEach((sector) => { positiveSectors[sector] = (positiveSectors[sector] || 0) + 1; });
    (item.negativeSectors || []).forEach((sector) => { negativeSectors[sector] = (negativeSectors[sector] || 0) + 1; });
  });

  events.forEach((event) => {
    (event.sectors || []).forEach((sector) => {
      if (event.bias === 'tailwind') positiveSectors[sector] = (positiveSectors[sector] || 0) + 1;
      else if (event.bias === 'headwind') negativeSectors[sector] = (negativeSectors[sector] || 0) + 1;
    });
  });

  const topPositive = Object.entries(positiveSectors).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Sin sesgo claro';
  const topNegative = Object.entries(negativeSectors).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Sin presión dominante';
  const urgentCount = news.filter((item) => item.urgency === 'Alta').length + events.filter((item) => item.impact === 'Alta').length;
  const updated = new Date(updatedAt || Date.now()).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

  board.innerHTML = `
    <div class="geo-summary-grid live-geo-summary-grid">
      <div class="geo-summary-card geo-highlight-card">
        <span>Radar vivo</span>
        <strong>${news.length + events.length} señales en seguimiento</strong>
        <small>Actualizado ${updated} · 100% feed en vivo</small>
      </div>
      <div class="geo-summary-card">
        <span>Sesgo actual</span>
        <strong>${summarizeDirection(news, events)}</strong>
        <small>Lectura derivada de noticias macro y eventos programados</small>
      </div>
      <div class="geo-summary-card">
        <span>Sector con presión</span>
        <strong>${topNegative}</strong>
        <small>${urgentCount} catalizadores de urgencia alta o impacto alto</small>
      </div>
      <div class="geo-summary-card">
        <span>Sector con respaldo</span>
        <strong>${topPositive}</strong>
        <small>Área con mejor apoyo del flujo actual de noticias/eventos</small>
      </div>
    </div>
  `;
}

function renderImpactList(title, impacts, type) {
  if (!impacts?.length) return '';
  return `
    <div class="geo-impact-group">
      <div class="geo-impact-title">${title}</div>
      <div class="geo-impact-stack">
        ${impacts.map((impact) => `
          <div class="geo-impact-item ${type}">
            <div class="geo-impact-main">
              <button class="geo-impact-ticker" onclick="mostrarDetalleStock('${impact.ticker}')">${impact.ticker}</button>
              <span class="geo-impact-horizon">${impact.horizon || 'Corto plazo'}</span>
              <span class="geo-impact-confidence">Conf. ${impact.confidence || 0}</span>
            </div>
            <div class="geo-impact-why">${impact.why || ''}</div>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function renderNewsCard(item) {
  return `
    <article class="geo-live-card">
      <div class="geo-live-head">
        <div>
          <div class="geo-card-kicker">${(item.themes || []).join(' · ') || 'Contexto global'}</div>
          <h3>${item.title}</h3>
        </div>
        <div class="geo-live-badges">
          <span class="geo-live-badge badge-${item.direction === 'Negativa' ? 'negative' : item.direction === 'Positiva' ? 'positive' : 'neutral'}">${item.direction || 'Mixta'}</span>
          <span class="geo-live-badge">${item.windowLabel || 'Corto plazo'}</span>
        </div>
      </div>
      <div class="geo-live-meta">
        <span>${item.publisher || 'Fuente de mercado'}</span>
        <span>${Number.isFinite(item.minutesAgo) ? `${item.minutesAgo} min` : 'Ahora'}</span>
        <span>Relevancia ${item.relevanceScore || 0}</span>
        <span>Confianza ${item.confidenceScore || 0}</span>
      </div>
      <p class="geo-live-why">${item.whyItMatters || ''}</p>
      <div class="geo-live-stats">
        <div class="geo-live-stat">
          <span>Plazo probable</span>
          <strong>${item.primaryHorizon || '1-7 dias'}</strong>
        </div>
        <div class="geo-live-stat">
          <span>Base estadística</span>
          <strong>${item.statisticalBasis || 'Sensibilidad sectorial historica'}</strong>
        </div>
      </div>
      <div class="geo-live-actions">
        ${renderImpactList('Acciones favorecidas', item.positiveImpacts, 'positive')}
        ${renderImpactList('Acciones presionadas', item.negativeImpacts, 'negative')}
      </div>
      <div class="geo-live-sectors">
        ${(item.positiveSectors || []).length ? `<div class="geo-sector-pill-row"><span class="geo-sector-caption">Sectores +</span>${item.positiveSectors.map((sector) => `<span class="geo-sector-pill positive">${sector}</span>`).join('')}</div>` : ''}
        ${(item.negativeSectors || []).length ? `<div class="geo-sector-pill-row"><span class="geo-sector-caption">Sectores -</span>${item.negativeSectors.map((sector) => `<span class="geo-sector-pill negative">${sector}</span>`).join('')}</div>` : ''}
      </div>
    </article>
  `;
}

function renderEventCard(event) {
  return `
    <article class="geo-live-card geo-live-event-card">
      <div class="geo-live-head">
        <div>
          <div class="geo-card-kicker">Calendario vivo · ${event.scope === 'macro' ? 'Macro' : 'Corporativo'}</div>
          <h3>${event.title}</h3>
        </div>
        <div class="geo-live-badges">
          <span class="geo-live-badge badge-${event.bias === 'headwind' ? 'negative' : event.bias === 'tailwind' ? 'positive' : 'neutral'}">${event.label || event.type}</span>
          <span class="geo-live-badge">${event.daysText || 'Hoy'}</span>
        </div>
      </div>
      <div class="geo-live-meta">
        <span>${event.source || 'Calendario de mercado'}</span>
        <span>${event.dateLabel || ''}</span>
        <span>Impacto ${event.impact || 'Media'}</span>
      </div>
      <p class="geo-live-why">${event.summary || ''}</p>
      <div class="geo-live-stats">
        <div class="geo-live-stat">
          <span>Plazo probable</span>
          <strong>${event.type === 'earnings' ? '1-5 dias' : '1-10 dias'}</strong>
        </div>
        <div class="geo-live-stat">
          <span>Base estadística</span>
          <strong>${event.type === 'earnings' ? 'Basado en gaps y post-earnings drift historico alrededor de resultados y guidance.' : 'Basado en sensibilidad historica de tasas, sectores y rotacion ante eventos macro.'}</strong>
        </div>
      </div>
      ${event.symbol ? `
        <div class="geo-impact-group">
          <div class="geo-impact-title">Ticker expuesto</div>
          <div class="geo-impact-stack">
            <div class="geo-impact-item ${event.bias === 'headwind' ? 'negative' : 'positive'}">
              <div class="geo-impact-main">
                <button class="geo-impact-ticker" onclick="mostrarDetalleStock('${event.symbol}')">${event.symbol}</button>
                <span class="geo-impact-horizon">${event.daysText || 'Hoy'}</span>
                <span class="geo-impact-confidence">Conf. ${event.impact === 'Alta' ? 82 : 68}</span>
              </div>
              <div class="geo-impact-why">${event.summary || ''}</div>
            </div>
          </div>
        </div>
      ` : ''}
      ${(event.sectors || []).length ? `<div class="geo-sector-pill-row"><span class="geo-sector-caption">Sectores</span>${event.sectors.map((sector) => `<span class="geo-sector-pill ${event.bias === 'headwind' ? 'negative' : 'positive'}">${sector}</span>`).join('')}</div>` : ''}
    </article>
  `;
}

function renderLiveGrid(news, events) {
  const grid = document.getElementById('geo-cards-grid');
  if (!grid) return;

  const cards = [
    ...events.slice(0, 4).map((event) => ({ type: 'event', date: event.date || Date.now(), html: renderEventCard(event) })),
    ...news.slice(0, 8).map((item) => ({ type: 'news', date: item.publishTime || Date.now(), html: renderNewsCard(item) })),
  ].sort((a, b) => (b.date || 0) - (a.date || 0));

  if (!cards.length) {
    grid.innerHTML = '<div class="hero-loading">No encontré señales globales suficientemente relevantes ahora mismo.</div>';
    return;
  }

  grid.innerHTML = cards.map((card) => card.html).join('');
}

async function loadLiveContext(silent = false) {
  const grid = document.getElementById('geo-cards-grid');
  const board = document.getElementById('geo-summary-board');
  if (!grid || !board) return;

  if (location.protocol === 'file:') {
    board.innerHTML = '<div class="hero-loading">Este radar necesita funciones API activas para cargar contexto global en vivo.</div>';
    grid.innerHTML = '';
    return;
  }

  if (!silent) {
    board.innerHTML = '<div class="hero-loading">Construyendo tablero global en vivo...</div>';
    grid.innerHTML = '<div class="hero-loading">Leyendo noticias globales y calendario de eventos en vivo...</div>';
  }

  try {
    const tracked = getGeoUniverseSymbols().join(',');
    const [newsResponse, eventsResponse] = await Promise.all([
      fetch(`/api/news?scope=market&symbols=${encodeURIComponent(tracked)}`),
      fetch(`/api/events?scope=market&symbols=${encodeURIComponent(tracked)}`),
    ]);
    if (!newsResponse.ok) throw new Error(`News HTTP ${newsResponse.status}`);
    if (!eventsResponse.ok) throw new Error(`Events HTTP ${eventsResponse.status}`);

    const newsPayload = await newsResponse.json();
    const eventsPayload = await eventsResponse.json();
    const news = (newsPayload.news || []).slice(0, 8);
    const events = (eventsPayload.events || []).slice(0, 6);

    if (window.riskEngine?.state) {
      window.riskEngine.state.liveGlobalNews = news;
      window.riskEngine.state.liveGlobalEvents = events;
    }

    renderSummaryBoard(news, events, Math.max(newsPayload.updatedAt || 0, eventsPayload.updatedAt || 0));
    renderLiveGrid(news, events);
  } catch (err) {
    if (!silent) {
      board.innerHTML = '<div class="hero-loading">No pude construir el tablero global en vivo.</div>';
      grid.innerHTML = '<div class="hero-loading">No pude cargar el radar global ahora mismo.</div>';
    }
  }
}

function isGeoTabActive() {
  const tab = document.querySelector('.tab[data-tab="geopolitica"]');
  return Boolean(tab?.classList.contains('active'));
}

function startGeoRefresh() {
  if (geoRefreshInterval) clearInterval(geoRefreshInterval);
  geoRefreshInterval = setInterval(() => {
    if (!document.hidden && isGeoTabActive()) loadLiveContext(true);
  }, 60 * 1000);
}

window.renderGeopolitica = async function() {
  await loadLiveContext(false);
  startGeoRefresh();
};

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && isGeoTabActive()) {
    loadLiveContext(true);
    startGeoRefresh();
  }
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    if (isGeoTabActive()) window.renderGeopolitica();
  });
} else if (isGeoTabActive()) {
  window.renderGeopolitica();
}
