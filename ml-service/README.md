# CivicSense AI — Python FastAPI ML Service

This standalone microservice executes trained TF-IDF + Logistic Regression civic complaint classification (`models/vectorizer.joblib` and `models/category_model.joblib`), department/subcategory mapping (`category_department_mapping.csv` + `department_mapper.py`), rule-based urgency estimation, and spatial-lexical duplicate detection.

## Required Trained Model Artifacts

Place your trained artifacts from `src/train_model.py` (`data/processed/complaints_for_training.csv`) in either `ml-service/models/` or the repository root `models/`:

- `models/vectorizer.joblib` — fitted `TfidfVectorizer`
- `models/category_model.joblib` — trained `LogisticRegression` (with `predict_proba` support for real model confidence)
- `category_department_mapping.csv` *(optional)* — maps predicted categories to `department_id`, `department_name`, and `subcategory`

Environment variable overrides (optional):
- `ML_VECTORIZER_PATH`
- `ML_MODEL_PATH`
- `CATEGORY_DEPARTMENT_MAPPING_PATH`

If `vectorizer.joblib` or `category_model.joblib` is missing or invalid, prediction endpoints intentionally return HTTP `503` (`TRAINED_MODEL_UNAVAILABLE`) rather than substituting keyword rules.

## Local Setup

```bash
cd ml-service
python -m venv .venv
source .venv/bin/activate  # On Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

## Connecting to Node.js Backend

- **Local development**: Set `ML_SERVICE_URL=http://localhost:8000` in your root `.env` when both servers run on the same machine.
- **Hosted / AI Studio preview**: A cloud-hosted Express backend cannot reach `http://localhost:8000` on your personal laptop. Deploy `ml-service/` (together with `models/vectorizer.joblib`, `models/category_model.joblib`, and `category_department_mapping.csv`) to an accessible HTTPS service (e.g., Cloud Run, Railway, Render) and set `ML_SERVICE_URL` to that public URL.
- When `ML_SERVICE_URL` is configured and its trained `.joblib` artifacts are loaded, predictions carry `predictionSource: "trained_ml_model"` and `modelSource: "python-fastapi-ml-service"`.
- When `ML_SERVICE_URL` is unset or offline/untrained, the Node.js backend falls back cleanly to `predictionSource: "baseline_heuristic"` (`confidence: null`).
