"""ONNX Runtime AI defect classification service for Carinthia SEM images."""

from __future__ import annotations

import io
import json
import time
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
from PIL import Image

from app.config import CARINTHIA_IMG_DIR, ONNX_META_PATH, ONNX_MODEL_PATH


def _softmax(logits: np.ndarray) -> np.ndarray:
    shifted = logits - np.max(logits, axis=-1, keepdims=True)
    exps = np.exp(shifted)
    return exps / np.sum(exps, axis=-1, keepdims=True)


class InferenceService:
    def __init__(self) -> None:
        self.session: ort.InferenceSession | None = None
        self.meta: dict[str, Any] = {}
        self.classes: list[str] = []
        self.img_size: int = 64
        self.active_provider: str = "Unavailable"
        self.available_providers: list[str] = ort.get_available_providers()

    def load(self) -> None:
        if ONNX_META_PATH.exists():
            with open(ONNX_META_PATH, "r", encoding="utf-8") as f:
                self.meta = json.load(f)
            self.classes = self.meta.get("classes", [])
            inp_size = self.meta.get("inputSize", [1, 64, 64])
            self.img_size = int(inp_size[-1])

        if ONNX_MODEL_PATH.exists():
            preferred = [
                p for p in ["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"]
                if p in self.available_providers
            ] or ["CPUExecutionProvider"]
            self.session = ort.InferenceSession(str(ONNX_MODEL_PATH), providers=preferred)
            self.active_provider = self.session.get_providers()[0]

    def _preprocess_pil(self, img: Image.Image) -> np.ndarray:
        gray = img.convert("L").resize((self.img_size, self.img_size), Image.Resampling.BILINEAR)
        arr = np.asarray(gray, dtype=np.float32) / 255.0
        mean = float(arr.mean())
        std = float(arr.std()) + 1e-5
        arr = (arr - mean) / std
        return arr[np.newaxis, :, :]  # (1, H, W)

    def _preprocess_file(self, path: Path) -> np.ndarray:
        with Image.open(path) as im:
            return self._preprocess_pil(im)

    def predict_batch_arrays(self, batch: np.ndarray) -> tuple[np.ndarray, float]:
        if self.session is None:
            raise RuntimeError("ONNX model is not loaded. Run scripts/train_carinthia_onnx.py first.")
        t0 = time.perf_counter()
        logits = self.session.run(["logits"], {"input": batch.astype(np.float32)})[0]
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        probs = _softmax(logits)
        return probs, elapsed_ms

    def _format_prediction(self, probs_row: np.ndarray, latency_ms: float) -> dict[str, Any]:
        top_idx = int(np.argmax(probs_row))
        ranked = sorted(
            [
                {
                    "className": self.classes[i] if i < len(self.classes) else f"Class_{i + 1}",
                    "classIndex": i,
                    "probability": round(float(probs_row[i]), 5),
                    "confidencePct": round(float(probs_row[i]) * 100.0, 2),
                }
                for i in range(len(probs_row))
            ],
            key=lambda x: x["probability"],
            reverse=True,
        )
        return {
            "predictedClass": ranked[0]["className"],
            "predictedIndex": top_idx,
            "confidence": ranked[0]["probability"],
            "confidencePct": ranked[0]["confidencePct"],
            "latencyMs": round(latency_ms, 3),
            "provider": self.active_provider,
            "probabilities": ranked,
        }

    def predict_sample(self, filename: str) -> dict[str, Any]:
        img_path = CARINTHIA_IMG_DIR / filename
        if not img_path.exists():
            raise FileNotFoundError(f"SEM image not found: {filename}")
        tensor = self._preprocess_file(img_path)[np.newaxis, ...]  # (1, 1, H, W)
        probs, elapsed_ms = self.predict_batch_arrays(tensor)
        return self._format_prediction(probs[0], elapsed_ms)

    def predict_bytes(self, content: bytes) -> dict[str, Any]:
        with Image.open(io.BytesIO(content)) as im:
            tensor = self._preprocess_pil(im)[np.newaxis, ...]
        probs, elapsed_ms = self.predict_batch_arrays(tensor)
        return self._format_prediction(probs[0], elapsed_ms)

    def predict_batch_samples(self, items: list[dict[str, Any]], batch_size: int = 16) -> dict[str, Any]:
        if not items:
            return {"count": 0, "results": [], "totalLatencyMs": 0.0, "throughputImgPerSec": 0.0}

        t_pre0 = time.perf_counter()
        arrays = [self._preprocess_file(CARINTHIA_IMG_DIR / it["filename"]) for it in items]
        preprocess_ms = (time.perf_counter() - t_pre0) * 1000.0

        total_infer_ms = 0.0
        all_probs: list[np.ndarray] = []
        for start in range(0, len(arrays), max(1, batch_size)):
            chunk = np.stack(arrays[start : start + batch_size], axis=0)
            probs, ms = self.predict_batch_arrays(chunk)
            total_infer_ms += ms
            all_probs.append(probs)

        probs_mat = np.concatenate(all_probs, axis=0)
        per_img_ms = total_infer_ms / max(1, len(items))
        results = []
        correct = 0
        for idx, it in enumerate(items):
            pred = self._format_prediction(probs_mat[idx], per_img_ms)
            is_match = pred["predictedClass"] == it.get("groundTruthClass")
            if is_match:
                correct += 1
            results.append({
                "id": it["id"],
                "groundTruthClass": it.get("groundTruthClass"),
                "match": is_match,
                **pred,
            })

        throughput = round(len(items) / max(1e-6, total_infer_ms / 1000.0), 1)
        return {
            "count": len(items),
            "batchSize": batch_size,
            "provider": self.active_provider,
            "preprocessMs": round(preprocess_ms, 2),
            "totalInferenceMs": round(total_infer_ms, 2),
            "avgLatencyPerImageMs": round(per_img_ms, 3),
            "throughputImgPerSec": throughput,
            "batchAccuracyPct": round((correct / len(items)) * 100.0, 2),
            "results": results,
        }

    def get_status(self) -> dict[str, Any]:
        return {
            "loaded": self.session is not None,
            "activeProvider": self.active_provider,
            "availableProviders": self.available_providers,
            "meta": self.meta,
        }


inference_service = InferenceService()
