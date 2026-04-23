"""
Ensemble layer — combines Logistic Regression, XGBoost, and the Factor Model
into a single final probability using the weighted formula from config.

Final_Score = 0.45 × LR_prob + 0.35 × XGB_prob + 0.20 × FactorScore

Additionally computes:
  - Top-5 driving factors via SHAP (XGB) or coefficient × feature (LR)
  - Confidence level based on signal strength and feature completeness
  - Risk-adjusted score applying the drawdown penalty
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

from ..config import (
    ENSEMBLE_WEIGHTS, FEATURE_LABELS,
    CONFIDENCE_THRESHOLDS, DRAWDOWN_RISK_LAMBDA, MODEL_STABILITY_THRESHOLDS,
)
from ..features.engineering import ALL_FEATURES, FeatureRow
from .factor_model import FactorModel

log = logging.getLogger(__name__)


@dataclass
class PredictionResult:
    ticker:          str
    horizon:         str
    favorability:    int               # 0–100
    outperform_prob: float             # calibrated P(outperform)
    drawdown_risk:   float             # P(drawdown > 10%)
    risk_adjusted:   float             # favorability after drawdown penalty
    confidence:      str               # "high" | "medium" | "low"
    top_factors:     list[str] = field(default_factory=list)
    factor_scores:   dict       = field(default_factory=dict)
    completeness:    float      = 1.0
    factor_only:     bool       = False
    error:           str        = ""


class EnsembleModel:
    """
    Combines all model components.  Designed to work in two modes:
      1. Full mode: LR + XGB + FactorModel (requires trained models)
      2. Factor-only mode: FactorModel fallback (no trained models needed)
    """

    def __init__(
        self,
        lr_model=None,
        xgb_model=None,
        factor_model: Optional[FactorModel] = None,
        normalizer_stats: Optional[dict] = None,
        stability_profile: Optional[dict] = None,
    ) -> None:
        self.lr      = lr_model
        self.xgb     = xgb_model
        self.factor  = factor_model or FactorModel()
        self._norm   = normalizer_stats   # {feature: (median, mad)} from training data
        self._stability = stability_profile or {}

    def _normalize_row(self, raw_row: FeatureRow) -> FeatureRow:
        """
        Normalize a single FeatureRow using training-set statistics.
        Falls back to raw values if no normalizer stats are available
        (acceptable for factor-only mode).
        """
        if not self._norm:
            return raw_row

        normed = FeatureRow(ticker=raw_row.ticker, completeness=raw_row.completeness)
        for feat in ALL_FEATURES:
            raw_val = getattr(raw_row, feat)
            if np.isnan(raw_val) or feat not in self._norm:
                setattr(normed, feat, np.nan)
                continue
            med, mad = self._norm[feat]
            if mad < 1e-12:
                z = 0.0
            else:
                z = float((raw_val - med) / (mad * 1.4826))
            setattr(normed, feat, float(np.clip(z, -3.0, 3.0)))

        return normed

    def predict(
        self,
        raw_features: FeatureRow,
        drawdown_risk: float,
        horizon: str = "60d",
    ) -> PredictionResult:
        normed = self._normalize_row(raw_features)
        factor_scores = self.factor.score(normed)
        s_linear = factor_scores["s_linear"]

        X = normed.to_array().reshape(1, -1)

        # Gather available model probabilities
        probs: dict[str, float] = {"factor": s_linear}
        weights_used: dict[str, float] = {"factor": ENSEMBLE_WEIGHTS["factor"]}

        if self.lr is not None:
            try:
                lr_p = float(self.lr.predict_proba(X)[0])
                probs["logistic"] = lr_p
                weights_used["logistic"] = ENSEMBLE_WEIGHTS["logistic"]
            except Exception as exc:
                log.warning("LR prediction failed: %s", exc)

        if self.xgb is not None:
            try:
                xgb_p = float(self.xgb.predict_proba(X)[0])
                probs["xgboost"] = xgb_p
                weights_used["xgboost"] = ENSEMBLE_WEIGHTS["xgboost"]
            except Exception as exc:
                log.warning("XGBoost prediction failed: %s", exc)

        # Weighted average, re-normalized to sum-of-used-weights
        total_w = sum(weights_used.values())
        final_prob = sum(probs[k] * weights_used[k] for k in probs) / total_w

        favorability = int(round(np.clip(final_prob * 100, 0, 100)))

        # Risk-adjusted score
        penalty = DRAWDOWN_RISK_LAMBDA * drawdown_risk
        risk_adj = float(np.clip(favorability - penalty, 0, 100))

        factor_only_mode = ("logistic" not in probs and "xgboost" not in probs)
        confidence = self._confidence(final_prob, raw_features.completeness)
        if factor_only_mode:
            confidence = "medium" if confidence == "high" else "low"
        top_factors = self._top_factors(normed, X)

        return PredictionResult(
            ticker=raw_features.ticker,
            horizon=horizon,
            favorability=favorability,
            outperform_prob=round(final_prob, 4),
            drawdown_risk=round(drawdown_risk, 4),
            risk_adjusted=round(risk_adj, 1),
            confidence=confidence,
            top_factors=top_factors,
            factor_scores={
                "momentum": round(factor_scores["s_momentum"] * 100),
                "value":    round(factor_scores["s_value"]    * 100),
                "quality":  round(factor_scores["s_quality"]  * 100),
                "risk":     round(factor_scores["s_risk"]     * 100),
                "flow":     round(factor_scores["s_flow"]     * 100),
                "macro":    round(factor_scores["s_macro"]    * 100),
            },
            completeness=round(raw_features.completeness, 2),
            factor_only=factor_only_mode,
        )

    def _confidence(self, prob: float, completeness: float) -> str:
        """Signal strength + data quality + validation stability → confidence tier."""
        # How far is the probability from 0.5?
        strength = abs(prob - 0.5) * 2   # 0 = no signal, 1 = maximum signal

        if completeness < 0.5:
            return "low"

        stability = self._stability_score()
        effective_strength = (strength * 0.65) + (stability * 0.35)

        if effective_strength >= (CONFIDENCE_THRESHOLDS["high"] - 0.5) * 2:
            base = "high"
        elif effective_strength >= (CONFIDENCE_THRESHOLDS["medium"] - 0.5) * 2:
            base = "medium"
        else:
            base = "low"

        # Downgrade by one tier if many features are missing
        if completeness < 0.75 and base == "high":
            return "medium"
        if stability < 0.38 and base != "low":
            return "medium" if base == "high" else "low"
        return base

    def _stability_score(self) -> float:
        """
        Compress validation quality into a 0–1 score.
        If validation artifacts are missing, return a neutral-low value.
        """
        reports = [self._stability.get("logistic"), self._stability.get("xgboost")]
        reports = [r for r in reports if isinstance(r, dict)]
        if not reports:
            return 0.35

        scores = []
        for report in reports:
            auc = float(report.get("mean_auc", 0.5))
            ic = float(report.get("mean_ic", 0.0))
            ret = float(report.get("return_vs_benchmark", 0.0))
            max_dd = float(report.get("max_drawdown", 0.0))

            auc_score = 1.0 if auc >= MODEL_STABILITY_THRESHOLDS["auc_high"] else 0.65 if auc >= MODEL_STABILITY_THRESHOLDS["auc_medium"] else 0.35
            ic_score = 1.0 if ic >= MODEL_STABILITY_THRESHOLDS["ic_high"] else 0.65 if ic >= MODEL_STABILITY_THRESHOLDS["ic_medium"] else 0.35
            ret_score = 1.0 if ret >= MODEL_STABILITY_THRESHOLDS["return_high"] else 0.65 if ret >= MODEL_STABILITY_THRESHOLDS["return_medium"] else 0.35
            dd_score = 1.0 if max_dd >= MODEL_STABILITY_THRESHOLDS["max_drawdown_high"] else 0.65 if max_dd >= MODEL_STABILITY_THRESHOLDS["max_drawdown_medium"] else 0.35

            scores.append(np.mean([auc_score, ic_score, ret_score, dd_score]))

        return float(np.clip(np.mean(scores), 0.0, 1.0))

    def _top_factors(self, normed: FeatureRow, X: np.ndarray) -> list[str]:
        """
        Identify the 5 features with the largest absolute contribution.
        Uses SHAP for XGBoost when available, coefficient × feature for LR,
        and raw normalized feature values for factor-only mode.
        """
        contributions: dict[str, float] = {}

        # Try SHAP first (most accurate)
        if self.xgb is not None and hasattr(self.xgb, "shap_values"):
            shap_vals = self.xgb.shap_values(X)
            if shap_vals is not None:
                for i, feat in enumerate(ALL_FEATURES):
                    contributions[feat] = abs(float(shap_vals[0, i]))

        # Fallback: LR coefficients × normalized feature value
        if not contributions and self.lr is not None:
            coef = getattr(self.lr, "coef_", None)
            if coef is not None:
                feat_vals = normed.to_array()
                for i, feat in enumerate(ALL_FEATURES[:min(len(ALL_FEATURES), len(coef), len(feat_vals))]):
                    fv = feat_vals[i]
                    if not np.isnan(fv):
                        contributions[feat] = abs(float(coef[i] * fv))

        # Fallback: normalized feature magnitude (factor-only mode)
        if not contributions:
            feat_vals = normed.to_array()
            for i, feat in enumerate(ALL_FEATURES):
                fv = feat_vals[i]
                if not np.isnan(fv):
                    contributions[feat] = abs(float(fv))

        top5 = sorted(contributions, key=contributions.get, reverse=True)[:5]  # type: ignore[arg-type]
        return [FEATURE_LABELS.get(f, f) for f in top5]
