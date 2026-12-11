from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.routes.predict import router as predict_router
from app.services.classifier import trained_model_service

app = FastAPI(
    title="CivicSense AI — ML Microservice",
    description="Python FastAPI service for TF-IDF + Logistic Regression complaint classification, department mapping, urgency estimation, and duplicate detection.",
    version="1.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(predict_router)


@app.get("/health")
def health():
    artifact_status = trained_model_service.get_status()
    return {
        "status": "ok" if artifact_status["modelLoaded"] else "degraded",
        "service": "civicsense-ml-service",
        **artifact_status,
    }
