from __future__ import annotations

import argparse
import json

from ml_engine import RiskScopeEngine
from ml_engine.config import DEFAULT_HORIZON, HORIZONS


def main() -> None:
    parser = argparse.ArgumentParser(description="Run a single RiskScope ML prediction")
    parser.add_argument("--ticker", required=True, help="Ticker to analyze, e.g. AAPL")
    parser.add_argument("--horizon", default=DEFAULT_HORIZON, choices=list(HORIZONS.keys()))
    args = parser.parse_args()

    engine = RiskScopeEngine().load()
    result = engine.predict(args.ticker.upper().strip(), args.horizon)
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
