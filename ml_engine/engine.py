"""
RiskScopeEngine — main inference entry point.

Typical call:
    engine = RiskScopeEngine()
    engine.load()                          # load pre-trained models
    result = engine.predict("AAPL", "60d") # returns PredictionResult → JSON

If no trained models exist (first run), the engine falls back to pure factor
scoring (still useful, just not ML-enhanced).

Thread-safety: model objects are read-only after .load(); multiple calls to
.predict() are safe to parallelize.
"""
from __future__ import annotations

import json
import logging
import pickle
from pathlib import Path
from typing import Optional

import numpy as np

from .config import MODELS_DIR, DEFAULT_HORIZON, HORIZONS
from .data.fetcher import DataFetcher
from .features.engineering import FeatureEngineer
from .models.factor_model import FactorModel
from .models.predictive import LogisticModel, XGBoostModel
from .models.ensemble import EnsembleModel, PredictionResult
from .models.calibration import CalibratedWrapper
from .risk.drawdown import DrawdownEstimator

log = logging.getLogger(__name__)


class RiskScopeEngine:

    def __init__(self, models_dir: Path = MODELS_DIR) -> None:
        self.models_dir  = models_dir
        self.fetcher     = DataFetcher()
        self.engineer    = FeatureEngineer()
        self.drawdown    = DrawdownEstimator()
        self.factor      = FactorModel()
        self._ensembles: dict[str, EnsembleModel] = {}
        self._loaded     = False

    # ── Public API ─────────────────────────────────────────────────────────────

    def load(self) -> "RiskScopeEngine":
        """Load trained models from disk.  Safe to call multiple times."""
        for horizon in HORIZONS:
            ens = self._load_ensemble_for_horizon(horizon)
            self._ensembles[horizon] = ens
        self._loaded = True
        return self

    def predict(self, ticker: str, horizon: str = DEFAULT_HORIZON) -> dict:
        """
        Full prediction pipeline for a single ticker.

        Returns a dict matching the documented JSON contract:
        {
          "ticker":          "AAPL",
          "horizon":         "60d",
          "favorability":    72,
          "confidence":      "medium",
          "outperform_prob": 0.68,
          "drawdown_risk":   0.22,
          "risk_adjusted":   68.7,
          "top_factors":     [...],
          "factor_scores":   {...},
          "completeness":    0.87,
          "error":           ""
        }
        """
        if horizon not in HORIZONS:
            horizon = DEFAULT_HORIZON

        # Fetch live data
        try:
            price_data, fundamentals, benchmark = self.fetcher.get_all(ticker)
        except Exception as exc:
            return self._error_response(ticker, horizon, f"Data fetch failed: {exc}")

        if not price_data.ok:
            return self._error_response(ticker, horizon, price_data.error)

        # Build raw feature row
        raw_features = self.engineer.compute_current(
            ticker, price_data, fundamentals, benchmark
        )

        # Drawdown risk (uses raw values)
        dd_risk = self.drawdown.estimate(raw_features, horizon_days=HORIZONS[horizon])

        # Ensure ensemble exists for this horizon
        if not self._ensembles.get(horizon):
            self._ensembles[horizon] = EnsembleModel(factor_model=self.factor)

        ensemble = self._ensembles[horizon]
        result: PredictionResult = ensemble.predict(raw_features, dd_risk, horizon)

        return {
            "ticker":          result.ticker,
            "horizon":         result.horizon,
            "favorability":    result.favorability,
            "confidence":      result.confidence,
            "outperform_prob": result.outperform_prob,
            "drawdown_risk":   result.drawdown_risk,
            "risk_adjusted":   result.risk_adjusted,
            "top_factors":     result.top_factors,
            "factor_scores":   result.factor_scores,
            "completeness":    result.completeness,
            "factor_only":     result.factor_only,
            "error":           result.error,
        }

    def predict_batch(self, tickers: list[str], horizon: str = DEFAULT_HORIZON) -> list[dict]:
        """
        Predict for multiple tickers.  Fetches prices in batch for efficiency,
        then runs individual fundamentals + inference per ticker.
        """
        results = []
        price_map = self.fetcher.get_batch_prices(tickers)
        benchmark  = self.fetcher.get_benchmark_prices()

        for ticker in tickers:
            try:
                price_data = price_map.get(ticker)
                if price_data is None or not price_data.ok:
                    results.append(self._error_response(ticker, horizon, "No price data"))
                    continue

                fundamentals = self.fetcher.get_fundamentals(ticker)
                raw_features = self.engineer.compute_current(
                    ticker, price_data, fundamentals, benchmark
                )
                dd_risk = self.drawdown.estimate(raw_features, horizon_days=HORIZONS.get(horizon, 60))

                if not self._ensembles.get(horizon):
                    self._ensembles[horizon] = EnsembleModel(factor_model=self.factor)

                result = self._ensembles[horizon].predict(raw_features, dd_risk, horizon)
                results.append({
                    "ticker":          result.ticker,
                    "horizon":         result.horizon,
                    "favorability":    result.favorability,
                    "confidence":      result.confidence,
                    "outperform_prob": result.outperform_prob,
                    "drawdown_risk":   result.drawdown_risk,
                    "risk_adjusted":   result.risk_adjusted,
                    "top_factors":     result.top_factors,
                    "factor_scores":   result.factor_scores,
                    "completeness":    result.completeness,
                    "factor_only":     result.factor_only,
                    "error":           "",
                })
            except Exception as exc:
                results.append(self._error_response(ticker, horizon, str(exc)))

        return results

    # ── Model persistence ──────────────────────────────────────────────────────

    def save_ensemble(self, ensemble: EnsembleModel, horizon: str, norm_stats: dict) -> None:
        horizon_dir = self.models_dir / horizon
        horizon_dir.mkdir(exist_ok=True)

        if ensemble.lr is not None:
            ensemble.lr.save(horizon_dir / "lr_model.pkl")
        if ensemble.xgb is not None:
            ensemble.xgb.save(horizon_dir / "xgb_model.pkl")

        with open(horizon_dir / "norm_stats.pkl", "wb") as f:
            pickle.dump(norm_stats, f)

        meta = {
            "horizon": horizon,
            "has_lr":  ensemble.lr is not None,
            "has_xgb": ensemble.xgb is not None,
        }
        with open(horizon_dir / "meta.json", "w") as f:
            json.dump(meta, f)

        if getattr(ensemble, "_stability", None):
            with open(horizon_dir / "validation_report.json", "w") as f:
                json.dump(ensemble._stability, f)

        log.info("Saved ensemble for horizon=%s → %s", horizon, horizon_dir)

    def _load_ensemble_for_horizon(self, horizon: str) -> EnsembleModel:
        horizon_dir = self.models_dir / horizon
        meta_path   = horizon_dir / "meta.json"

        if not meta_path.exists():
            log.info("No trained model for horizon=%s; using factor-only mode.", horizon)
            return EnsembleModel(factor_model=self.factor)

        with open(meta_path) as f:
            meta = json.load(f)

        lr  = None
        xgb = None
        norm_stats = None

        if meta.get("has_lr"):
            try:
                lr = self._load_model_artifact(horizon_dir / "lr_model.pkl", LogisticModel)
            except Exception as exc:
                log.warning("Failed to load LR for %s: %s", horizon, exc)

        if meta.get("has_xgb"):
            try:
                xgb = self._load_model_artifact(horizon_dir / "xgb_model.pkl", XGBoostModel)
            except Exception as exc:
                log.warning("Failed to load XGBoost for %s: %s", horizon, exc)

        try:
            with open(horizon_dir / "norm_stats.pkl", "rb") as f:
                norm_stats = pickle.load(f)
        except Exception as exc:
            log.warning("Failed to load norm_stats for %s: %s", horizon, exc)

        stability_profile = None
        try:
            with open(horizon_dir / "validation_report.json") as f:
                stability_profile = json.load(f)
        except Exception as exc:
            log.info("No validation report for %s: %s", horizon, exc)

        return EnsembleModel(
            lr_model=lr,
            xgb_model=xgb,
            factor_model=self.factor,
            normalizer_stats=norm_stats,
            stability_profile=stability_profile,
        )

    @staticmethod
    def _load_model_artifact(path: Path, model_cls):
        with open(path, "rb") as f:
            payload = pickle.load(f)

        if isinstance(payload, CalibratedWrapper):
            return payload

        if isinstance(payload, model_cls):
            return payload

        return model_cls().load(path)

    @staticmethod
    def _error_response(ticker: str, horizon: str, message: str) -> dict:
        log.warning("Prediction error for %s: %s", ticker, message)
        return {
            "ticker":          ticker,
            "horizon":         horizon,
            "favorability":    50,
            "confidence":      "low",
            "outperform_prob": 0.50,
            "drawdown_risk":   0.30,
            "risk_adjusted":   45.0,
            "top_factors":     [],
            "factor_scores":   {},
            "completeness":    0.0,
            "factor_only":     True,
            "error":           message,
        }
