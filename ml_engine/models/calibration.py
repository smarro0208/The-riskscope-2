"""
Probability calibration — Platt scaling (sigmoid) and isotonic regression.

Both methods adjust raw model probabilities so that when the model says
P = 0.70, roughly 70% of those predictions are actually correct.

Usage:
  calibrated_lr  = calibrate_model(lr_model,  X_cal, y_cal, method="sigmoid")
  calibrated_xgb = calibrate_model(xgb_model, X_cal, y_cal, method="isotonic")

The returned object has a `predict_proba(X)` method identical to the
uncalibrated models so it is a drop-in replacement.
"""
from __future__ import annotations

import logging
import pickle
from pathlib import Path
from typing import Literal, Union

import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression as _LRCal

log = logging.getLogger(__name__)

CalibrationMethod = Literal["sigmoid", "isotonic"]


class PlattCalibrator:
    """
    Post-hoc Platt scaling: fits a logistic regression (sigmoid) on the
    raw probability outputs of a pre-trained model using a held-out
    calibration set.

    This is equivalent to sklearn's CalibratedClassifierCV(cv='prefit')
    but wrapped so we can easily save/load just the calibration parameters.
    """

    def __init__(self) -> None:
        self._lr: _LRCal | None = None

    def fit(self, raw_probs: np.ndarray, y: np.ndarray) -> "PlattCalibrator":
        """
        raw_probs : shape (n,) — probabilities from uncalibrated model
        y         : shape (n,) — true binary labels
        """
        X = raw_probs.reshape(-1, 1)
        self._lr = _LRCal(C=1.0, solver="lbfgs", max_iter=1000)
        self._lr.fit(X, y)
        return self

    def calibrate(self, raw_probs: np.ndarray) -> np.ndarray:
        if self._lr is None:
            raise RuntimeError("PlattCalibrator not fitted")
        return self._lr.predict_proba(raw_probs.reshape(-1, 1))[:, 1]

    def save(self, path: Path) -> None:
        with open(path, "wb") as f:
            pickle.dump(self._lr, f)

    def load(self, path: Path) -> "PlattCalibrator":
        with open(path, "rb") as f:
            self._lr = pickle.load(f)
        return self


class IsotonicCalibrator:
    """
    Isotonic regression calibration.  More flexible than Platt scaling but
    requires a larger calibration set (≥ 200 samples) to avoid over-fitting.
    """

    def __init__(self) -> None:
        self._iso: IsotonicRegression | None = None

    def fit(self, raw_probs: np.ndarray, y: np.ndarray) -> "IsotonicCalibrator":
        self._iso = IsotonicRegression(out_of_bounds="clip")
        self._iso.fit(raw_probs, y)
        return self

    def calibrate(self, raw_probs: np.ndarray) -> np.ndarray:
        if self._iso is None:
            raise RuntimeError("IsotonicCalibrator not fitted")
        return self._iso.predict(raw_probs)

    def save(self, path: Path) -> None:
        with open(path, "wb") as f:
            pickle.dump(self._iso, f)

    def load(self, path: Path) -> "IsotonicCalibrator":
        with open(path, "rb") as f:
            self._iso = pickle.load(f)
        return self


class CalibratedWrapper:
    """
    Wraps a predictive model + calibrator so the combined object looks
    identical to an uncalibrated model (predict_proba interface).
    """

    def __init__(
        self,
        base_model,
        calibrator: PlattCalibrator | IsotonicCalibrator,
    ) -> None:
        self.base      = base_model
        self.calibrator = calibrator

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        raw = self.base.predict_proba(X)
        return self.calibrator.calibrate(raw)

    @property
    def coef_(self):
        return getattr(self.base, "coef_", None)

    @property
    def feature_importances_(self):
        return getattr(self.base, "feature_importances_", None)

    def shap_values(self, X: np.ndarray):
        if hasattr(self.base, "shap_values"):
            return self.base.shap_values(X)
        return None

    def save(self, path: Path) -> None:
        with open(path, "wb") as f:
            pickle.dump(self, f)

    @staticmethod
    def load(path: Path) -> "CalibratedWrapper":
        with open(path, "rb") as f:
            payload = pickle.load(f)
        if not isinstance(payload, CalibratedWrapper):
            raise TypeError("Artifact is not a CalibratedWrapper")
        return payload


def calibrate_model(
    base_model,
    X_cal: np.ndarray,
    y_cal: np.ndarray,
    method: CalibrationMethod = "sigmoid",
) -> CalibratedWrapper:
    """
    Fit a calibrator on a held-out calibration set and return a
    CalibratedWrapper that applies it transparently.

    Parameters
    ----------
    base_model  : fitted LogisticModel or XGBoostModel
    X_cal       : calibration features, shape (n, p)
    y_cal       : calibration labels, shape (n,)
    method      : "sigmoid" (Platt) or "isotonic"
    """
    raw_probs = base_model.predict_proba(X_cal)

    if method == "isotonic" and len(y_cal) >= 200:
        cal = IsotonicCalibrator().fit(raw_probs, y_cal)
    else:
        if method == "isotonic":
            log.warning(
                "Calibration set too small for isotonic (%d); falling back to sigmoid.",
                len(y_cal),
            )
        cal = PlattCalibrator().fit(raw_probs, y_cal)

    return CalibratedWrapper(base_model, cal)
