# RiskScope

Aplicación de análisis bursátil con:

- screener en vivo de acciones
- contexto global y calendario de eventos en vivo
- radar de noticias relevantes
- small caps dinámicas
- motor cuantitativo de favorabilidad, outperform y drawdown

## Funciones principales

1. Evaluador de favorabilidad para decidir si conviene entrar hoy.
2. Screener abierto para buscar cualquier ticker listado.
3. Contexto global alimentado por noticias y eventos en vivo, sin base manual fija.
4. Catalyst calendar con Fed, earnings y eventos corporativos.
5. Tracking de picks y comparación contra benchmark.
6. Motor ML con factor model, logistic regression, XGBoost, calibración y ensemble.

---

## 🚀 Guía de despliegue en Vercel (para principiantes)

Esta guía asume que nunca has usado GitHub ni Vercel. Tiempo estimado: 15-20 minutos.

### Paso 1: Crear cuenta en GitHub

1. Ve a https://github.com/signup
2. Crea una cuenta con tu email (es gratis).
3. Confirma tu email.

### Paso 2: Crear un repositorio

1. Haz clic en el botón verde **"New"** (https://github.com/new).
2. Nombre: `calculadora-riesgo-inversiones`
3. Deja todo por defecto, Public está bien.
4. NO marques "Add a README file".
5. Haz clic en **"Create repository"**.

### Paso 3: Subir los archivos

1. En la página del repositorio nuevo, busca el texto **"uploading an existing file"** (link azul).
2. Haz clic y arrastra **todo el contenido** de la carpeta `risk-calculator-app`.
3. Archivos que deben aparecer:
   - `index.html`
   - `style.css`
   - `app.js`
   - `package.json`
   - `vercel.json`
   - `.gitignore`
   - `README.md`
   - `api/stock.js`
   - `api/crypto.js`
   - `api/asset-info.js`
4. En "Commit changes", escribe "Primera versión" y confirma.

**Importante**: asegúrate de que las carpetas `api/` y `data/` se suban con sus archivos dentro. GitHub preserva la estructura de carpetas al arrastrar.

### Paso 4: Crear cuenta en Vercel

1. Ve a https://vercel.com/signup
2. Haz clic en **"Continue with GitHub"**.
3. Autoriza a Vercel.

### Paso 5: Desplegar

1. En Vercel, clic en **"Add New..."** → **"Project"**.
2. Busca `calculadora-riesgo-inversiones` y haz clic en **"Import"**.
3. Framework Preset: "Other" (auto-detectado).
4. Clic en **"Deploy"**.
5. Espera ~1 minuto.

### Paso 6: ¡Listo!

Tendrás una URL tipo `https://calculadora-riesgo-inversiones.vercel.app`.

---

## 🔄 Actualizar la app

Cada push a GitHub redepliega automáticamente. Para editar:

1. Abre el archivo en GitHub.
2. Clic en el lápiz.
3. Modifica y guarda con "Commit changes".
4. Vercel detecta el cambio y despliega en ~1 min.

---

## 🌐 Tickers soportados

**Acciones EE.UU.**: `AAPL`, `MSFT`, `GOOGL`, `TSLA`, `AMZN`, `NVDA`, etc.

**ETFs**: `SPY`, `QQQ`, `VOO`, `VTI`, `VXUS`, `BND`, `GLD`.

**México (BMV)**: sufijo `.MX` → `WALMEX.MX`, `FEMSAUBD.MX`, `GRUMAB.MX`, `CEMEXCPO.MX`, `AMXB.MX`.

**Colombia (BVC)**: sufijo `.CL` → `ECOPETROL.CL`, `PFBCOLOM.CL`, `ISA.CL`.

**Chile (BCS)**: sufijo `.SN` → `FALABELLA.SN`, `COPEC.SN`, `CHILE.SN`.

**Argentina (BYMA)**: sufijo `.BA` → `GGAL.BA`, `YPFD.BA`, `PAMP.BA`.

**Brasil (B3)**: sufijo `.SA` → `PETR4.SA`, `VALE3.SA`, `ITUB4.SA`.

**Criptomonedas**: usa el selector "₿ Cripto" y el nombre en minúsculas: `bitcoin`, `ethereum`, `solana`, `cardano`, `ripple`, `dogecoin`.

---

## 📁 Estructura del proyecto

```
risk-calculator-app/
├── index.html              ← HTML principal (estructura)
├── style.css               ← Estilos y animaciones
├── app.js                  ← Lógica de la app (ES module)
├── data/                   ← Universos y catálogos auxiliares
├── api/
│   ├── stock.js            ← Proxy Yahoo Finance (acciones/ETFs)
│   ├── crypto.js           ← Proxy CoinGecko (cripto)
│   ├── asset-info.js       ← Info de sector/país/industria
│   ├── news.js             ← Radar de noticias en vivo con impacto probable
│   └── events.js           ← Calendario de catalizadores y eventos
├── package.json
├── vercel.json             ← Config de Vercel (caché, timeouts)
├── .gitignore
└── README.md
```

---

## 🌍 Contexto global en vivo

El módulo de contexto global ya no usa una base manual fija. Ahora se alimenta de:

1. `api/news.js` para detectar lo más relevante del momento.
2. `api/events.js` para traer catalizadores programados como Fed y earnings.
3. Reglas estadísticas para estimar plazo, confianza y sectores/tickers expuestos.
4. `geopolitica.js` para mezclar ambos feeds y priorizar impacto probable en tiempo real.

**Sectores válidos** (usan nombres de Yahoo Finance): Technology, Healthcare, Financial Services, Consumer Cyclical, Consumer Defensive, Energy, Industrials, Basic Materials, Communication Services, Utilities, Real Estate.

---

## ⚠️ Importante

- **No es asesoría financiera**: herramienta educativa únicamente.
- **Datos con 15-20 min de retraso**: adecuados para análisis de riesgo, no para trading activo.
- **Calendarios y noticias** dependen de fuentes externas; si Yahoo o la Fed cambian su formato, habrá que ajustar los parsers.
- **Yahoo Finance** es un servicio no oficial; si alguna vez falla, se puede cambiar por Alpha Vantage o Finnhub editando solo `api/stock.js`.
- **Límites de Vercel Hobby (gratis)**: 100 GB de ancho de banda al mes — más que suficiente para uso personal.

---

## 🔧 Desarrollo local (opcional)

```bash
npm install -g vercel
cd risk-calculator-app
vercel dev
```

Abre `http://localhost:3000`. Si prefieres no instalar Vercel CLI, puedes abrir `index.html` directamente en el navegador — funciona la interfaz, pero los módulos live necesitan el backend de Vercel para cargar noticias, eventos y análisis en tiempo real.
