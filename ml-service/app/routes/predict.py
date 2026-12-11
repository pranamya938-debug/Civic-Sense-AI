from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from typing import List, Optional

from app.services.classifier import (
    TrainedModelUnavailableError,
    haversine_meters,
    jaccard_similarity,
    predict_priority,
    trained_model_service,
)

router = APIRouter(prefix="/predict", tags=["ML Predictions"])


class ComplaintInput(BaseModel):
    title: str
    description: str
    category: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None


class ExistingComplaint(BaseModel):
    id: str
    title: str
    description: str
    category: str
    status: str
    latitude: float
    longitude: float
    createdAt: str


class DuplicateRequest(BaseModel):
    title: str
    description: str
    category: str
    latitude: float
    longitude: float
    existingComplaints: List[ExistingComplaint] = []


def _unavailable_response(exc: TrainedModelUnavailableError) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        content={
            "error": str(exc),
            "code": exc.code,
            "predictionSource": "unavailable",
            "modelSource": "python-fastapi-ml-service",
            **exc.status_payload,
        },
    )


@router.post("/classify")
def classify_endpoint(payload: ComplaintInput):
    try:
        result = trained_model_service.predict_category(payload.title, payload.description)
    except TrainedModelUnavailableError as exc:
        return _unavailable_response(exc)

    return {
        "predictedCategory": result.predicted_category,
        "rawPredictedCategory": result.raw_predicted_category,
        "predictedSubCategory": result.predicted_subcategory,
        "recommendedDepartmentId": result.recommended_department_id,
        "recommendedDepartmentName": result.recommended_department_name,
        "confidence": result.confidence,
        "predictionSource": result.prediction_source,
        "subCategorySource": result.sub_category_source,
        "subCategoryNote": result.sub_category_note,
        "matchedKeywords": [],
        "explanation": result.explanation,
        "modelSource": "python-fastapi-ml-service",
        "modelLabel": "TF-IDF + Logistic Regression (Trained ML Model)",
    }


@router.post("/priority")
def priority_endpoint(payload: ComplaintInput):
    try:
        result = trained_model_service.predict_category(payload.title, payload.description)
    except TrainedModelUnavailableError as exc:
        return _unavailable_response(exc)

    priority, explanation = predict_priority(payload.title, payload.description, result.predicted_category)
    return {
        "predictedCategory": result.predicted_category,
        "predictedPriority": priority,
        "confidence": result.confidence,
        "predictionSource": result.prediction_source,
        "explanation": explanation,
        "modelSource": "python-fastapi-ml-service",
    }


@router.post("/route")
def route_endpoint(payload: ComplaintInput):
    try:
        result = trained_model_service.predict_category(payload.title, payload.description)
    except TrainedModelUnavailableError as exc:
        return _unavailable_response(exc)

    return {
        "predictedCategory": result.predicted_category,
        "category": result.predicted_category,
        "predictedSubCategory": result.predicted_subcategory,
        "recommendedDepartmentId": result.recommended_department_id,
        "recommendedDepartmentName": result.recommended_department_name,
        "confidence": result.confidence,
        "predictionSource": result.prediction_source,
        "subCategorySource": result.sub_category_source,
        "subCategoryNote": result.sub_category_note,
        "modelSource": "python-fastapi-ml-service",
    }


@router.post("/duplicate-check")
def duplicate_check_endpoint(payload: DuplicateRequest):
    candidates = []
    source_text = f"{payload.title} {payload.description}"
    for item in payload.existingComplaints:
        dist = haversine_meters(payload.latitude, payload.longitude, item.latitude, item.longitude)
        sim = jaccard_similarity(source_text, f"{item.title} {item.description}")
        same_category = item.category == payload.category
        if (dist <= 350 and same_category) or (dist <= 600 and sim >= 0.28) or sim >= 0.45:
            candidates.append({
                "complaintId": item.id,
                "title": item.title,
                "category": item.category,
                "status": item.status,
                "distanceMeters": round(dist),
                "textSimilarityScore": round(sim, 2),
                "reason": f"{round(dist)}m away · {item.category} · lexical overlap {round(sim * 100)}%",
                "createdAt": item.createdAt,
            })
    return {"candidates": candidates[:5], "modelSource": "python-fastapi-ml-service"}


@router.post("/analyze")
def analyze_endpoint(payload: ComplaintInput):
    try:
        result = trained_model_service.predict_category(payload.title, payload.description)
    except TrainedModelUnavailableError as exc:
        return _unavailable_response(exc)

    priority, pri_exp = predict_priority(payload.title, payload.description, result.predicted_category)
    return {
        "predictedCategory": result.predicted_category,
        "rawPredictedCategory": result.raw_predicted_category,
        "predictedSubCategory": result.predicted_subcategory,
        "predictedPriority": priority,
        "recommendedDepartmentId": result.recommended_department_id,
        "recommendedDepartmentName": result.recommended_department_name,
        "confidence": result.confidence,
        "predictionSource": result.prediction_source,
        "subCategorySource": result.sub_category_source,
        "subCategoryNote": result.sub_category_note,
        "matchedKeywords": [],
        "explanation": f"{result.explanation} {pri_exp}",
        "modelSource": "python-fastapi-ml-service",
        "modelLabel": "TF-IDF + Logistic Regression (Trained ML Model)",
    }
