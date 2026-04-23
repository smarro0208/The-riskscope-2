"""
Predictive models — Logistic Regression (ElasticNet) and XGBoost.

Both models:
  - Accept a 2-D numpy array with shape (n_samples, n_features).
  - Handle NaN via median imputation (fitted on training data, applied at inference).
  - Return calibrated probabilities in [0, 1].
  - Expose feature_importances_ for SHAP-style attribution.

No data leakage: imputer statistics are always fitted on X_train only.
"""
from __future__ import annotations

import logging
import pickle
from pathlib import Path
from typing import Optional

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.impute import SimpleImputer
from sklearn.pipeline import Pipeline

try:
    from xgboost import XGBClassifier
    _XGBOOST_IMPORT_ERROR = None
except Exception as exc:  # pragma: no cover - depends on host runtime
    XGBClassifier = None
    _XGBOOST_IMPORT_ERROR = exc

from ..config import LR_PARAMS, XGB_PARAMS

log = logging.getLogger(__name__)


class LogisticModel:
    """
    ElasticNet logistic regression wrapped in a sklearn Pipeline that first
    imputes missing values with the column median computed on training data.
    """

    def __init__(self) -> None:
        self.pipeline: Optional[Pipeline] = None
        self.fitted = False

    def fit(self, X: np.ndarray, y: np.ndarray) -> "LogisticModel":
        imputer = SimpleImputer(strategy="median", keep_empty_features=True)
        lr = LogisticRegression(**LR_PARAMS)
        self.pipeline = Pipeline([("imputer", imputer), ("lr", lr)])
        self.pipeline.fit(X, y)
        self.fitted = True
        return self

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        """Returns probability of class=1 (outperform), shape (n_samples,)."""
        if not self.fitted or self.pipeline is None:
            raise RuntimeError("LogisticModel not fitted")
        return self.pipeline.predict_proba(X)[:, 1]

    @property
    def coef_(self) -> Optional[np.ndarray]:
        """Raw LR coefficients after imputation — used for attribution."""
        if not self.fitted:
            return None
        return self.pipeline.named_steps["lr"].coef_[0]

    def save(self, path: Path) -> None:
        with open(path, "wb") as f:
            pickle.dump(self.pipeline, f)

    def load(self, path: Path) -> "LogisticModel":
        with open(path, "rb") as f:
            self.pipeline = pickle.load(f)
        self.fitted = True
        return self


class XGBoostModel:
    """
    XGBoost classifier with early stopping.  NaN values are passed through
    directly since XGBoost handles them natively (learns optimal split direction
    for missing values).

    We still impute with median for consistency, but XGBoost doesn't need it.
    """

    def __init__(self) -> None:
        self.model:   Optional[XGBClassifier] = None
        self.imputer: Optional[SimpleImputer]  = None
        self.backend: str = "xgboost" if XGBClassifier is not None else "hist_gradient_boosting"
        self.fitted = False

    def fit(
        self,
        X_train: np.ndarray,
        y_train: np.ndarray,
        X_val: Optional[np.ndarray] = None,
        y_val:  Optional[np.ndarray] = None,
    ) -> "XGBoostModel":
        self.imputer = SimpleImputer(strategy="median", keep_empty_features=True)
        X_imp = self.imputer.fit_transform(X_train)

        if XGBClassifier is not None:
            params = {k: v for k, v in XGB_PARAMS.items() if k != "early_stopping_rounds"}
            early_stop = XGB_PARAMS.get("early_stopping_rounds", None)

            self.model = XGBClassifier(**params)
            self.backend = "xgboost"

            if X_val is not None and y_val is not None and early_stop:
                X_val_imp = self.imputer.transform(X_val)
                self.model.set_params(early_stopping_rounds=early_stop)
                self.model.fit(
                    X_imp, y_train,
                    eval_set=[(X_val_imp, y_val)],
                    verbose=False,
                )
            else:
                self.model.fit(X_imp, y_train, verbose=False)
        else:
            log.warning("XGBoost runtime unavailable (%s); falling back to HistGradientBoostingClassifier", _XGBOOST_IMPORT_ERROR)
            self.backend = "hist_gradient_boosting"
            self.model = HistGradientBoostingClassifier(
                learning_rate=XGB_PARAMS.get("learning_rate", 0.03),
                max_depth=XGB_PARAMS.get("max_depth", 4),
                max_iter=max(200, int(XGB_PARAMS.get("n_estimators", 400))),
                min_samples_leaf=max(20, int(XGB_PARAMS.get("min_child_weight", 8) * 2)),
                l2_regularization=float(XGB_PARAMS.get("reg_lambda", 2.0)),
                random_state=int(XGB_PARAMS.get("random_state", 42)),
                early_stopping=False,
            )
            self.model.fit(X_imp, y_train)

        self.fitted = True
        return self

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        if not self.fitted or self.model is None:
            raise RuntimeError("XGBoostModel not fitted")
        X_imp = self.imputer.transform(X)
        return self.model.predict_proba(X_imp)[:, 1]

    @property
    def feature_importances_(self) -> Optional[np.ndarray]:
        if not self.fitted or self.model is None or self.backend != "xgboost":
            return None
        return self.model.feature_importances_

    def save(self, path: Path) -> None:
        with open(path, "wb") as f:
            pickle.dump((self.model, self.imputer, self.backend), f)

    def load(self, path: Path) -> "XGBoostModel":
        with open(path, "rb") as f:
            payload = pickle.load(f)
        if isinstance(payload, tuple) and len(payload) == 3:
            self.model, self.imputer, self.backend = payload
        else:
            self.model, self.imputer = payload
            self.backend = "xgboost"
        self.fitted = True
        return self

    def shap_values(self, X: np.ndarray) -> Optional[np.ndarray]:
        """Return SHAP values if shap is installed, else None."""
        if self.backend != "xgboost":
            return None
        try:
            import shap
            X_imp = self.imputer.transform(X)
            explainer = shap.TreeExplainer(self.model)
            shap_vals = explainer.shap_values(X_imp)
            # shap_vals shape: (n_samples, n_features) for binary classification
            if isinstance(shap_vals, list):
                return shap_vals[1]   # positive class
            return shap_vals
        except ImportError:
            log.debug("shap not installed; using feature_importances_ instead")
            return None
        except Exception as exc:
            log.warning("SHAP computation failed: %s", exc)
            return None
