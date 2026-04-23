# RiskScope ML Engine

Motor cuantitativo modular para estimar:

- probabilidad de outperform vs benchmark en `20d`, `60d` y `120d`
- `Favorability Score` de `0–100`
- probabilidad de `drawdown > 10%`
- nivel de confianza del modelo
- top factores explicativos

## Arquitectura

1. `data/fetcher.py`
   - descarga precios, benchmark y fundamentales en vivo con `yfinance`
   - calcula también el `earnings gap` más reciente cuando Yahoo lo permite

2. `features/engineering.py`
   - construye momentum, value, quality, risk, flow y macro features
   - usa normalización robusta `median + MAD`
   - genera dataset histórico sin leakage

3. `models/factor_model.py`
   - score interpretable por factores
   - produce `S_momentum`, `S_value`, `S_quality`, `S_risk`, `S_flow`, `S_macro`

4. `models/predictive.py`
   - `Logistic Regression` con `elastic net`
   - `XGBoostClassifier`

5. `models/calibration.py`
   - calibración con `Platt scaling` o `isotonic regression`

6. `models/ensemble.py`
   - combina probabilidades calibradas + factor model
   - calcula favorability, risk-adjusted score, confidence y top factors

7. `risk/drawdown.py`
   - estima `P(drawdown > 10%)`

8. `validation/walk_forward.py`
   - `TimeSeriesSplit`
   - walk-forward validation
   - `ROC AUC`, `Log Loss`, `IC`, `Sharpe`, `Max Drawdown`, `Return vs benchmark`

9. `engine.py`
   - punto de entrada para inferencia
   - carga modelos entrenados y devuelve JSON listo para la app

10. `train.py`
   - pipeline offline de entrenamiento y guardado de artefactos

## Flujo

`live data -> features -> robust normalization -> factor model -> LR/XGBoost -> calibration -> ensemble -> risk adjustment -> JSON`

## Ejemplo rápido

```bash
python -m ml_engine.train --horizons 20d 60d 120d --tickers AAPL MSFT NVDA AMZN META
python ml_engine/example_usage.py --ticker AAPL --horizon 60d
```

## Microservicio

```bash
pip install -r requirements-ml.txt
uvicorn serve:app --host 0.0.0.0 --port 8000
```

Endpoints:

- `GET /health`
- `POST /predict`
- `POST /predict/batch`
