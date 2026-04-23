"""
DataFetcher — live data retrieval via yfinance.

Responsibilities:
  - Price history (OHLCV)
  - Fundamental snapshot (PE, PEG, ROE, D/E, margins, FCF)
  - Benchmark (SPY) history fetched once and cached
  - Simple in-process TTL cache so rapid successive calls are free

All timestamps are UTC; prices are adjusted-close.
"""
from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from typing import Optional

import numpy as np
import pandas as pd
import yfinance as yf

from ..config import BENCHMARK_TICKER, HISTORY_YEARS, MIN_HISTORY_DAYS, PRICE_INTERVAL

log = logging.getLogger(__name__)

_CACHE: dict[str, tuple[float, object]] = {}
_CACHE_TTL = 300  # seconds
FUNDAMENTAL_REPORT_LAG_DAYS = 45


def _cache_get(key: str):
    entry = _CACHE.get(key)
    if entry and (time.time() - entry[0]) < _CACHE_TTL:
        return entry[1]
    return None


def _cache_set(key: str, value: object) -> None:
    _CACHE[key] = (time.time(), value)


@dataclass
class PriceData:
    ticker:     str
    prices:     pd.Series          # adjusted close, DatetimeIndex UTC
    volume:     pd.Series          # daily volume
    returns:    pd.Series          # simple daily returns
    ok:         bool = True
    error:      str  = ""


@dataclass
class Fundamentals:
    ticker:           str
    trailing_pe:      Optional[float] = None
    forward_pe:       Optional[float] = None
    peg_ratio:        Optional[float] = None
    price_to_book:    Optional[float] = None
    price_to_sales:   Optional[float] = None
    roe:              Optional[float] = None
    debt_to_equity:   Optional[float] = None
    operating_margin: Optional[float] = None
    profit_margin:    Optional[float] = None
    revenue_growth:   Optional[float] = None
    earnings_growth:  Optional[float] = None
    free_cashflow:    Optional[float] = None
    market_cap:       Optional[float] = None
    shares_outstanding: Optional[float] = None
    eps_trailing:     Optional[float] = None
    book_value:       Optional[float] = None
    earnings_gap_1d:  Optional[float] = None
    history:          Optional[pd.DataFrame] = None
    earnings_gap_history: Optional[pd.Series] = None
    ok:               bool = True
    error:            str  = ""


def _normalize_label(value: object) -> str:
    return "".join(ch for ch in str(value).lower() if ch.isalnum())


def _normalize_statement_frame(frame: Optional[pd.DataFrame]) -> pd.DataFrame:
    if frame is None or frame.empty:
        return pd.DataFrame()
    df = frame.copy()
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    parsed_cols = pd.to_datetime(df.columns, errors="coerce")
    parsed_cols = pd.Index([col.tz_localize(None) if getattr(col, "tzinfo", None) else col for col in parsed_cols])
    valid = ~parsed_cols.isna()
    df = df.loc[:, valid]
    df.columns = parsed_cols[valid]
    df = df.loc[~df.index.duplicated(keep="first")]
    return df.sort_index(axis=1)


def _match_row(frame: pd.DataFrame, candidates: list[str]) -> pd.Series:
    if frame.empty:
        return pd.Series(dtype=float)
    normalized = {_normalize_label(idx): idx for idx in frame.index}
    for candidate in candidates:
        key = _normalize_label(candidate)
        if key in normalized:
            return pd.to_numeric(frame.loc[normalized[key]], errors="coerce").sort_index()
    return pd.Series(dtype=float)


class DataFetcher:
    """
    Thin wrapper around yfinance that enforces caching, validates data
    quality, and returns typed objects instead of raw dicts.
    """

    def __init__(self, benchmark: str = BENCHMARK_TICKER) -> None:
        self.benchmark_ticker = benchmark
        self._benchmark_prices: Optional[PriceData] = None

    # ── Public API ─────────────────────────────────────────────────────────────

    def get_prices(self, ticker: str, years: int = HISTORY_YEARS) -> PriceData:
        cache_key = f"prices:{ticker}:{years}"
        cached = _cache_get(cache_key)
        if cached is not None:
            return cached

        result = self._fetch_prices(ticker, years)
        _cache_set(cache_key, result)
        return result

    def get_fundamentals(self, ticker: str) -> Fundamentals:
        cache_key = f"fund:{ticker}"
        cached = _cache_get(cache_key)
        if cached is not None:
            return cached

        result = self._fetch_fundamentals(ticker)
        _cache_set(cache_key, result)
        return result

    def get_benchmark_prices(self, years: int = HISTORY_YEARS) -> PriceData:
        if self._benchmark_prices is not None:
            return self._benchmark_prices
        data = self.get_prices(self.benchmark_ticker, years)
        self._benchmark_prices = data
        return data

    def get_all(self, ticker: str, years: int = HISTORY_YEARS) -> tuple[PriceData, Fundamentals, PriceData]:
        """Return (stock_prices, fundamentals, benchmark_prices) in one call."""
        prices = self.get_prices(ticker, years)
        fundamentals = self.get_fundamentals(ticker)
        benchmark = self.get_benchmark_prices(years)
        return prices, fundamentals, benchmark

    # ── Internal helpers ───────────────────────────────────────────────────────

    def _fetch_prices(self, ticker: str, years: int) -> PriceData:
        try:
            period = f"{years}y"
            raw = yf.download(
                ticker,
                period=period,
                interval=PRICE_INTERVAL,
                auto_adjust=True,
                progress=False,
                threads=False,
            )
            if raw.empty or len(raw) < MIN_HISTORY_DAYS:
                return PriceData(
                    ticker=ticker,
                    prices=pd.Series(dtype=float),
                    volume=pd.Series(dtype=float),
                    returns=pd.Series(dtype=float),
                    ok=False,
                    error=f"Insufficient history: {len(raw)} rows",
                )

            # yfinance may return MultiIndex columns when a single ticker is passed
            if isinstance(raw.columns, pd.MultiIndex):
                raw.columns = raw.columns.get_level_values(0)

            prices = raw["Close"].dropna()
            volume = raw["Volume"].dropna().reindex(prices.index).fillna(0)
            returns = prices.pct_change().dropna()

            return PriceData(
                ticker=ticker,
                prices=prices,
                volume=volume,
                returns=returns,
                ok=True,
            )
        except Exception as exc:
            log.warning("Price fetch failed for %s: %s", ticker, exc)
            return PriceData(
                ticker=ticker,
                prices=pd.Series(dtype=float),
                volume=pd.Series(dtype=float),
                returns=pd.Series(dtype=float),
                ok=False,
                error=str(exc),
            )

    def _fetch_fundamentals(self, ticker: str) -> Fundamentals:
        try:
            ticker_obj = yf.Ticker(ticker)
            info = ticker_obj.info or {}

            def _safe(key: str, scale: float = 1.0) -> Optional[float]:
                val = info.get(key)
                if val is None or val != val:   # NaN check
                    return None
                try:
                    return float(val) * scale
                except (TypeError, ValueError):
                    return None

            history_df = self._build_fundamental_history(ticker_obj)
            earnings_gap_history = self._fetch_earnings_gap_history(ticker_obj)
            latest_hist = history_df.iloc[-1].to_dict() if history_df is not None and not history_df.empty else {}

            market_cap  = _safe("marketCap") or latest_hist.get("market_cap")
            free_cf     = _safe("freeCashflow") or latest_hist.get("free_cashflow")
            fcf_yield   = (free_cf / market_cap) if (free_cf and market_cap and market_cap > 0) else None
            latest_gap = None
            if earnings_gap_history is not None and not earnings_gap_history.empty:
                latest_gap = float(earnings_gap_history.dropna().iloc[-1]) if not earnings_gap_history.dropna().empty else None

            return Fundamentals(
                ticker=ticker,
                trailing_pe      = _safe("trailingPE") or latest_hist.get("trailing_pe"),
                forward_pe       = _safe("forwardPE"),
                peg_ratio        = _safe("pegRatio"),
                price_to_book    = _safe("priceToBook") or latest_hist.get("price_to_book"),
                price_to_sales   = _safe("priceToSalesTrailing12Months") or latest_hist.get("price_to_sales"),
                roe              = _safe("returnOnEquity") or latest_hist.get("roe"),
                debt_to_equity   = _safe("debtToEquity") or latest_hist.get("debt_to_equity"),
                operating_margin = _safe("operatingMargins") or latest_hist.get("operating_margin"),
                profit_margin    = _safe("profitMargins"),
                revenue_growth   = _safe("revenueGrowth") or latest_hist.get("revenue_growth"),
                earnings_growth  = _safe("earningsGrowth") or latest_hist.get("earnings_growth"),
                free_cashflow    = free_cf,
                market_cap       = market_cap,
                shares_outstanding = _safe("sharesOutstanding") or latest_hist.get("shares_outstanding"),
                eps_trailing     = _safe("trailingEps") or latest_hist.get("eps_trailing"),
                book_value       = _safe("bookValue") or latest_hist.get("book_value"),
                earnings_gap_1d  = latest_gap,
                history          = history_df,
                earnings_gap_history = earnings_gap_history,
                ok=True,
            )
        except Exception as exc:
            log.warning("Fundamentals fetch failed for %s: %s", ticker, exc)
            return Fundamentals(ticker=ticker, ok=False, error=str(exc))

    def _fetch_earnings_gap_history(self, ticker_obj) -> pd.Series:
        """
        Build a dated series of post-earnings gaps using historical earnings dates.
        This lets training use only the most recent known gap as of each date.
        """
        try:
            earnings = ticker_obj.get_earnings_dates(limit=24)
            if earnings is None or earnings.empty:
                return pd.Series(dtype=float)

            past_dates = [
                pd.Timestamp(idx).tz_localize(None) if pd.Timestamp(idx).tzinfo else pd.Timestamp(idx)
                for idx in earnings.index
                if pd.Timestamp(idx).to_pydatetime().timestamp() <= time.time()
            ]
            if not past_dates:
                return pd.Series(dtype=float)

            start = (min(past_dates) - pd.Timedelta(days=10)).strftime("%Y-%m-%d")
            end = (max(past_dates) + pd.Timedelta(days=10)).strftime("%Y-%m-%d")
            history = ticker_obj.history(start=start, end=end, interval="1d", auto_adjust=True)
            if history is None or history.empty or "Close" not in history.columns:
                return pd.Series(dtype=float)

            closes = history["Close"].dropna()
            closes.index = pd.Index([
                idx.tz_localize(None) if getattr(idx, "tzinfo", None) else idx
                for idx in closes.index
            ])
            gaps = {}
            for event_date in sorted(set(past_dates)):
                before = closes[closes.index < event_date]
                after = closes[closes.index >= event_date]
                if before.empty or after.empty:
                    continue
                p_before = float(before.iloc[-1])
                p_after = float(after.iloc[0])
                if p_before <= 0:
                    continue
                gaps[event_date] = float(p_after / p_before - 1.0)
            if not gaps:
                return pd.Series(dtype=float)
            return pd.Series(gaps).sort_index()
        except Exception:
            return pd.Series(dtype=float)

    def _build_fundamental_history(self, ticker_obj) -> pd.DataFrame:
        """
        Approximate point-in-time fundamentals from quarterly financial statements.
        We delay availability by 45 days after fiscal period end to avoid leakage.
        """
        try:
            income = _normalize_statement_frame(ticker_obj.get_income_stmt(freq="quarterly"))
            balance = _normalize_statement_frame(ticker_obj.get_balance_sheet(freq="quarterly"))
            cashflow = _normalize_statement_frame(ticker_obj.get_cashflow(freq="quarterly"))
        except Exception:
            return pd.DataFrame()

        if income.empty and balance.empty and cashflow.empty:
            return pd.DataFrame()

        revenue_q = _match_row(income, ["Total Revenue", "TotalRevenue", "Revenue", "Operating Revenue"])
        operating_income_q = _match_row(income, ["Operating Income", "OperatingIncome", "Operating Income or Loss", "TotalOperatingIncomeAsReported"])
        net_income_q = _match_row(income, ["Net Income", "NetIncome", "Net Income Common Stockholders", "NetIncomeCommonStockholders", "Net Income Including Noncontrolling Interests", "NetIncomeFromContinuingOperationNetMinorityInterest"])
        equity_q = _match_row(balance, ["Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"])
        debt_q = _match_row(balance, ["Total Debt", "Total Debt And Capital Lease Obligation", "Long Term Debt And Capital Lease Obligation"])
        free_cf_q = _match_row(cashflow, ["Free Cash Flow", "FreeCashFlow"])
        shares_stmt = _match_row(income, ["Diluted Average Shares", "DilutedAverageShares", "Basic Average Shares", "BasicAverageShares"])
        if shares_stmt.empty:
            shares_stmt = _match_row(balance, ["Ordinary Shares Number", "OrdinarySharesNumber", "Share Issued", "ShareIssued"])

        if free_cf_q.empty:
            ocf_q = _match_row(cashflow, ["Operating Cash Flow", "Cash Flow From Continuing Operating Activities", "OperatingCashFlow"])
            capex_q = _match_row(cashflow, ["Capital Expenditure", "Capital Expenditures", "CapitalExpenditure"])
            if not ocf_q.empty and not capex_q.empty:
                common = ocf_q.index.intersection(capex_q.index)
                free_cf_q = ocf_q.reindex(common) + capex_q.reindex(common)

        report_dates = sorted(set(revenue_q.index) | set(net_income_q.index) | set(equity_q.index) | set(free_cf_q.index))
        if not report_dates:
            return pd.DataFrame()

        shares_history = pd.Series(dtype=float)
        try:
            shares_history = ticker_obj.get_shares_full(
                start=(min(report_dates) - pd.Timedelta(days=120)).strftime("%Y-%m-%d"),
                end=None,
            )
            if shares_history is None:
                shares_history = pd.Series(dtype=float)
            else:
                shares_history = pd.to_numeric(shares_history, errors="coerce").dropna()
                shares_history.index = pd.Index([
                    idx.tz_localize(None) if getattr(idx, "tzinfo", None) else idx
                    for idx in shares_history.index
                ])
                shares_history = shares_history.sort_index()
        except Exception:
            shares_history = pd.Series(dtype=float)

        close_history = pd.Series(dtype=float)
        try:
            price_history = ticker_obj.history(
                start=(min(report_dates) - pd.Timedelta(days=120)).strftime("%Y-%m-%d"),
                end=None,
                interval="1d",
                auto_adjust=True,
            )
            if price_history is not None and not price_history.empty and "Close" in price_history.columns:
                close_history = price_history["Close"].dropna()
                close_history.index = pd.Index([
                    idx.tz_localize(None) if getattr(idx, "tzinfo", None) else idx
                    for idx in close_history.index
                ])
                close_history = close_history.sort_index()
        except Exception:
            close_history = pd.Series(dtype=float)

        def trailing_sum(series: pd.Series, asof_date: pd.Timestamp) -> Optional[float]:
            if series.empty:
                return None
            window = series[series.index <= asof_date].tail(4)
            if len(window) < 2:
                return None
            return float(window.sum(min_count=2))

        def trailing_growth(series: pd.Series, asof_date: pd.Timestamp) -> Optional[float]:
            if series.empty:
                return None
            window = series[series.index <= asof_date]
            if len(window) < 8:
                return None
            current = float(window.tail(4).sum(min_count=2))
            previous = float(window.iloc[-8:-4].sum(min_count=2))
            if previous == 0 or np.isnan(previous):
                return None
            return float(current / previous - 1.0)

        rows = []
        for report_date in report_dates:
            available_date = report_date + pd.Timedelta(days=FUNDAMENTAL_REPORT_LAG_DAYS)
            shares_out = None
            shares_stmt_slice = shares_stmt[shares_stmt.index <= report_date] if not shares_stmt.empty else pd.Series(dtype=float)
            if not shares_stmt_slice.empty:
                shares_out = float(shares_stmt_slice.iloc[-1])
            if not shares_history.empty:
                shares_slice = shares_history[shares_history.index <= available_date]
                if not shares_slice.empty and shares_out is None:
                    shares_out = float(shares_slice.iloc[-1])

            close_px = None
            if not close_history.empty:
                close_slice = close_history[close_history.index <= available_date]
                if not close_slice.empty:
                    close_px = float(close_slice.iloc[-1])

            equity = float(equity_q[equity_q.index <= report_date].iloc[-1]) if not equity_q[equity_q.index <= report_date].empty else None
            total_debt = float(debt_q[debt_q.index <= report_date].iloc[-1]) if not debt_q[debt_q.index <= report_date].empty else None
            ttm_net_income = trailing_sum(net_income_q, report_date)
            ttm_revenue = trailing_sum(revenue_q, report_date)
            ttm_operating_income = trailing_sum(operating_income_q, report_date)
            ttm_free_cf = trailing_sum(free_cf_q, report_date)

            eps_trailing = (ttm_net_income / shares_out) if (ttm_net_income is not None and shares_out and shares_out > 0) else None
            book_value = (equity / shares_out) if (equity is not None and shares_out and shares_out > 0) else None
            sales_per_share = (ttm_revenue / shares_out) if (ttm_revenue is not None and shares_out and shares_out > 0) else None
            market_cap = (close_px * shares_out) if (close_px is not None and shares_out and shares_out > 0) else None
            trailing_pe = (close_px / eps_trailing) if (close_px is not None and eps_trailing and eps_trailing > 0) else None
            price_to_book = (close_px / book_value) if (close_px is not None and book_value and book_value > 0) else None
            price_to_sales = (close_px / sales_per_share) if (close_px is not None and sales_per_share and sales_per_share > 0) else None
            roe = (ttm_net_income / equity) if (ttm_net_income is not None and equity not in (None, 0)) else None
            debt_to_equity = (total_debt / equity) if (total_debt is not None and equity not in (None, 0)) else None
            operating_margin = (ttm_operating_income / ttm_revenue) if (ttm_operating_income is not None and ttm_revenue not in (None, 0)) else None
            revenue_growth = trailing_growth(revenue_q, report_date)
            earnings_growth = trailing_growth(net_income_q, report_date)

            rows.append({
                "report_date": report_date,
                "available_date": available_date,
                "shares_outstanding": shares_out,
                "market_cap": market_cap,
                "free_cashflow": ttm_free_cf,
                "eps_trailing": eps_trailing,
                "book_value": book_value,
                "trailing_pe": trailing_pe,
                "price_to_book": price_to_book,
                "price_to_sales": price_to_sales,
                "roe": roe,
                "debt_to_equity": debt_to_equity,
                "operating_margin": operating_margin,
                "revenue_growth": revenue_growth,
                "earnings_growth": earnings_growth,
            })

        history = pd.DataFrame(rows)
        if history.empty:
            return history
        return history.sort_values("available_date").reset_index(drop=True)

    def get_batch_prices(self, tickers: list[str], years: int = HISTORY_YEARS) -> dict[str, PriceData]:
        """Fetch multiple tickers at once using yfinance batch download."""
        try:
            raw = yf.download(
                tickers,
                period=f"{years}y",
                interval=PRICE_INTERVAL,
                auto_adjust=True,
                progress=False,
                group_by="ticker",
                threads=True,
            )
        except Exception as exc:
            log.warning("Batch download failed: %s", exc)
            return {t: self.get_prices(t, years) for t in tickers}

        results: dict[str, PriceData] = {}
        for ticker in tickers:
            try:
                if isinstance(raw.columns, pd.MultiIndex):
                    sub = raw[ticker].dropna(how="all")
                else:
                    sub = raw.dropna(how="all")

                if sub.empty or len(sub) < MIN_HISTORY_DAYS:
                    results[ticker] = PriceData(
                        ticker=ticker,
                        prices=pd.Series(dtype=float),
                        volume=pd.Series(dtype=float),
                        returns=pd.Series(dtype=float),
                        ok=False,
                        error="Insufficient history",
                    )
                    continue

                prices  = sub["Close"].dropna()
                volume  = sub["Volume"].dropna().reindex(prices.index).fillna(0)
                returns = prices.pct_change().dropna()
                results[ticker] = PriceData(ticker=ticker, prices=prices, volume=volume, returns=returns, ok=True)
            except Exception as exc:
                results[ticker] = PriceData(
                    ticker=ticker,
                    prices=pd.Series(dtype=float),
                    volume=pd.Series(dtype=float),
                    returns=pd.Series(dtype=float),
                    ok=False,
                    error=str(exc),
                )

        return results
