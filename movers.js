// ======================================================================
// MOVIMIENTOS DEL DÍA — gainers/losers reales del mercado
// Auto-refresh cada 3 minutos.
// ======================================================================

let moversData = null;
let moversInterval = null;

async function cargarMovers(silent = false) {
  const container = document.getElementById('market-movers');
  if (!container) return;

  if (!silent && !moversData) {
    container.innerHTML = `<div class="hero-loading">Escaneando movimientos del mercado...</div>`;
  }

  if (location.protocol === 'file:') {
    container.innerHTML = '';
    return;
  }

  try {
    const r = await fetch('/api/trending');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    moversData = data;
    renderMovers(data);
  } catch (err) {
    if (!silent) {
      container.innerHTML = `<div class="hero-loading" style="color:var(--text-muted);">
        No pude cargar los movimientos del mercado — el próximo intento es en 3 min.
      </div>`;
    }
  }
}

function renderMovers(data) {
  const container = document.getElementById('market-movers');
  if (!container) return;

  const U = window.riskUtils;
  const ts = new Date(data.timestamp).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

  const makeChip = (q, isLoser = false) => {
    const color = q.changePercent >= 0 ? 'var(--success)' : 'var(--danger)';
    const arrow = q.changePercent >= 0 ? '▲' : '▼';
    return `
      <div class="mover-chip" onclick="verAccionExterna('${q.symbol}')" title="${q.name || q.symbol}">
        <div class="mover-ticker">${q.symbol}</div>
        <div class="mover-name">${(q.name || q.symbol).slice(0, 26)}</div>
        <div class="mover-change" style="color:${color};">
          ${arrow} ${Math.abs(q.changePercent || 0).toFixed(2)}%
        </div>
        <div class="mover-price">${U.fmtPrice(q.price, q.currency)}</div>
      </div>`;
  };

  const gainers = (data.gainers || []).slice(0, 8);
  const losers  = (data.losers  || []).slice(0, 8);

  container.innerHTML = `
    <div class="movers-header">
      <div class="movers-title">Radar del mercado</div>
      <div class="movers-ts">Actualizado ${ts} · Auto cada 3 min</div>
    </div>
    <div class="movers-grid">
      <div class="movers-section">
        <div class="movers-section-title up">Mayores subidas hoy</div>
        <div class="mover-list">${gainers.map(q => makeChip(q, false)).join('') || '<em>Sin datos</em>'}</div>
      </div>
      <div class="movers-section">
        <div class="movers-section-title down">Mayores caídas hoy</div>
        <div class="mover-list">${losers.map(q => makeChip(q, true)).join('') || '<em>Sin datos</em>'}</div>
      </div>
    </div>
  `;
}

// Para cualquier ticker que se abra desde movers reutilizamos el mismo modal
// principal del producto para no duplicar experiencias ni lógica.
window.verAccionExterna = async function(symbol) {
  return window.mostrarDetalleStock(symbol);
};

// Auto-refresh cada 3 minutos
function iniciarAutorefreshMovers() {
  cargarMovers();
  if (moversInterval) clearInterval(moversInterval);
  moversInterval = setInterval(() => cargarMovers(true), 3 * 60 * 1000);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciarAutorefreshMovers);
else iniciarAutorefreshMovers();

window.cargarMovers = cargarMovers;
