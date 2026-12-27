"""WaferVision backend configuration & path registry."""

from __future__ import annotations

from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent
DATA_PROCESSED_DIR = PROJECT_ROOT / "data" / "processed"
CARINTHIA_IMG_DIR = DATA_PROCESSED_DIR / "carinthia_sem" / "images"
MODELS_DIR = BACKEND_DIR / "models"
ONNX_MODEL_PATH = MODELS_DIR / "carinthia_defect_cnn.onnx"
ONNX_META_PATH = MODELS_DIR / "carinthia_model_meta.json"
