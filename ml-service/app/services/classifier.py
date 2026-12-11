from dataclasses import dataclass
import math
import os
from pathlib import Path
import re
from typing import Any, Dict, List, Optional, Tuple

from app.services.department_mapper import department_mapper


CATEGORIES = [
    "Garbage and Waste Management",
    "Road Damage and Potholes",
    "Water Supply and Leakage",
    "Drainage and Sewage",
    "Streetlight Problems",
    "Sanitation",
    "Public Infrastructure",
    "Other Civic Issues",
]

CATEGORY_KEYWORDS = {
    "Garbage and Waste Management": [
        "garbage", "trash", "waste", "dumping", "litter", "bin", "dustbin",
        "compactor", "plastic", "debris", "rubbish", "collection", "overflowing",
    ],
    "Road Damage and Potholes": [
        "pothole", "road", "asphalt", "crater", "pavement", "footpath", "sidewalk",
        "crack", "tar", "speedbreaker", "divider", "carriageway", "manhole cover",
    ],
    "Water Supply and Leakage": [
        "water", "leak", "leakage", "pipe", "pipeline", "burst", "supply",
        "tap", "contamination", "pressure", "valve", "drinking",
    ],
    "Drainage and Sewage": [
        "drain", "drainage", "sewage", "sewer", "gutter", "culvert", "flooding",
        "waterlogging", "overflow", "stormwater", "clogged", "blocked drain",
    ],
    "Streetlight Problems": [
        "streetlight", "light", "lamp", "pole", "dark", "flickering", "bulb",
        "led", "wiring", "blackout", "unlit",
    ],
    "Sanitation": [
        "sanitation", "toilet", "urinal", "hygiene", "stench", "foul smell",
        "mosquito", "sweeping", "cleaning", "disinfection",
    ],
    "Public Infrastructure": [
        "park", "bench", "bus stop", "shelter", "bridge", "railing", "signboard",
        "public building", "wall", "fence", "playground", "civic center",
    ],
}

DEPARTMENT_BY_CATEGORY = {
    "Garbage and Waste Management": ("dept_swm", "Solid Waste Management"),
    "Road Damage and Potholes": ("dept_roads", "Roads & Public Works"),
    "Water Supply and Leakage": ("dept_water", "Water Supply Board"),
    "Drainage and Sewage": ("dept_drainage", "Stormwater & Sewerage"),
    "Streetlight Problems": ("dept_elec", "Street Lighting & Electrical"),
    "Sanitation": ("dept_sanitation", "Public Health & Sanitation"),
    "Public Infrastructure": ("dept_infra", "Civic Infrastructure & Parks"),
    "Other Civic Issues": ("dept_general", "General Municipal Grievance Cell"),
}

CRITICAL_TERMS = [
    "live wire", "electrocution", "collapsed", "sinkhole", "hospital",
    "school gate", "raw sewage", "drinking water contamination", "flooding",
    "major burst", "accident", "toxic", "emergency", "fire hazard",
]

HIGH_TERMS = [
    "overflowing", "blocked", "broken", "dark street", "deep pothole",
    "leakage", "days", "main road", "highway", "junction", "foul smell",
]

LOW_TERMS = [
    "minor", "paint", "faded", "trimming", "small crack", "cosmetic",
]


class TrainedModelUnavailableError(RuntimeError):
    def __init__(self, message: str, status_payload: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.code = "TRAINED_MODEL_UNAVAILABLE"
        self.status_payload = status_payload or {}


@dataclass(frozen=True)
class TrainedModelPrediction:
    predicted_category: str
    raw_predicted_category: str
    predicted_subcategory: Optional[str]
    recommended_department_id: str
    recommended_department_name: str
    confidence: Optional[float]
    prediction_source: str
    sub_category_source: str
    sub_category_note: str
    explanation: str


def _candidate_artifact_paths(env_var: str, filename: str) -> List[Path]:
    service_root = Path(__file__).resolve().parents[2]
    repo_root = service_root.parent
    candidates: List[Path] = []
    override = os.environ.get(env_var, "").strip()
    if override:
        candidates.append(Path(override))
    candidates.extend([
        service_root / "models" / filename,
        repo_root / "models" / filename,
    ])
    return candidates


def _resolve_existing_path(candidates: List[Path]) -> Optional[Path]:
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


class TrainedCategoryModelService:
    """Loads saved TF-IDF vectorizer and Logistic Regression model artifacts via joblib."""

    def __init__(self) -> None:
        self.vectorizer: Any = None
        self.model: Any = None
        self.vectorizer_path: Optional[Path] = None
        self.model_path: Optional[Path] = None
        self.load_error: Optional[str] = None
        self.load_artifacts()

    def load_artifacts(self) -> bool:
        self.vectorizer = None
        self.model = None
        self.load_error = None

        vec_candidates = _candidate_artifact_paths("ML_VECTORIZER_PATH", "vectorizer.joblib")
        model_candidates = _candidate_artifact_paths("ML_MODEL_PATH", "category_model.joblib")

        self.vectorizer_path = _resolve_existing_path(vec_candidates)
        self.model_path = _resolve_existing_path(model_candidates)

        missing: List[str] = []
        if not self.vectorizer_path:
            missing.append("models/vectorizer.joblib")
        if not self.model_path:
            missing.append("models/category_model.joblib")

        if missing:
            self.load_error = (
                f"Trained ML artifacts missing ({', '.join(missing)}). "
                "Train the TF-IDF + Logistic Regression pipeline first via src/train_model.py."
            )
            return False

        try:
            import joblib
        except ImportError as exc:
            self.load_error = f"joblib dependency is not installed in Python environment: {exc}"
            return False

        try:
            self.vectorizer = joblib.load(self.vectorizer_path)
            self.model = joblib.load(self.model_path)
        except Exception as exc:
            self.vectorizer = None
            self.model = None
            self.load_error = f"Failed to load saved ML artifacts with joblib: {exc}"
            return False

        if not hasattr(self.vectorizer, "transform"):
            self.vectorizer = None
            self.model = None
            self.load_error = "Loaded vectorizer artifact does not implement .transform()."
            return False

        if not hasattr(self.model, "predict"):
            self.vectorizer = None
            self.model = None
            self.load_error = "Loaded category_model artifact does not implement .predict()."
            return False

        return True

    def is_loaded(self) -> bool:
        return self.vectorizer is not None and self.model is not None

    def get_status(self) -> Dict[str, Any]:
        return {
            "modelLoaded": self.is_loaded(),
            "vectorizerFound": self.vectorizer_path is not None and self.vectorizer_path.is_file(),
            "modelFound": self.model_path is not None and self.model_path.is_file(),
            "vectorizerPath": str(self.vectorizer_path) if self.vectorizer_path else None,
            "modelPath": str(self.model_path) if self.model_path else None,
            "departmentMappingLoaded": department_mapper.csv_path is not None,
            "departmentMappingPath": str(department_mapper.csv_path) if department_mapper.csv_path else None,
            "error": self.load_error,
        }

    def predict_category(self, title: str, description: str) -> TrainedModelPrediction:
        if not self.is_loaded():
            self.load_artifacts()

        if not self.is_loaded():
            raise TrainedModelUnavailableError(
                self.load_error or "Trained TF-IDF + Logistic Regression model is unavailable.",
                self.get_status(),
            )

        complaint_text = f"{title} {description}".strip()
        if not complaint_text:
            raise ValueError("Complaint text cannot be empty for ML classification.")

        features = self.vectorizer.transform([complaint_text])
        raw_prediction = str(self.model.predict(features)[0]).strip()

        confidence: Optional[float] = None
        if hasattr(self.model, "predict_proba"):
            probabilities = self.model.predict_proba(features)[0]
            max_prob = float(max(probabilities))
            confidence = round(max(0.0, min(1.0, max_prob)), 4)

        mapping = department_mapper.map_category(raw_prediction)
        if mapping.suggested_subcategory:
            sub_category_note = (
                f"Subcategory '{mapping.suggested_subcategory}' is mapped from {mapping.mapping_source} "
                "(not independently ML-predicted)."
            )
        else:
            sub_category_note = (
                "No subcategory mapping file entry matched; department routed via canonical municipal category registry."
            )

        conf_text = (
            f" with {round(confidence * 100, 1)}% model probability"
            if confidence is not None
            else ""
        )
        explanation = (
            f"TF-IDF + Logistic Regression model predicted '{mapping.canonical_category}'{conf_text} "
            f"and routed to {mapping.department_name}."
        )

        return TrainedModelPrediction(
            predicted_category=mapping.canonical_category,
            raw_predicted_category=raw_prediction,
            predicted_subcategory=mapping.suggested_subcategory,
            recommended_department_id=mapping.department_id,
            recommended_department_name=mapping.department_name,
            confidence=confidence,
            prediction_source="trained_ml_model",
            sub_category_source=mapping.mapping_source,
            sub_category_note=sub_category_note,
            explanation=explanation,
        )


trained_model_service = TrainedCategoryModelService()


def tokenize(text: str) -> set[str]:
    return set(re.findall(r"[a-z0-9]+", text.lower()))


def classify_complaint(title: str, description: str, user_category: Optional[str] = None) -> Tuple[str, List[str], str]:
    """Legacy heuristic helper retained strictly for offline reference; never used as trained ML output."""
    combined = f"{title} {description}".lower()
    best_cat = "Other Civic Issues"
    best_matches: List[str] = []

    for cat, keywords in CATEGORY_KEYWORDS.items():
        matches = [kw for kw in keywords if kw in combined]
        if len(matches) > len(best_matches):
            best_matches = matches
            best_cat = cat

    if not best_matches and user_category in CATEGORIES:
        best_cat = user_category
        explanation = f"Retained citizen-selected category '{best_cat}' because no distinct domain keywords matched."
    elif best_matches:
        explanation = f"Matched domain keywords ({', '.join(best_matches[:4])}) pointing to {best_cat}."
    else:
        explanation = "Assigned to Other Civic Issues pending manual officer triage."

    return best_cat, best_matches, explanation


def predict_priority(title: str, description: str, category: str) -> Tuple[str, str]:
    """Rule-based operational urgency estimator."""
    combined = f"{title} {description}".lower()
    crit_hits = [t for t in CRITICAL_TERMS if t in combined]
    if crit_hits:
        return "Critical", f"Flagged Critical due to high-hazard terms: {', '.join(crit_hits[:3])}."

    high_hits = [t for t in HIGH_TERMS if t in combined]
    if high_hits or category in ("Water Supply and Leakage", "Drainage and Sewage"):
        reason = (
            f"Elevated to High priority ({', '.join(high_hits[:3])})"
            if high_hits
            else f"Elevated to High priority due to essential utility category ({category})."
        )
        return "High", reason

    low_hits = [t for t in LOW_TERMS if t in combined]
    if low_hits:
        return "Low", f"Estimated Low priority based on minor maintenance indicators ({', '.join(low_hits[:2])})."

    return "Medium", "Assigned standard Medium operational priority."


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def jaccard_similarity(a: str, b: str) -> float:
    ta, tb = tokenize(a), tokenize(b)
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / len(ta | tb)
