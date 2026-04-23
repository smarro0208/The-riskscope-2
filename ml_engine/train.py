"""
Offline training pipeline.

Run:
    python -m ml_engine.train [--horizons 20d 60d 120d] [--universe SP500]

Steps:
  1. Download price history and fundamentals for the training universe.
  2. Build feature + target matrices with strict temporal ordering.
  3. Compute and save normalization statistics (median, MAD per feature).
  4. Train LR + XGBoost with TimeSeriesSplit walk-forward validation.
  5. Calibrate both models on a held-out temporal slice.
  6. Save all artifacts to ml_engine/saved_models/{horizon}/.
  7. Print a validation report summary.
"""
from __future__ import annotations

import argparse
import logging
import pickle
import time
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import median_abs_deviation

from .config import (
    TRAINING_UNIVERSE, HORIZONS, MODELS_DIR,
    HISTORY_YEARS,
)
from .data.fetcher import DataFetcher
from .features.engineering import ALL_FEATURES, FeatureEngineer
from .models.predictive import LogisticModel, XGBoostModel
from .models.calibration import calibrate_model
from .models.ensemble import EnsembleModel
from .models.factor_model import FactorModel
from .validation.walk_forward import WalkForwardValidator
from .engine import RiskScopeEngine

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger(__name__)


def build_dataset(
    universe: list[str],
    horizon: int,
    fetcher: DataFetcher,
    engineer: FeatureEngineer,
) -> pd.DataFrame:
    """
    Fetch data for each ticker and build the feature+target matrix.
    Returns a DataFrame sorted by date (required for TimeSeriesSplit).
    """
    benchmark = fetcher.get_benchmark_prices(years=HISTORY_YEARS)
    all_rows: list[pd.DataFrame] = []

    for i, ticker in enumerate(universe):
        log.info("[%d/%d] Building features for %s", i + 1, len(universe), ticker)
        try:
            price_data    = fetcher.get_prices(ticker)
            fundamentals  = fetcher.get_fundamentals(ticker)

            if not price_data.ok:
                log.warning("Skipping %s — %s", ticker, price_data.error)
                continue

            df = engineer.build_training_matrix(
                price_data, fundamentals, benchmark, horizon=horizon
            )
            if df.empty:
                continue

            all_rows.append(df)
            time.sleep(0.1)  # be polite with Yahoo Finance
        except Exception as exc:
            log.warning("Error for %s: %s", ticker, exc)

    if not all_rows:
        raise RuntimeError("No training data could be built for this universe.")

    full = pd.concat(all_rows, ignore_index=True)
    full = full.sort_values("date").reset_index(drop=True)
    log.info("Dataset built: %d rows, %d tickers", len(full), full["ticker"].nunique())
    return full


def compute_norm_stats(df: pd.DataFrame) -> dict[str, tuple[float, float]]:
    """
    Compute (median, MAD) for each feature column.
    These statistics are later used to normalize inference inputs.
    """
    stats: dict[str, tuple[float, float]] = {}
    for feat in ALL_FEATURES:
        if feat not in df.columns:
            stats[feat] = (0.0, 1.0)
            continue
        col = df[feat].dropna()
        if len(col) < 10:
            stats[feat] = (0.0, 1.0)
            continue
        med = float(col.median())
        mad = float(median_abs_deviation(col, scale=1.0))
        stats[feat] = (med, max(mad, 1e-8))
    return stats


def apply_norm_stats(df: pd.DataFrame, stats: dict) -> pd.DataFrame:
    """Apply training-set normalization to a feature DataFrame."""
    out = df.copy()
    for feat in ALL_FEATURES:
        if feat not in out.columns:
            out[feat] = 0.0
            continue
        med, mad = stats.get(feat, (0.0, 1.0))
        out[feat] = ((out[feat] - med) / (mad * 1.4826)).clip(-3, 3)
    return out


def train_horizon(
    horizon_key: str,
    horizon_days: int,
    universe: list[str],
    fetcher: DataFetcher,
    engine: RiskScopeEngine,
) -> None:
    log.info("=" * 60)
    log.info("Training horizon: %s (%d days)", horizon_key, horizon_days)
    log.info("=" * 60)

    engineer = FeatureEngineer()
    df_raw   = build_dataset(universe, horizon_days, fetcher, engineer)

    if len(df_raw) < 500:
        log.error("Too few samples (%d) to train reliably. Skipping %s.", len(df_raw), horizon_key)
        return

    X_raw   = df_raw[ALL_FEATURES].values.astype(np.float64)
    y       = df_raw["target"].values.astype(int)
    returns = df_raw.get("return_fwd", pd.Series(np.nan, index=df_raw.index)).values
    benchmark_returns = df_raw.get("benchmark_return_fwd", pd.Series(np.nan, index=df_raw.index)).values

    # Reserve last 15% of data as calibration set (time-ordered)
    cal_split = int(len(X_raw) * 0.85)
    X_train_raw, X_cal_raw = X_raw[:cal_split], X_raw[cal_split:]
    y_train, y_cal = y[:cal_split], y[cal_split:]

    # Fit normalization only on the model-training window to avoid forward leakage
    df_train_norm_source = pd.DataFrame(X_train_raw, columns=ALL_FEATURES)
    norm_stats = compute_norm_stats(df_train_norm_source)
    X_train = apply_norm_stats(df_train_norm_source, norm_stats)[ALL_FEATURES].values.astype(np.float64)
    X_cal = apply_norm_stats(pd.DataFrame(X_cal_raw, columns=ALL_FEATURES), norm_stats)[ALL_FEATURES].values.astype(np.float64)

    # ── Walk-forward validation ────────────────────────────────────────────────
    validator = WalkForwardValidator()

    log.info("Validating Logistic Regression …")
    lr_val = validator.validate(
        X_train_raw, y_train, returns[:cal_split], benchmark_returns[:cal_split],
        model_factory=lambda: LogisticModel(),
        horizon=horizon_key,
    )
    log.info(lr_val.summary())

    log.info("Validating XGBoost …")
    xgb_val = validator.validate(
        X_train_raw, y_train, returns[:cal_split], benchmark_returns[:cal_split],
        model_factory=lambda: XGBoostModel(),
        horizon=horizon_key,
    )
    log.info(xgb_val.summary())

    # ── Final model fit on full training set ──────────────────────────────────
    # Use val set = last 15% of train for XGB early stopping
    inner_split  = int(len(X_train) * 0.85)
    X_tr2, X_v2  = X_train[:inner_split], X_train[inner_split:]
    y_tr2, y_v2  = y_train[:inner_split], y_train[inner_split:]

    lr_model  = LogisticModel().fit(X_tr2, y_tr2)
    xgb_model = XGBoostModel().fit(X_tr2, y_tr2, X_val=X_v2, y_val=y_v2)

    # ── Calibration on held-out time slice ────────────────────────────────────
    if len(X_cal) >= 50:
        lr_cal  = calibrate_model(lr_model,  X_cal, y_cal, method="sigmoid")
        xgb_cal = calibrate_model(xgb_model, X_cal, y_cal, method="sigmoid")
    else:
        log.warning("Calibration set too small; skipping calibration.")
        lr_cal  = lr_model
        xgb_cal = xgb_model

    # ── Assemble ensemble and save ────────────────────────────────────────────
    ensemble = EnsembleModel(
        lr_model=lr_cal,
        xgb_model=xgb_cal,
        factor_model=FactorModel(),
        normalizer_stats=norm_stats,
        stability_profile={
            "horizon": horizon_key,
            "logistic": lr_val.to_dict(),
            "xgboost": xgb_val.to_dict(),
        },
    )
    engine.save_ensemble(ensemble, horizon_key, norm_stats)

    log.info(
        "Horizon %s complete. LR AUC=%.3f | XGB AUC=%.3f",
        horizon_key, lr_val.mean_auc, xgb_val.mean_auc,
    )


def main(horizons: list[str] | None = None, universe: list[str] | None = None) -> None:
    horizons = horizons or list(HORIZONS.keys())
    universe = universe or TRAINING_UNIVERSE

    log.info("RiskScope ML Training Pipeline")
    log.info("Universe: %d tickers | Horizons: %s", len(universe), horizons)

    fetcher = DataFetcher()
    engine  = RiskScopeEngine()

    for h_key in horizons:
        if h_key not in HORIZONS:
            log.warning("Unknown horizon %s; skipping.", h_key)
            continue
        train_horizon(h_key, HORIZONS[h_key], universe, fetcher, engine)

    log.info("Training complete. Models saved to %s", MODELS_DIR)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Train RiskScope ML models")
    parser.add_argument(
        "--horizons", nargs="+", default=list(HORIZONS.keys()),
        help="Which horizons to train (e.g. 20d 60d 120d)",
    )
    parser.add_argument(
        "--tickers", nargs="+", default=None,
        help="Override universe (for quick testing, e.g. AAPL MSFT NVDA)",
    )
    args = parser.parse_args()
    main(horizons=args.horizons, universe=args.tickers)
