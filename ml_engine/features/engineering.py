"""
Feature engineering pipeline.

Given price history, volume, fundamentals, and benchmark prices, this module
computes all quantitative features and applies cross-sectional robust
Z-score normalization.

Design principles:
  - Every feature is computed strictly from data available at time T (no look-ahead).
  - Missing fundamentals are imputed via sector median rather than global median
    to avoid distorting cross-sectional comparisons.
  - Normalization uses robust Z-score (median / MAD × 1.4826) clipped at ±3σ,
    which is resistant to outliers from illiquid or distressed stocks.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field, asdict
from typing import Optional

import numpy as np
import pandas as pd
from scipy.stats import median_abs_deviation

from ..config import (
    FEATURE_DIRECTION, FEATURE_GROUPS, FEATURE_LABELS,
    MOMENTUM_WINDOWS, RISK_VOL_WINDOW, BETA_WINDOW,
    VOLUME_SHORT_WIN, VOLUME_LONG_WIN, ROBUST_ZSCORE_CLIP,
)
from ..data.fetcher import PriceData, Fundamentals

log = logging.getLogger(__name__)

# Ordered list used to build numpy feature vectors
ALL_FEATURES: list[str] = [
    "mom_1m", "mom_3m", "mom_6m", "mom_12_1",
    "earnings_yield", "book_to_market", "fcf_yield",
    "roe", "debt_to_equity", "operating_margin",
    "vol_60d", "max_drawdown_1y", "beta",
    "abnormal_volume", "earnings_gap_1d",
    "spy_trend", "market_vol",
]


@dataclass
class FeatureRow:
    """Single-stock feature snapshot — one row in the model input matrix."""
    # Momentum
    mom_1m:          float = np.nan
    mom_3m:          float = np.nan
    mom_6m:          float = np.nan
    mom_12_1:        float = np.nan
    # Value
    earnings_yield:  float = np.nan
    book_to_market:  float = np.nan
    fcf_yield:       float = np.nan
    # Quality
    roe:             float = np.nan
    debt_to_equity:  float = np.nan
    operating_margin:float = np.nan
    # Risk
    vol_60d:         float = np.nan
    max_drawdown_1y: float = np.nan
    beta:            float = np.nan
    # Flow
    abnormal_volume: float = np.nan
    earnings_gap_1d: float = np.nan
    # Macro
    spy_trend:       float = np.nan
    market_vol:      float = np.nan
    # Metadata (not used as model inputs)
    ticker: str = ""
    date:   str = ""
    completeness: float = 0.0   # fraction of non-NaN features

    def to_array(self) -> np.ndarray:
        return np.array([getattr(self, f) for f in ALL_FEATURES], dtype=np.float64)

    def to_dict(self) -> dict:
        return {f: getattr(self, f) for f in ALL_FEATURES}


# ── Normalization ──────────────────────────────────────────────────────────────

def robust_zscore(series: pd.Series, clip: float = ROBUST_ZSCORE_CLIP) -> pd.Series:
    """
    Robust Z-score: z = (x - median) / (MAD × 1.4826).
    The 1.4826 factor makes it asymptotically consistent with σ for Gaussian data
    while being resistant to outliers.
    """
    med = series.median()
    mad = float(median_abs_deviation(series.dropna(), scale=1.4826))
    if mad < 1e-12:
        return pd.Series(0.0, index=series.index)
    z = (series - med) / mad
    return z.clip(-clip, clip)


def normalize_feature_matrix(df: pd.DataFrame) -> pd.DataFrame:
    """
    Apply robust Z-score column-wise (cross-sectional normalization).
    Non-numeric or constant columns are zeroed, not dropped, so the feature
    vector shape is always stable.
    """
    out = df.copy()
    for col in ALL_FEATURES:
        if col in out.columns:
            out[col] = robust_zscore(out[col])
        else:
            out[col] = 0.0
    return out


# ── Core computations ──────────────────────────────────────────────────────────

def _momentum(prices: pd.Series) -> dict[str, Optional[float]]:
    n = len(prices)
    def pct(lookback: int, to_idx: int = -1) -> Optional[float]:
        if lookback <= 0 or n <= lookback:
            return np.nan
        from_idx = n - lookback
        end = prices.iloc[to_idx]
        start = prices.iloc[from_idx]
        if start <= 0:
            return np.nan
        return float(end / start - 1)

    # MOM_12_1: skip first month to avoid short-term reversal
    mom_12_1 = np.nan
    if n >= MOMENTUM_WINDOWS["mom_12_1"][0]:
        p_252  = prices.iloc[-MOMENTUM_WINDOWS["mom_12_1"][0]]
        p_21   = prices.iloc[-MOMENTUM_WINDOWS["mom_12_1"][1]]
        if p_252 > 0:
            mom_12_1 = float(p_21 / p_252 - 1)

    return {
        "mom_1m":   pct(MOMENTUM_WINDOWS["mom_1m"]),
        "mom_3m":   pct(MOMENTUM_WINDOWS["mom_3m"]),
        "mom_6m":   pct(MOMENTUM_WINDOWS["mom_6m"]),
        "mom_12_1": mom_12_1,
    }


def _risk_features(
    prices: pd.Series,
    returns: pd.Series,
    benchmark_returns: pd.Series,
) -> dict[str, Optional[float]]:
    n = len(returns)

    # Annualized realized volatility over 60 days
    vol_60d = np.nan
    if n >= RISK_VOL_WINDOW:
        vol_60d = float(returns.iloc[-RISK_VOL_WINDOW:].std() * np.sqrt(252))

    # Max drawdown over trailing 252 days (1 year)
    max_dd = np.nan
    trailing = prices.iloc[-252:] if len(prices) >= 252 else prices
    if len(trailing) > 1:
        roll_max = trailing.cummax()
        dd_series = trailing / roll_max - 1
        max_dd = float(dd_series.min())   # negative number

    # Beta vs benchmark over 126-day rolling window
    beta = np.nan
    if n >= BETA_WINDOW:
        stock_ret  = returns.iloc[-BETA_WINDOW:]
        bench_idx  = benchmark_returns.index.intersection(stock_ret.index)
        if len(bench_idx) >= 30:
            sr = stock_ret.reindex(bench_idx).dropna()
            br = benchmark_returns.reindex(bench_idx).dropna()
            common = sr.index.intersection(br.index)
            if len(common) >= 30:
                sr_c = sr.reindex(common)
                br_c = br.reindex(common)
                var_bench = br_c.var()
                if var_bench > 1e-10:
                    beta = float(np.cov(sr_c, br_c)[0, 1] / var_bench)

    return {"vol_60d": vol_60d, "max_drawdown_1y": max_dd, "beta": beta}


def _flow_features(volume: pd.Series, fund: Fundamentals) -> dict[str, Optional[float]]:
    if len(volume) < VOLUME_LONG_WIN:
        return {
            "abnormal_volume": np.nan,
            "earnings_gap_1d": fund.earnings_gap_1d,
        }
    recent_vol = volume.iloc[-VOLUME_SHORT_WIN:].mean()
    avg_vol    = volume.iloc[-VOLUME_LONG_WIN:].mean()
    abnormal   = float(recent_vol / avg_vol) if avg_vol > 0 else np.nan
    return {
        "abnormal_volume": abnormal,
        "earnings_gap_1d": fund.earnings_gap_1d,
    }


def _value_features(fund: Fundamentals, prices: pd.Series) -> dict[str, Optional[float]]:
    last_price = float(prices.iloc[-1]) if len(prices) > 0 else np.nan

    # Earnings yield = trailing EPS / Price  (or 1/PE)
    earnings_yield = np.nan
    if fund.eps_trailing and last_price and last_price > 0:
        earnings_yield = float(fund.eps_trailing / last_price)
    elif fund.trailing_pe and fund.trailing_pe > 0:
        earnings_yield = float(1.0 / fund.trailing_pe)

    # Book-to-market = Book Value per share / Price  (or 1/PtB)
    book_to_market = np.nan
    if fund.book_value and last_price and last_price > 0:
        book_to_market = float(fund.book_value / last_price)
    elif fund.price_to_book and fund.price_to_book > 0:
        book_to_market = float(1.0 / fund.price_to_book)

    # FCF yield
    fcf_yield = np.nan
    if fund.free_cashflow and fund.market_cap and fund.market_cap > 0:
        fcf_yield = float(fund.free_cashflow / fund.market_cap)

    return {
        "earnings_yield": earnings_yield,
        "book_to_market": book_to_market,
        "fcf_yield":      fcf_yield,
    }


def _quality_features(fund: Fundamentals) -> dict[str, Optional[float]]:
    # D/E is reported by Yahoo as a raw ratio; normalize by /100 if very large
    dte = fund.debt_to_equity
    if dte is not None and abs(dte) > 20:
        dte = dte / 100.0   # Yahoo sometimes reports as percentage

    return {
        "roe":             fund.roe,
        "debt_to_equity":  dte,
        "operating_margin":fund.operating_margin,
    }


def _macro_features(benchmark_prices: pd.Series) -> dict[str, Optional[float]]:
    n = len(benchmark_prices)
    spy_trend = np.nan
    market_vol = np.nan

    if n >= 200:
        sma50  = float(benchmark_prices.iloc[-50:].mean())
        sma200 = float(benchmark_prices.iloc[-200:].mean())
        spy_trend = float(sma50 / sma200 - 1) if sma200 > 0 else np.nan

    bench_ret = benchmark_prices.pct_change().dropna()
    if len(bench_ret) >= 20:
        market_vol = float(bench_ret.iloc[-20:].std() * np.sqrt(252))

    return {"spy_trend": spy_trend, "market_vol": market_vol}


def _coalesce_numeric(*values: Optional[float]) -> Optional[float]:
    for value in values:
        if value is None:
            continue
        try:
            numeric = float(value)
        except (TypeError, ValueError):
            continue
        if not np.isnan(numeric):
            return numeric
    return None


def _fundamentals_as_of(
    fundamentals: Fundamentals,
    as_of_date: pd.Timestamp,
    price_at_date: Optional[float] = None,
) -> Fundamentals:
    history = fundamentals.history
    if history is None or history.empty:
        return fundamentals

    eligible = history[history["available_date"] <= as_of_date]
    if eligible.empty:
        return Fundamentals(ticker=fundamentals.ticker, earnings_gap_history=fundamentals.earnings_gap_history)

    snap = eligible.iloc[-1]
    shares_outstanding = _coalesce_numeric(snap.get("shares_outstanding"), fundamentals.shares_outstanding)
    market_cap = _coalesce_numeric(snap.get("market_cap"), fundamentals.market_cap)
    if market_cap is None and price_at_date is not None and shares_outstanding is not None and shares_outstanding > 0:
        market_cap = float(price_at_date * shares_outstanding)

    return Fundamentals(
        ticker=fundamentals.ticker,
        trailing_pe=_coalesce_numeric(snap.get("trailing_pe"), fundamentals.trailing_pe),
        forward_pe=fundamentals.forward_pe,
        peg_ratio=fundamentals.peg_ratio,
        price_to_book=_coalesce_numeric(snap.get("price_to_book"), fundamentals.price_to_book),
        price_to_sales=_coalesce_numeric(snap.get("price_to_sales"), fundamentals.price_to_sales),
        roe=_coalesce_numeric(snap.get("roe"), fundamentals.roe),
        debt_to_equity=_coalesce_numeric(snap.get("debt_to_equity"), fundamentals.debt_to_equity),
        operating_margin=_coalesce_numeric(snap.get("operating_margin"), fundamentals.operating_margin),
        profit_margin=fundamentals.profit_margin,
        revenue_growth=_coalesce_numeric(snap.get("revenue_growth"), fundamentals.revenue_growth),
        earnings_growth=_coalesce_numeric(snap.get("earnings_growth"), fundamentals.earnings_growth),
        free_cashflow=_coalesce_numeric(snap.get("free_cashflow"), fundamentals.free_cashflow),
        market_cap=market_cap,
        shares_outstanding=shares_outstanding,
        eps_trailing=_coalesce_numeric(snap.get("eps_trailing"), fundamentals.eps_trailing),
        book_value=_coalesce_numeric(snap.get("book_value"), fundamentals.book_value),
        earnings_gap_1d=_earnings_gap_as_of(fundamentals, as_of_date),
        history=fundamentals.history,
        earnings_gap_history=fundamentals.earnings_gap_history,
        ok=True,
    )


def _earnings_gap_as_of(fundamentals: Fundamentals, as_of_date: pd.Timestamp, max_age_days: int = 120) -> Optional[float]:
    history = fundamentals.earnings_gap_history
    if history is None or history.empty:
        return fundamentals.earnings_gap_1d

    eligible = history[history.index <= as_of_date]
    if eligible.empty:
        return None

    last_date = eligible.index[-1]
    if (as_of_date - last_date).days > max_age_days:
        return None
    return _coalesce_numeric(eligible.iloc[-1])


# ── Main class ─────────────────────────────────────────────────────────────────

class FeatureEngineer:
    """
    Computes a FeatureRow for a given stock at inference time (current data),
    or builds a historical feature matrix for training.
    """

    def compute_current(
        self,
        ticker: str,
        price_data: PriceData,
        fundamentals: Fundamentals,
        benchmark_data: PriceData,
    ) -> FeatureRow:
        """
        Returns a single FeatureRow representing the current feature state.
        Raw (un-normalized) values are returned here; normalization is applied
        by the ensemble layer using training-set statistics.
        """
        if not price_data.ok or len(price_data.prices) < 63:
            log.warning("Insufficient price data for %s", ticker)
            return FeatureRow(ticker=ticker)

        mom   = _momentum(price_data.prices)
        risk  = _risk_features(price_data.prices, price_data.returns, benchmark_data.returns)
        flow  = _flow_features(price_data.volume, fundamentals)
        value = _value_features(fundamentals, price_data.prices)
        qual  = _quality_features(fundamentals)
        macro = _macro_features(benchmark_data.prices)

        all_vals = {**mom, **risk, **flow, **value, **qual, **macro}

        non_nan = sum(1 for v in all_vals.values() if v is not None and not np.isnan(v))
        completeness = non_nan / len(ALL_FEATURES)

        row = FeatureRow(ticker=ticker, completeness=completeness)
        for feat, val in all_vals.items():
            if hasattr(row, feat):
                setattr(row, feat, float(val) if val is not None else np.nan)

        return row

    def build_training_matrix(
        self,
        price_data: PriceData,
        fundamentals: Fundamentals,
        benchmark_data: PriceData,
        horizon: int,
    ) -> pd.DataFrame:
        """
        Builds a historical feature + target DataFrame for one stock.
        Each row corresponds to one trading day T; features use only data
        available at T; the target uses data strictly after T (no leakage).

        Returns DataFrame with columns = ALL_FEATURES + ['target', 'date', 'ticker'].
        """
        prices  = price_data.prices
        volume  = price_data.volume
        returns = price_data.returns
        bench_p = benchmark_data.prices
        bench_r = benchmark_data.returns

        n_rows = len(prices)
        # We need look-back of 252 days + look-forward of horizon days
        min_idx = 252
        max_idx = n_rows - horizon - 1

        if max_idx < min_idx + 50:
            return pd.DataFrame()

        rows = []
        # Sample every 5 days to reduce correlation and training time
        for i in range(min_idx, max_idx, 5):
            t_prices  = prices.iloc[:i+1]
            t_volume  = volume.iloc[:i+1]
            t_returns = returns.iloc[:i]
            bench_sub = bench_p.iloc[:i+1]
            as_of_date = pd.Timestamp(prices.index[i]).tz_localize(None) if getattr(prices.index[i], "tzinfo", None) else pd.Timestamp(prices.index[i])
            as_of_fundamentals = _fundamentals_as_of(fundamentals, as_of_date, float(prices.iloc[i]))

            # Align benchmark returns with stock
            bench_r_sub = bench_r.reindex(t_returns.index)

            # Features
            mom   = _momentum(t_prices)
            risk  = _risk_features(t_prices, t_returns, bench_r_sub)
            flow  = _flow_features(t_volume, as_of_fundamentals)
            value = _value_features(as_of_fundamentals, t_prices)
            qual  = _quality_features(as_of_fundamentals)
            macro = _macro_features(bench_sub)

            all_f = {**mom, **risk, **flow, **value, **qual, **macro}

            # Target: outperform benchmark over next `horizon` days
            p0      = float(prices.iloc[i])
            p_fwd   = float(prices.iloc[i + horizon])
            stock_ret = (p_fwd / p0 - 1) if p0 > 0 else np.nan

            # align benchmark forward return
            bench_aligned = bench_p.reindex(prices.index)
            b0     = float(bench_aligned.iloc[i]) if i < len(bench_aligned) else np.nan
            b_fwd  = float(bench_aligned.iloc[i + horizon]) if (i + horizon) < len(bench_aligned) else np.nan
            bench_ret = (b_fwd / b0 - 1) if (b0 is not None and b0 > 0 and b_fwd is not None) else np.nan

            if np.isnan(stock_ret) or np.isnan(bench_ret):
                continue

            target = int(stock_ret > bench_ret)

            row = {f: all_f.get(f, np.nan) for f in ALL_FEATURES}
            row["target"] = target
            row["date"]   = prices.index[i]
            row["ticker"] = price_data.ticker
            row["return_fwd"] = stock_ret
            row["benchmark_return_fwd"] = bench_ret
            row["excess_return_fwd"] = stock_ret - bench_ret
            rows.append(row)

        if not rows:
            return pd.DataFrame()

        return pd.DataFrame(rows)
