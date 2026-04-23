"""
Linear Factor Model — interpretable sub-score layer.

Converts raw (un-normalized) features into five thematic sub-scores
and a single composite S_linear score ∈ [0, 1].

Sub-scores are computed as the mean of their constituent features after
direction adjustment and sigmoid squashing, so each sub-score is already
on [0, 1].  The composite score is a weighted average with weights from
config.FACTOR_WEIGHTS.

This layer runs even without a trained ML model, making it a reliable
fallback and also an interpretable baseline.
"""
from __future__ import annotations

import numpy as np

from ..config import FACTOR_WEIGHTS, FEATURE_DIRECTION, FEATURE_GROUPS
from ..features.engineering import FeatureRow, ALL_FEATURES


def _sigmoid(x: float) -> float:
    return 1.0 / (1.0 + np.exp(-float(x)))


class FactorModel:
    """
    Stateless linear factor scorer.  No training needed — operates purely
    on normalized feature values and known sign conventions.
    """

    def score(self, features: FeatureRow) -> dict:
        """
        Parameters
        ----------
        features : FeatureRow
            Normalized (robust Z-score) feature values.

        Returns
        -------
        dict with keys:
          s_momentum, s_value, s_quality, s_risk, s_flow, s_macro, s_linear
          (all in [0, 1])
        """
        normed = features.to_dict()
        sub_scores: dict[str, float] = {}

        for group, feat_list in FEATURE_GROUPS.items():
            vals = []
            for feat in feat_list:
                raw = normed.get(feat, np.nan)
                if raw is None or np.isnan(raw):
                    continue
                direction = FEATURE_DIRECTION.get(feat, 1)
                vals.append(raw * direction)

            if not vals:
                sub_scores[group] = 0.5   # neutral when no data
            else:
                mean_z = float(np.mean(vals))
                sub_scores[group] = _sigmoid(mean_z)

        # Weighted composite
        s_linear = 0.0
        total_w  = 0.0
        for group, weight in FACTOR_WEIGHTS.items():
            if group in sub_scores:
                s_linear += weight * sub_scores[group]
                total_w  += weight

        if total_w < 0.01:
            s_linear = 0.5
        else:
            s_linear /= total_w

        return {
            "s_momentum": sub_scores.get("momentum", 0.5),
            "s_value":    sub_scores.get("value",    0.5),
            "s_quality":  sub_scores.get("quality",  0.5),
            "s_risk":     sub_scores.get("risk",     0.5),
            "s_flow":     sub_scores.get("flow",     0.5),
            "s_macro":    sub_scores.get("macro",    0.5),
            "s_linear":   float(s_linear),
        }

    def score_array(self, feature_array: np.ndarray) -> float:
        """
        Score from a numpy feature vector (used during ensemble combining).
        feature_array must align with ALL_FEATURES order.
        """
        row = FeatureRow()
        for i, feat in enumerate(ALL_FEATURES):
            val = feature_array[i]
            setattr(row, feat, float(val) if not np.isnan(val) else np.nan)
        return self.score(row)["s_linear"]
