"""
Train a compact, real PyTorch CNN on the Carinthia SEM Semiconductor Defect Dataset
and export it to ONNX for low-latency ONNX Runtime inference in WaferVision.
"""

from __future__ import annotations

import json
import random
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
import torch.nn as nn
from PIL import Image
from sklearn.metrics import accuracy_score, f1_score
from torch.utils.data import DataLoader, Dataset

ROOT_DIR = Path(__file__).resolve().parent.parent
MANIFEST_PATH = ROOT_DIR / "data" / "raw" / "carinthia" / "train_manifest.json"
MODEL_DIR = ROOT_DIR / "backend" / "models"
ONNX_PATH = MODEL_DIR / "carinthia_defect_cnn.onnx"
META_PATH = MODEL_DIR / "carinthia_model_meta.json"

IMG_SIZE = 64


class CarinthiaDataset(Dataset):
    def __init__(self, samples: list[dict], augment: bool = False):
        self.samples = samples
        self.augment = augment

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int):
        item = self.samples[idx]
        with Image.open(item["path"]) as im:
            im = im.convert("L").resize((IMG_SIZE, IMG_SIZE), Image.Resampling.BILINEAR)
            arr = np.asarray(im, dtype=np.float32) / 255.0

        if self.augment:
            if random.random() < 0.5:
                arr = np.fliplr(arr).copy()
            if random.random() < 0.5:
                arr = np.flipud(arr).copy()
            k = random.randint(0, 3)
            if k > 0:
                arr = np.rot90(arr, k).copy()

        # Standardize per-image lightly for SEM brightness invariance
        mean = float(arr.mean())
        std = float(arr.std()) + 1e-5
        arr = (arr - mean) / std

        tensor = torch.from_numpy(arr).unsqueeze(0)  # (1, 64, 64)
        label = torch.tensor(item["classIndex"], dtype=torch.long)
        return tensor, label


class CarinthiaDefectNet(nn.Module):
    """Lightweight 4-block 2D CNN optimized for 64x64 grayscale SEM defect classification."""

    def __init__(self, num_classes: int):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(1, 24, kernel_size=3, padding=1),
            nn.BatchNorm2d(24),
            nn.ReLU(inplace=True),
            nn.MaxPool2d(2),  # 32x32

            nn.Conv2d(24, 48, kernel_size=3, padding=1),
            nn.BatchNorm2d(48),
            nn.ReLU(inplace=True),
            nn.MaxPool2d(2),  # 16x16

            nn.Conv2d(48, 96, kernel_size=3, padding=1),
            nn.BatchNorm2d(96),
            nn.ReLU(inplace=True),
            nn.MaxPool2d(2),  # 8x8

            nn.Conv2d(96, 128, kernel_size=3, padding=1),
            nn.BatchNorm2d(128),
            nn.ReLU(inplace=True),
            nn.AdaptiveAvgPool2d((1, 1)),
        )
        self.classifier = nn.Sequential(
            nn.Flatten(),
            nn.Dropout(0.2),
            nn.Linear(128, 64),
            nn.ReLU(inplace=True),
            nn.Linear(64, num_classes),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.classifier(self.features(x))


def train_and_export(epochs: int = 8, max_majority_samples: int = 450) -> None:
    if not MANIFEST_PATH.exists():
        raise FileNotFoundError(f"Training manifest not found at {MANIFEST_PATH}. Run scripts/prepare_datasets.py first.")

    with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    classes: list[str] = manifest["classes"]
    all_samples: list[dict] = manifest["samples"]
    num_classes = len(classes)

    random.seed(42)
    np.random.seed(42)
    torch.manual_seed(42)

    # Stratified split while capping the dominant majority class during training so CPU training finishes quickly
    by_class: dict[int, list[dict]] = {i: [] for i in range(num_classes)}
    for s in all_samples:
        by_class[s["classIndex"]].append(s)

    train_samples: list[dict] = []
    val_samples: list[dict] = []
    class_counts = np.zeros(num_classes, dtype=np.float32)

    for c_idx, items in by_class.items():
        random.shuffle(items)
        if len(items) <= 4:
            # Tiny rare classes: keep in both train (oversampled) and val for visibility
            train_part = items * 8
            val_part = items
        else:
            split_idx = max(1, int(len(items) * 0.8))
            train_part = items[:split_idx][:max_majority_samples]
            val_part = items[split_idx:][:120]
            # Mild oversampling for minority classes (<60 samples)
            if len(train_part) < 60:
                repeat = max(2, 60 // max(1, len(train_part)))
                train_part = train_part * repeat
        train_samples.extend(train_part)
        val_samples.extend(val_part)
        class_counts[c_idx] = max(1.0, float(len(train_part)))

    print(f"[Train] Classes={classes} | Train samples={len(train_samples)} | Val samples={len(val_samples)}")

    train_loader = DataLoader(CarinthiaDataset(train_samples, augment=True), batch_size=32, shuffle=True)
    val_loader = DataLoader(CarinthiaDataset(val_samples, augment=False), batch_size=32, shuffle=False)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = CarinthiaDefectNet(num_classes=num_classes).to(device)

    # Inverse-sqrt class weights for imbalanced SEM defect classes
    weights = 1.0 / np.sqrt(class_counts)
    weights = weights / weights.mean()
    criterion = nn.CrossEntropyLoss(weight=torch.tensor(weights, dtype=torch.float32, device=device))
    optimizer = torch.optim.AdamW(model.parameters(), lr=1.5e-3, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs)

    t0 = time.perf_counter()
    best_acc = 0.0
    best_state = None

    for epoch in range(1, epochs + 1):
        model.train()
        running_loss = 0.0
        for x, y in train_loader:
            x, y = x.to(device), y.to(device)
            optimizer.zero_grad()
            logits = model(x)
            loss = criterion(logits, y)
            loss.backward()
            optimizer.step()
            running_loss += float(loss.item()) * x.size(0)
        scheduler.step()

        model.eval()
        preds, targets = [], []
        with torch.no_grad():
            for x, y in val_loader:
                logits = model(x.to(device))
                preds.extend(logits.argmax(dim=1).cpu().tolist())
                targets.extend(y.tolist())

        val_acc = accuracy_score(targets, preds)
        val_f1 = f1_score(targets, preds, average="macro", zero_division=0)
        avg_loss = running_loss / max(1, len(train_samples))
        print(f"  Epoch {epoch:02d}/{epochs} | loss={avg_loss:.4f} | val_acc={val_acc:.4f} | macro_f1={val_f1:.4f}")
        if val_acc >= best_acc:
            best_acc = val_acc
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}

    train_seconds = round(time.perf_counter() - t0, 2)
    if best_state is not None:
        model.load_state_dict(best_state)
    model.eval().cpu()

    # Final validation evaluation
    preds, targets = [], []
    with torch.no_grad():
        for x, y in val_loader:
            logits = model(x)
            preds.extend(logits.argmax(dim=1).tolist())
            targets.extend(y.tolist())
    final_acc = round(float(accuracy_score(targets, preds)), 4)
    final_f1 = round(float(f1_score(targets, preds, average="macro", zero_division=0)), 4)

    # Export ONNX
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    dummy = torch.randn(1, 1, IMG_SIZE, IMG_SIZE, dtype=torch.float32)
    torch.onnx.export(
        model,
        dummy,
        str(ONNX_PATH),
        export_params=True,
        opset_version=14,
        do_constant_folding=True,
        input_names=["input"],
        output_names=["logits"],
        dynamic_axes={"input": {0: "batch_size"}, "logits": {0: "batch_size"}},
        dynamo=False,
    )

    # Verify ONNX Runtime parity and measure latency
    sess = ort.InferenceSession(str(ONNX_PATH), providers=["CPUExecutionProvider"])
    t_inf = time.perf_counter()
    ort_out = sess.run(["logits"], {"input": dummy.numpy()})[0]
    inf_ms = round((time.perf_counter() - t_inf) * 1000.0, 3)
    with torch.no_grad():
        pt_out = model(dummy).numpy()
    max_diff = float(np.max(np.abs(pt_out - ort_out)))

    param_count = sum(p.numel() for p in model.parameters())
    meta = {
        "modelName": "CarinthiaDefectNet-CNN",
        "framework": "PyTorch -> ONNX Runtime",
        "onnxFile": ONNX_PATH.name,
        "inputSize": [1, IMG_SIZE, IMG_SIZE],
        "numClasses": num_classes,
        "classes": classes,
        "parameterCount": int(param_count),
        "epochs": epochs,
        "trainSamples": len(train_samples),
        "valSamples": len(val_samples),
        "valAccuracy": final_acc,
        "valMacroF1": final_f1,
        "trainDurationSec": train_seconds,
        "onnxParityMaxDiff": round(max_diff, 6),
        "singleImageLatencyMs": inf_ms,
        "dataset": "Carinthia SEM (Zenodo 10.5281/zenodo.10696644)",
    }
    with open(META_PATH, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    print(f"[ONNX] Exported {ONNX_PATH} ({param_count:,} params, val_acc={final_acc:.2%}, parity_diff={max_diff:.2e}, latency={inf_ms}ms)")


if __name__ == "__main__":
    train_and_export()
