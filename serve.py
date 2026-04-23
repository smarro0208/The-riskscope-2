"""
RiskScope ML Microservice — FastAPI HTTP server.

Deploy on Railway / Render / Fly.io / any Python host:
    pip install -r requirements-ml.txt
    uvicorn serve:app --host 0.0.0.0 --port 8000

Environment variables:
    ML_API_KEY    — shared secret verified on every request (set in Vercel too)
    PORT          — port override (default 8000)

Endpoints:
    GET  /health
    POST /predict            body: {"ticker": "AAPL", "horizon": "60d"}
    POST /predict/batch      body: {"tickers": ["AAPL","MSFT"], "horizon": "60d"}
"""
from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, validator

from ml_engine import RiskScopeEngine
from ml_engine.config import HORIZONS, DEFAULT_HORIZON

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger(__name__)

ML_API_KEY = os.getenv("ML_API_KEY", "")

# ── Engine singleton (loaded once at startup) ──────────────────────────────────
_engine: RiskScopeEngine | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _engine
    log.info("Loading RiskScope ML engine …")
    _engine = RiskScopeEngine()
    _engine.load()
    log.info("Engine ready.")
    yield
    log.info("Engine shutdown.")


app = FastAPI(
    title="RiskScope ML Engine",
    version="1.0.0",
    description="Quantitative favorability and outperform probability for listed equities.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


# ── Auth dependency ────────────────────────────────────────────────────────────

async def verify_api_key(request: Request) -> None:
    if not ML_API_KEY:
        return   # no key configured → open (dev mode)
    key = request.headers.get("X-ML-Api-Key", "")
    if key != ML_API_KEY:
        raise HTTPException(status_code=401, detail="Invalid API key")


# ── Request / Response models ──────────────────────────────────────────────────

class PredictRequest(BaseModel):
    ticker:  str  = Field(..., min_length=1, max_length=20, example="AAPL")
    horizon: str  = Field(DEFAULT_HORIZON, example="60d")

    @validator("ticker")
    def clean_ticker(cls, v: str) -> str:
        return v.upper().strip()

    @validator("horizon")
    def valid_horizon(cls, v: str) -> str:
        if v not in HORIZONS:
            raise ValueError(f"horizon must be one of {list(HORIZONS)}")
        return v


class BatchPredictRequest(BaseModel):
    tickers: list[str] = Field(..., min_items=1, max_items=50)
    horizon: str       = Field(DEFAULT_HORIZON)

    @validator("tickers", each_item=True)
    def clean_tickers(cls, v: str) -> str:
        return v.upper().strip()

    @validator("horizon")
    def valid_horizon(cls, v: str) -> str:
        if v not in HORIZONS:
            raise ValueError(f"horizon must be one of {list(HORIZONS)}")
        return v


# ── Endpoints ──────────────────────────────────────────────────────────────────

@app.get("/health")
async def health():
    ensembles = getattr(_engine, "_ensembles", {}) if _engine is not None else {}
    full_model_horizons = [
        horizon for horizon, ensemble in ensembles.items()
        if getattr(ensemble, "lr", None) is not None or getattr(ensemble, "xgb", None) is not None
    ]
    return {
        "status": "ok",
        "engine_loaded": _engine is not None and _engine._loaded,
        "full_model_horizons": full_model_horizons,
        "factor_only_horizons": [h for h in HORIZONS if h not in full_model_horizons],
    }


@app.post("/predict", dependencies=[Depends(verify_api_key)])
async def predict(body: PredictRequest):
    if _engine is None:
        raise HTTPException(status_code=503, detail="Engine not initialized")
    try:
        result = _engine.predict(body.ticker, body.horizon)
        return JSONResponse(content=result)
    except Exception as exc:
        log.exception("Prediction error for %s", body.ticker)
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/predict/batch", dependencies=[Depends(verify_api_key)])
async def predict_batch(body: BatchPredictRequest):
    if _engine is None:
        raise HTTPException(status_code=503, detail="Engine not initialized")
    try:
        results = _engine.predict_batch(body.tickers, body.horizon)
        return JSONResponse(content={"results": results, "count": len(results)})
    except Exception as exc:
        log.exception("Batch prediction error")
        raise HTTPException(status_code=500, detail=str(exc))


if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("PORT", 8000))
    uvicorn.run("serve:app", host="0.0.0.0", port=port, reload=False)
