import csv
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Optional, Tuple


CANONICAL_DEPARTMENTS: Dict[str, Tuple[str, str]] = {
    "Garbage and Waste Management": ("dept_swm", "Solid Waste Management"),
    "Road Damage and Potholes": ("dept_roads", "Roads & Public Works"),
    "Water Supply and Leakage": ("dept_water", "Water Supply Board"),
    "Drainage and Sewage": ("dept_drainage", "Stormwater & Sewerage"),
    "Streetlight Problems": ("dept_elec", "Street Lighting & Electrical"),
    "Sanitation": ("dept_sanitation", "Public Health & Sanitation"),
    "Public Infrastructure": ("dept_infra", "Civic Infrastructure & Parks"),
    "Other Civic Issues": ("dept_general", "General Municipal Grievance Cell"),
}

CATEGORY_ALIASES: Dict[str, str] = {
    "garbage and waste management": "Garbage and Waste Management",
    "garbage": "Garbage and Waste Management",
    "solid waste": "Garbage and Waste Management",
    "waste management": "Garbage and Waste Management",
    "road damage and potholes": "Road Damage and Potholes",
    "roads and potholes": "Road Damage and Potholes",
    "pothole": "Road Damage and Potholes",
    "potholes": "Road Damage and Potholes",
    "road damage": "Road Damage and Potholes",
    "water supply and leakage": "Water Supply and Leakage",
    "water supply": "Water Supply and Leakage",
    "water leakage": "Water Supply and Leakage",
    "drainage and sewage": "Drainage and Sewage",
    "drainage": "Drainage and Sewage",
    "sewage": "Drainage and Sewage",
    "streetlight problems": "Streetlight Problems",
    "streetlight": "Streetlight Problems",
    "streetlights": "Streetlight Problems",
    "street lighting": "Streetlight Problems",
    "sanitation": "Sanitation",
    "public sanitation": "Sanitation",
    "public infrastructure": "Public Infrastructure",
    "infrastructure": "Public Infrastructure",
    "other civic issues": "Other Civic Issues",
    "other": "Other Civic Issues",
}


@dataclass(frozen=True)
class DepartmentMappingResult:
    canonical_category: str
    department_id: str
    department_name: str
    suggested_subcategory: Optional[str]
    mapping_source: str


def _candidate_csv_paths() -> list[Path]:
    service_root = Path(__file__).resolve().parents[2]
    repo_root = service_root.parent
    env_path = os.environ.get("CATEGORY_DEPARTMENT_MAPPING_PATH", "").strip()
    candidates = []
    if env_path:
        candidates.append(Path(env_path))
    candidates.extend([
        service_root / "category_department_mapping.csv",
        service_root / "data" / "category_department_mapping.csv",
        repo_root / "category_department_mapping.csv",
        repo_root / "data" / "category_department_mapping.csv",
        repo_root / "data" / "processed" / "category_department_mapping.csv",
    ])
    return candidates


def normalize_canonical_category(raw_category: str) -> str:
    cleaned = str(raw_category or "").strip()
    if cleaned in CANONICAL_DEPARTMENTS:
        return cleaned
    lowered = cleaned.lower()
    if lowered in CATEGORY_ALIASES:
        return CATEGORY_ALIASES[lowered]
    for alias, canonical in CATEGORY_ALIASES.items():
        if alias in lowered:
            return canonical
    return "Other Civic Issues"


class DepartmentMapper:
    def __init__(self) -> None:
        self.csv_path: Optional[Path] = None
        self.csv_rows: Dict[str, Tuple[str, str, Optional[str]]] = {}
        self.load_csv()

    def load_csv(self) -> None:
        self.csv_path = None
        self.csv_rows = {}
        for path in _candidate_csv_paths():
            if path.is_file():
                try:
                    with path.open("r", encoding="utf-8", newline="") as handle:
                        reader = csv.DictReader(handle)
                        for row in reader:
                            normalized = {
                                (k or "").strip().lower(): (v or "").strip()
                                for k, v in row.items()
                            }
                            raw_cat = (
                                normalized.get("category")
                                or normalized.get("predicted_category")
                                or normalized.get("civic_category")
                                or ""
                            )
                            if not raw_cat:
                                continue
                            canonical = normalize_canonical_category(raw_cat)
                            default_id, default_name = CANONICAL_DEPARTMENTS[canonical]
                            dept_id = (
                                normalized.get("department_id")
                                or normalized.get("recommended_department_id")
                                or default_id
                            )
                            dept_name = (
                                normalized.get("department")
                                or normalized.get("department_name")
                                or default_name
                            )
                            subcat = (
                                normalized.get("subcategory")
                                or normalized.get("sub_category")
                                or normalized.get("suggested_subcategory")
                                or ""
                            ) or None
                            self.csv_rows[raw_cat.lower()] = (dept_id, dept_name, subcat)
                            if canonical.lower() not in self.csv_rows:
                                self.csv_rows[canonical.lower()] = (dept_id, dept_name, subcat)
                    self.csv_path = path
                    break
                except OSError:
                    continue

    def map_category(self, raw_predicted_category: str) -> DepartmentMappingResult:
        raw_clean = str(raw_predicted_category or "").strip()
        canonical = normalize_canonical_category(raw_clean)
        default_id, default_name = CANONICAL_DEPARTMENTS[canonical]

        csv_entry = self.csv_rows.get(raw_clean.lower()) or self.csv_rows.get(canonical.lower())
        if csv_entry:
            dept_id, dept_name, subcat = csv_entry
            return DepartmentMappingResult(
                canonical_category=canonical,
                department_id=dept_id or default_id,
                department_name=dept_name or default_name,
                suggested_subcategory=subcat,
                mapping_source="category_department_mapping.csv",
            )

        return DepartmentMappingResult(
            canonical_category=canonical,
            department_id=default_id,
            department_name=default_name,
            suggested_subcategory=None,
            mapping_source="canonical_department_registry",
        )


department_mapper = DepartmentMapper()
