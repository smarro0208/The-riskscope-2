"""
Time-series validation with strict no-leakage walk-forward splits.

Key design decisions:
  - TimeSeriesSplit from sklearn is extended with an explicit gap parameter
    to prevent any leakage from the prediction horizon overlapping with the
    training window.
  - Walk-forward: train on [0, t], skip gap, test on [t+gap, t+gap+step].
  - Metrics: ROC-AUC, Log-Loss, Information Coefficient, and a simulated
    long-only Sharpe based on model-ranked quintile returns.
  - All evaluation results are stored in a ValidationReport for persistence.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Optional

import numpy as np
from scipy.stats import median_abs_deviation
from sklearn.metrics import roc_auc_score, log_loss
from sklearn.model_selection import TimeSeriesSplit

from ..config import CV_N_SPLITS, CV_GAP_DAYS, MIN_TRAIN_SAMPLES

log = logging.getLogger(__name__)


def _fit_norm_stats(X_train: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    med = np.nanmedian(X_train, axis=0)
    mad = median_abs_deviation(X_train, axis=0, scale=1.0, nan_policy="omit")
    med = np.where(np.isnan(med), 0.0, med)
    mad = np.where(np.isnan(mad) | (mad < 1e-8), 1.0, mad)
    return med, mad


def _apply_norm_stats(X: np.ndarray, med: np.ndarray, mad: np.ndarray) -> np.ndarray:
    return np.clip((X - med) / (mad * 1.4826), -3.0, 3.0)


@dataclass
class FoldResult:
    fold:         int
    train_size:   int
    test_size:    int
    auc:          float
    logloss:      float
    ic:           float      # Information Coefficient (Pearson correlation of prob vs return)
    precision_top_quintile: float
    strategy_return: float = 0.0
    benchmark_return: float = 0.0
    excess_return: float = 0.0


@dataclass
class ValidationReport:
    horizon:     str
    n_folds:     int
    mean_auc:    float
    std_auc:     float
    mean_logloss:float
    mean_ic:     float
    sharpe_sim:  float       # simulated long-only quintile strategy Sharpe
    max_drawdown: float
    return_vs_benchmark: float
    folds:       list[FoldResult] = field(default_factory=list)
    passed:      bool = False    # True if mean_auc > 0.55 and mean_ic > 0.03

    def summary(self) -> str:
        status = "PASS" if self.passed else "FAIL"
        return (
            f"[{status}] Horizon={self.horizon}  "
            f"AUC={self.mean_auc:.3f}±{self.std_auc:.3f}  "
            f"LogLoss={self.mean_logloss:.3f}  "
            f"IC={self.mean_ic:.3f}  "
            f"Sharpe={self.sharpe_sim:.2f}  "
            f"Ret-vs-Bench={self.return_vs_benchmark:.3f}  "
            f"MaxDD={self.max_drawdown:.3f}"
        )

    def to_dict(self) -> dict:
        return {
            "horizon": self.horizon,
            "n_folds": self.n_folds,
            "mean_auc": self.mean_auc,
            "std_auc": self.std_auc,
            "mean_logloss": self.mean_logloss,
            "mean_ic": self.mean_ic,
            "sharpe_sim": self.sharpe_sim,
            "max_drawdown": self.max_drawdown,
            "return_vs_benchmark": self.return_vs_benchmark,
            "passed": self.passed,
            "folds": [fold.__dict__ for fold in self.folds],
        }


class WalkForwardValidator:
    """
    Runs walk-forward validation for a given predictive model factory.

    Parameters
    ----------
    n_splits : int
        Number of folds (default from config).
    gap_days : int
        Days between the end of train and start of test (prevents horizon leakage).
    min_train : int
        Minimum samples required in a training fold.
    """

    def __init__(
        self,
        n_splits: int = CV_N_SPLITS,
        gap_days: int = CV_GAP_DAYS,
        min_train: int = MIN_TRAIN_SAMPLES,
    ) -> None:
        self.n_splits  = n_splits
        self.gap_days  = gap_days
        self.min_train = min_train

    def validate(
        self,
        X: np.ndarray,
        y: np.ndarray,
        returns: Optional[np.ndarray],
        benchmark_returns: Optional[np.ndarray],
        model_factory,
        horizon: str = "60d",
    ) -> ValidationReport:
        """
        Parameters
        ----------
        X             : feature matrix, shape (n, p)
        y             : binary labels, shape (n,)
        returns       : forward stock returns aligned with X/y, shape (n,), optional
                        Used to compute IC and simulated Sharpe.
        benchmark_returns : benchmark forward returns aligned with X/y
        model_factory : callable() → a fresh unfitted model instance
        horizon       : label for the report

        Returns
        -------
        ValidationReport
        """
        tscv = TimeSeriesSplit(n_splits=self.n_splits, gap=self.gap_days)
        fold_results: list[FoldResult] = []

        for fold_idx, (train_idx, test_idx) in enumerate(tscv.split(X)):
            if len(train_idx) < self.min_train:
                log.warning("Fold %d: only %d train samples, skipping.", fold_idx, len(train_idx))
                continue

            X_train_raw, X_test_raw = X[train_idx], X[test_idx]
            y_train, y_test = y[train_idx], y[test_idx]

            med, mad = _fit_norm_stats(X_train_raw)
            X_train = _apply_norm_stats(X_train_raw, med, mad)
            X_test = _apply_norm_stats(X_test_raw, med, mad)

            # Reserve last 20% of training set as calibration holdout
            cal_split  = max(1, int(len(X_train) * 0.80))
            X_tr, X_cal = X_train[:cal_split], X_train[cal_split:]
            y_tr, y_cal = y_train[:cal_split], y_train[cal_split:]

            try:
                model = model_factory()
                # For XGBoost: use cal set as eval set for early stopping
                if hasattr(model, "fit") and "X_val" in model.fit.__code__.co_varnames:
                    model.fit(X_tr, y_tr, X_val=X_cal, y_val=y_cal)
                else:
                    model.fit(X_tr, y_tr)

                probs = model.predict_proba(X_test)

                auc     = roc_auc_score(y_test, probs)
                ll      = log_loss(y_test, probs)

                # Information coefficient: correlation of prob rank vs realized return
                ic = np.nan
                strategy_return = np.nan
                benchmark_return = np.nan
                excess_return = np.nan
                if returns is not None:
                    ret_test = returns[test_idx]
                    mask = ~np.isnan(ret_test)
                    if mask.sum() >= 10:
                        ic = float(np.corrcoef(probs[mask], ret_test[mask])[0, 1])

                # Precision of top quintile: are the top-ranked stocks better?
                top_quintile_idx = np.argsort(probs)[-max(1, len(probs) // 5):]
                prec_top = float(y_test[top_quintile_idx].mean()) if len(top_quintile_idx) else np.nan
                if returns is not None and len(top_quintile_idx):
                    ret_top = returns[test_idx][top_quintile_idx]
                    strategy_return = float(np.nanmean(ret_top)) if len(ret_top) else np.nan
                if benchmark_returns is not None and len(top_quintile_idx):
                    bench_top = benchmark_returns[test_idx][top_quintile_idx]
                    benchmark_return = float(np.nanmean(bench_top)) if len(bench_top) else np.nan
                if not np.isnan(strategy_return) and not np.isnan(benchmark_return):
                    excess_return = strategy_return - benchmark_return

                fold_results.append(FoldResult(
                    fold=fold_idx,
                    train_size=len(X_tr),
                    test_size=len(X_test),
                    auc=round(auc, 4),
                    logloss=round(ll, 4),
                    ic=round(float(ic) if not np.isnan(ic) else 0.0, 4),
                    precision_top_quintile=round(prec_top if not np.isnan(prec_top) else 0.5, 4),
                    strategy_return=round(float(strategy_return) if not np.isnan(strategy_return) else 0.0, 4),
                    benchmark_return=round(float(benchmark_return) if not np.isnan(benchmark_return) else 0.0, 4),
                    excess_return=round(float(excess_return) if not np.isnan(excess_return) else 0.0, 4),
                ))
            except Exception as exc:
                log.error("Fold %d failed: %s", fold_idx, exc)

        if not fold_results:
            return ValidationReport(
                horizon=horizon, n_folds=0,
                mean_auc=0.5, std_auc=0.0, mean_logloss=1.0,
                mean_ic=0.0, sharpe_sim=0.0, max_drawdown=0.0, return_vs_benchmark=0.0,
            )

        aucs     = [r.auc     for r in fold_results]
        lls      = [r.logloss for r in fold_results]
        ics      = [r.ic      for r in fold_results]

        mean_auc  = float(np.mean(aucs))
        std_auc   = float(np.std(aucs))
        mean_ll   = float(np.mean(lls))
        mean_ic   = float(np.mean(ics))

        sharpe_sim, max_drawdown, return_vs_benchmark = self._simulate_strategy_stats(fold_results)

        report = ValidationReport(
            horizon=horizon,
            n_folds=len(fold_results),
            mean_auc=round(mean_auc, 4),
            std_auc=round(std_auc, 4),
            mean_logloss=round(mean_ll, 4),
            mean_ic=round(mean_ic, 4),
            sharpe_sim=round(sharpe_sim, 2),
            max_drawdown=round(max_drawdown, 4),
            return_vs_benchmark=round(return_vs_benchmark, 4),
            folds=fold_results,
            passed=(mean_auc > 0.55 and mean_ic > 0.03 and return_vs_benchmark >= 0.0),
        )
        log.info(report.summary())
        return report

    def _simulate_strategy_stats(
        self,
        fold_results: list[FoldResult],
    ) -> tuple[float, float, float]:
        try:
            strategy = np.array([fold.strategy_return for fold in fold_results], dtype=float)
            benchmark = np.array([fold.benchmark_return for fold in fold_results], dtype=float)
            excess = np.array([fold.excess_return for fold in fold_results], dtype=float)
            if len(excess) < 2:
                return 0.0, 0.0, 0.0

            mean = float(np.nanmean(excess))
            std = float(np.nanstd(excess))
            sharpe = float(mean / std * np.sqrt(252 / 60)) if std > 1e-6 else 0.0

            equity_curve = np.cumprod(1.0 + np.nan_to_num(strategy, nan=0.0))
            rolling_max = np.maximum.accumulate(equity_curve)
            drawdowns = equity_curve / rolling_max - 1.0
            max_drawdown = float(np.min(drawdowns)) if len(drawdowns) else 0.0

            strategy_total = float(np.prod(1.0 + np.nan_to_num(strategy, nan=0.0)) - 1.0)
            benchmark_total = float(np.prod(1.0 + np.nan_to_num(benchmark, nan=0.0)) - 1.0)
            return_vs_benchmark = strategy_total - benchmark_total
            return sharpe, max_drawdown, return_vs_benchmark
        except Exception:
            return 0.0, 0.0, 0.0
