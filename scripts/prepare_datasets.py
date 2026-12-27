"""
WaferVision Real Public Dataset Ingestion & Preparation Pipeline.

Ingests three real public semiconductor datasets:
1. WM-811K Wafer Map Dataset (via Infineon/StreamGen public parquet mirror of WM-811K)
   - 9 classes: Center, Donut, Edge-Loc, Edge-Ring, Loc, Random, Scratch, Near-full, none
   - Matrix encoding: 0 = non-wafer, 1 = normal (pass) die, 2 = failed die
2. Carinthia Semiconductor SEM Defect Dataset (Zenodo DOI: 10.5281/zenodo.10696644)
   - 4,591 real SEM defect images across 6 anonymized industrial defect classes (Class 1..6)
   - Note: Independent from WM-811K; never mapped as ground-truth die images of WM-811K.
3. UCI SECOM Semiconductor Manufacturing Dataset (UCI ML Repository #179, CC BY 4.0)
   - 1,567 production records, 590 anonymized process sensor measurements, timestamps, Pass/Fail labels
   - Note: Sensor features are anonymized and kept as Feature F### without fabricated physical meanings.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import zipfile
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from PIL import Image

ROOT_DIR = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT_DIR / "data" / "raw"
PROCESSED_DIR = ROOT_DIR / "data" / "processed"

WM811K_CLASS_META: dict[str, dict[str, str]] = {
    "Center": {"zh": "中心型", "color": "#ef4444", "code": "CENT"},
    "Donut": {"zh": "圆环型", "color": "#f97316", "code": "DONU"},
    "Edge-Loc": {"zh": "边缘局部型", "color": "#eab308", "code": "EDGL"},
    "Edge-Ring": {"zh": "边缘环型", "color": "#a855f7", "code": "EDGR"},
    "Loc": {"zh": "局部型", "color": "#ec4899", "code": "LOC"},
    "Random": {"zh": "随机型", "color": "#06b6d4", "code": "RAND"},
    "Scratch": {"zh": "划痕型", "color": "#f43f5e", "code": "SCRA"},
    "Near-full": {"zh": "大面积失效型", "color": "#dc2626", "code": "NFUL"},
    "none": {"zh": "无明显失效模式", "color": "#10b981", "code": "NONE"},
}


def _to_2d_int_matrix(raw_val: Any) -> np.ndarray | None:
    """Robustly convert parquet waferMap cell (nested arrays/lists) to 2D uint8 numpy array."""
    if raw_val is None:
        return None
    if isinstance(raw_val, np.ndarray):
        if raw_val.ndim == 2:
            return raw_val.astype(np.uint8)
        if raw_val.ndim == 1 and len(raw_val) > 0 and isinstance(raw_val[0], (np.ndarray, list)):
            rows = [np.asarray(r, dtype=np.uint8) for r in raw_val]
            return np.stack(rows, axis=0)
    if isinstance(raw_val, list) and len(raw_val) > 0:
        return np.asarray(raw_val, dtype=np.uint8)
    return None


def prepare_wm811k(max_per_class: int = 20) -> dict[str, Any]:
    """Process real WM-811K parquet files into a compact, web-ready JSON dataset."""
    wm_raw_dir = RAW_DIR / "wm811k"
    parquet_files = sorted(wm_raw_dir.glob("*.parquet"))
    if not parquet_files:
        raise FileNotFoundError(f"No WM-811K parquet files found in {wm_raw_dir}")

    wafers: list[dict[str, Any]] = []
    class_totals: dict[str, int] = {}
    total_source_wafers = 0
    rng = random.Random(42)

    for pq_path in parquet_files:
        pattern_name = pq_path.stem
        if pattern_name not in WM811K_CLASS_META:
            # Handle case differences
            matched = next((k for k in WM811K_CLASS_META if k.lower() == pattern_name.lower()), pattern_name)
            pattern_name = matched

        df = pd.read_parquet(pq_path)
        n_rows = len(df)
        class_totals[pattern_name] = n_rows
        total_source_wafers += n_rows

        # Identify waferMap column
        map_col = next((c for c in df.columns if "wafermap" in c.lower() or "map" in c.lower()), df.columns[0])
        lot_col = next((c for c in df.columns if "lot" in c.lower()), None)
        idx_col = next((c for c in df.columns if "waferindex" in c.lower() or "index" in c.lower()), None)

        # Sample diverse sizes (preferring well-formed matrices between 20x20 and 80x80)
        indices = list(range(n_rows))
        rng.shuffle(indices)

        picked = 0
        for row_idx in indices:
            if picked >= max_per_class:
                break
            row = df.iloc[row_idx]
            mat = _to_2d_int_matrix(row[map_col])
            if mat is None or mat.ndim != 2:
                continue
            rows, cols = mat.shape
            if rows < 18 or cols < 18 or rows > 100 or cols > 100:
                continue

            # Normalize values into {0, 1, 2}
            mat = np.clip(mat, 0, 2).astype(np.uint8)
            pass_dies = int(np.sum(mat == 1))
            fail_dies = int(np.sum(mat == 2))
            total_dies = pass_dies + fail_dies
            if total_dies < 150:
                continue

            yield_rate = round((pass_dies / total_dies) * 100.0, 2)
            lot_name = str(row[lot_col]) if lot_col and pd.notna(row[lot_col]) else f"LOT-{pattern_name[:3].upper()}-{(picked // 5) + 1:02d}"
            wafer_idx_val = int(float(row[idx_col])) if idx_col and pd.notna(row[idx_col]) else (picked + 1)
            code = WM811K_CLASS_META.get(pattern_name, {}).get("code", pattern_name.upper()[:4])
            wafer_id = f"WM-{code}-{picked + 1:03d}"

            wafers.append({
                "id": wafer_id,
                "lotName": lot_name,
                "waferIndex": wafer_idx_val,
                "failureType": pattern_name,
                "failureTypeZh": WM811K_CLASS_META.get(pattern_name, {}).get("zh", pattern_name),
                "rows": int(rows),
                "cols": int(cols),
                "totalDies": total_dies,
                "passDies": pass_dies,
                "failDies": fail_dies,
                "yieldRate": yield_rate,
                "dataset": "WM-811K",
                "matrix": mat.tolist(),
            })
            picked += 1

    # Sort wafers nicely by lotName, waferIndex
    wafers.sort(key=lambda w: (w["failureType"] == "none", w["failureType"], w["id"]))

    stats = {
        "dataset": "WM-811K",
        "source": "WM-811K Semiconductor Wafer Map Dataset (via Infineon/StreamGen labeled parquet mirror)",
        "dataSourceType": "real",
        "totalSourceWafers": total_source_wafers,
        "curatedWaferCount": len(wafers),
        "classDistribution": [
            {
                "failureType": k,
                "failureTypeZh": WM811K_CLASS_META[k]["zh"],
                "color": WM811K_CLASS_META[k]["color"],
                "sourceCount": class_totals.get(k, 0),
                "curatedCount": sum(1 for w in wafers if w["failureType"] == k),
            }
            for k in WM811K_CLASS_META
        ],
    }

    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    with open(PROCESSED_DIR / "wm811k_wafers.json", "w", encoding="utf-8") as f:
        json.dump(wafers, f, ensure_ascii=False)
    with open(PROCESSED_DIR / "wm811k_stats.json", "w", encoding="utf-8") as f:
        json.dump(stats, f, ensure_ascii=False, indent=2)

    print(f"[WM-811K] Curated {len(wafers)} real wafers from {total_source_wafers} source records across {len(class_totals)} classes.")
    return stats


def _extract_carinthia_class(rel_path: str) -> str:
    """Infer Carinthia class label (Class_1 .. Class_6) from zip entry path."""
    parts = [p for p in Path(rel_path).parts if p not in ("", ".", "__MACOSX")]
    # Search directory or filename tokens for class indicators
    for token in parts[:-1]:
        m = re.search(r"class[_\-\s]*(\d+)", token, re.IGNORECASE)
        if m:
            return f"Class_{m.group(1)}"
        if token.isdigit():
            return f"Class_{token}"
    # Fallback: check stem prefix
    stem = Path(rel_path).stem
    m = re.search(r"class[_\-\s]*(\d+)", stem, re.IGNORECASE)
    if m:
        return f"Class_{m.group(1)}"
    # Fallback: parent directory name
    if len(parts) >= 2:
        return parts[-2]
    return "Class_Unknown"


def prepare_carinthia(max_per_class: int = 16) -> dict[str, Any]:
    """Extract Carinthia SEM zip, index all images for training, and build curated web gallery."""
    zip_path = RAW_DIR / "carinthia" / "data.zip"
    extract_dir = RAW_DIR / "carinthia" / "extracted"
    if not zip_path.exists():
        raise FileNotFoundError(f"Carinthia dataset zip not found at {zip_path}")

    if not extract_dir.exists() or not any(extract_dir.rglob("*.*")):
        print(f"[Carinthia] Extracting {zip_path} ...")
        extract_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(extract_dir)

    image_exts = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp"}
    all_images = [
        p for p in extract_dir.rglob("*")
        if p.is_file() and p.suffix.lower() in image_exts and "__MACOSX" not in p.parts
    ]

    # Check if there is a CSV/JSON label file inside extracted directory
    label_map: dict[str, str] = {}
    for csv_path in extract_dir.rglob("*.csv"):
        try:
            df = pd.read_csv(csv_path, sep=None, engine="python")
            cols_lower = {c.strip().lower(): c for c in df.columns}
            img_col = next(
                (cols_lower[c] for c in cols_lower if c in ("file_name", "filename", "image_name") or any(k in c for k in ("file", "image", "img", "name", "path", "id"))),
                None,
            )
            cls_col = next(
                (cols_lower[c] for c in cols_lower if c in ("label", "class", "defect_class") or any(k in c for k in ("label", "class", "target", "defect", "category"))),
                None,
            )
            if img_col and cls_col and img_col != cls_col:
                for _, r in df.iterrows():
                    fname = Path(str(r[img_col]).strip()).name
                    raw_cls = str(r[cls_col]).strip()
                    cls_label = f"Class_{raw_cls}" if raw_cls.isdigit() else raw_cls
                    label_map[fname] = cls_label
                print(f"[Carinthia] Loaded {len(label_map)} labels from {csv_path.name} ({img_col} -> {cls_col})")
        except Exception as exc:
            print(f"[Carinthia] Warning reading {csv_path.name}: {exc}")

    by_class: dict[str, list[Path]] = {}
    for img_path in sorted(all_images):
        rel = str(img_path.relative_to(extract_dir))
        cls_name = label_map.get(img_path.name) or _extract_carinthia_class(rel)
        by_class.setdefault(cls_name, []).append(img_path)

    # Sort classes naturally
    sorted_classes = sorted(by_class.keys())

    # Prepare curated web images in data/processed/carinthia_sem/images
    web_img_dir = PROCESSED_DIR / "carinthia_sem" / "images"
    web_img_dir.mkdir(parents=True, exist_ok=True)

    rng = random.Random(42)
    curated_items: list[dict[str, Any]] = []
    full_manifest: list[dict[str, Any]] = []

    for cls_idx, cls_name in enumerate(sorted_classes):
        paths = list(by_class[cls_name])
        for p in paths:
            full_manifest.append({
                "path": str(p),
                "className": cls_name,
                "classIndex": cls_idx,
            })

        rng.shuffle(paths)
        selected = paths[:max_per_class]
        for i, src_path in enumerate(selected):
            sample_id = f"SEM-{cls_name.replace(' ', '_')}-{i + 1:03d}"
            out_name = f"{sample_id}.png"
            out_path = web_img_dir / out_name
            with Image.open(src_path) as im:
                orig_w, orig_h = im.size
                im_gray = im.convert("L")
                # Resize large images slightly for crisp fast web serving while preserving detail
                if max(orig_w, orig_h) > 512:
                    im_gray.thumbnail((512, 512), Image.Resampling.LANCZOS)
                im_gray.save(out_path, format="PNG", optimize=True)
                arr = np.asarray(im_gray, dtype=np.float32)
                mean_intensity = round(float(arr.mean()), 2)
                contrast_std = round(float(arr.std()), 2)

            curated_items.append({
                "id": sample_id,
                "filename": out_name,
                "originalFilename": src_path.name,
                "imageUrl": f"/static/carinthia/{out_name}",
                "groundTruthClass": cls_name,
                "classIndex": cls_idx,
                "width": orig_w,
                "height": orig_h,
                "meanIntensity": mean_intensity,
                "contrastStd": contrast_std,
                "dataset": "Carinthia",
            })

    stats = {
        "dataset": "Carinthia",
        "doi": "10.5281/zenodo.10696644",
        "source": "Carinthia Semiconductor SEM Defect Dataset (KAI / Infineon / Univ. of Sarajevo)",
        "dataSourceType": "real",
        "note": "Independent real SEM defect dataset on a single unstructured production layer. Not mapped to WM-811K dies.",
        "totalSourceImages": len(all_images),
        "curatedImageCount": len(curated_items),
        "classes": [
            {
                "className": c,
                "classIndex": idx,
                "sourceCount": len(by_class[c]),
                "curatedCount": sum(1 for item in curated_items if item["groundTruthClass"] == c),
            }
            for idx, c in enumerate(sorted_classes)
        ],
    }

    with open(PROCESSED_DIR / "carinthia_index.json", "w", encoding="utf-8") as f:
        json.dump(curated_items, f, ensure_ascii=False, indent=2)
    with open(PROCESSED_DIR / "carinthia_stats.json", "w", encoding="utf-8") as f:
        json.dump(stats, f, ensure_ascii=False, indent=2)
    # Save full local training manifest (ignored by git if raw paths, kept in data/raw/carinthia)
    with open(RAW_DIR / "carinthia" / "train_manifest.json", "w", encoding="utf-8") as f:
        json.dump({"classes": sorted_classes, "samples": full_manifest}, f)

    print(f"[Carinthia] Indexed {len(all_images)} real SEM images across {len(sorted_classes)} classes; curated {len(curated_items)} web samples.")
    return stats


def prepare_secom() -> dict[str, Any]:
    """Process real UCI SECOM dataset (1,567 records, 590 anonymized features, timestamps, Pass/Fail)."""
    zip_path = RAW_DIR / "secom" / "secom.zip"
    extract_dir = RAW_DIR / "secom" / "extracted"
    if not zip_path.exists():
        raise FileNotFoundError(f"UCI SECOM zip not found at {zip_path}")

    extract_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, "r") as zf:
        zf.extractall(extract_dir)

    data_file = next(extract_dir.rglob("secom.data"))
    labels_file = next(extract_dir.rglob("secom_labels.data"))

    # Parse secom.data (whitespace-delimited floats with NaN)
    raw_df = pd.read_csv(data_file, sep=r"\s+", header=None, na_values=["NaN", "nan"])
    # Parse secom_labels.data: label (-1 pass, 1 fail) and quoted timestamp "DD/MM/YYYY HH:MM:SS"
    labels: list[int] = []
    timestamps: list[str] = []
    with open(labels_file, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            m = re.match(r'^(-?\d+)\s+"([^"]+)"$', line)
            if m:
                labels.append(int(m.group(1)))
                timestamps.append(m.group(2))
            else:
                parts = line.split(maxsplit=1)
                labels.append(int(parts[0]))
                timestamps.append(parts[1].strip('"') if len(parts) > 1 else "")

    assert len(raw_df) == len(labels), f"SECOM row mismatch: {len(raw_df)} vs {len(labels)}"

    # Impute missing values using column median, drop constant/all-NaN columns
    medians = raw_df.median(axis=0)
    filled = raw_df.fillna(medians).fillna(0.0)
    stds = filled.std(axis=0)
    valid_cols = stds[stds > 1e-6].index.tolist()

    # Standardize (z-score)
    z_df = (filled[valid_cols] - filled[valid_cols].mean(axis=0)) / stds[valid_cols]

    # Rank features by absolute point-biserial correlation with Fail label (1 = Fail, -1 = Pass)
    y_bin = np.array([1.0 if lb == 1 else 0.0 for lb in labels])
    corrs = {}
    for col in valid_cols:
        c = np.corrcoef(z_df[col].to_numpy(), y_bin)[0, 1]
        if np.isfinite(c):
            corrs[col] = abs(float(c))

    top_cols = sorted(corrs.keys(), key=lambda c: corrs[c], reverse=True)[:16]
    feature_meta = [
        {
            "key": f"F{col + 1:03d}",
            "rawColumnIndex": int(col),
            "label": f"Anonymized Sensor F{col + 1:03d}",
            "failCorrelation": round(corrs[col], 4),
            "mean": round(float(filled[col].mean()), 4),
            "std": round(float(stds[col]), 4),
        }
        for col in top_cols
    ]

    records: list[dict[str, Any]] = []
    for idx in range(len(raw_df)):
        z_vals = {f"F{col + 1:03d}": round(float(z_df.iloc[idx][col]), 3) for col in top_cols}
        raw_vals = {f"F{col + 1:03d}": round(float(filled.iloc[idx][col]), 4) for col in top_cols}
        # Composite anomaly score = RMS of top 16 z-scores
        abs_z = sorted(((k, abs(v)) for k, v in z_vals.items()), key=lambda kv: kv[1], reverse=True)
        anomaly_score = round(float(np.sqrt(np.mean([v * v for v in z_vals.values()]))), 3)
        is_fail = labels[idx] == 1
        records.append({
            "index": idx,
            "recordId": f"SECOM-{idx + 1:04d}",
            "timestamp": timestamps[idx],
            "status": "FAIL" if is_fail else "PASS",
            "label": int(labels[idx]),
            "anomalyScore": anomaly_score,
            "topAnomalySensor": abs_z[0][0],
            "topAnomalyZ": round(z_vals[abs_z[0][0]], 3),
            "zScores": z_vals,
            "rawValues": raw_vals,
        })

    pass_count = sum(1 for r in records if r["status"] == "PASS")
    fail_count = sum(1 for r in records if r["status"] == "FAIL")

    payload = {
        "dataset": "UCI SECOM",
        "license": "CC BY 4.0",
        "source": "UCI Machine Learning Repository #179 (Semiconductor Manufacturing Process)",
        "dataSourceType": "real",
        "note": "All 590 sensor features are anonymized in the original dataset; top 16 fail-correlated channels are preserved as F### without fabricating physical meanings.",
        "totalRecords": len(records),
        "totalOriginalFeatures": int(raw_df.shape[1]),
        "passCount": pass_count,
        "failCount": fail_count,
        "yieldRate": round((pass_count / len(records)) * 100.0, 2),
        "features": feature_meta,
        "records": records,
    }

    with open(PROCESSED_DIR / "secom_records.json", "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)

    print(f"[SECOM] Processed {len(records)} real production records (Pass={pass_count}, Fail={fail_count}, Top 16 anonymized sensors).")
    return {
        "totalRecords": len(records),
        "passCount": pass_count,
        "failCount": fail_count,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare real public datasets for WaferVision")
    parser.add_argument("--wm-per-class", type=int, default=20, help="Curated WM-811K wafers per class")
    parser.add_argument("--sem-per-class", type=int, default=16, help="Curated Carinthia SEM images per class")
    args = parser.parse_args()

    wm_stats = prepare_wm811k(max_per_class=args.wm_per_class)
    car_stats = prepare_carinthia(max_per_class=args.sem_per_class)
    secom_stats = prepare_secom()

    summary = {
        "wm811k": wm_stats,
        "carinthia": car_stats,
        "secom": secom_stats,
    }
    with open(PROCESSED_DIR / "datasets_summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print("[WaferVision] All real datasets prepared successfully!")


if __name__ == "__main__":
    main()
