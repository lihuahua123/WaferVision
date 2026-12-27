"""Data service for WM-811K, Carinthia SEM, and UCI SECOM datasets."""

from __future__ import annotations

import json
from collections import deque
from datetime import datetime, timezone
from typing import Any

from app.config import DATA_PROCESSED_DIR


class DataService:
    def __init__(self) -> None:
        self.wafers: list[dict[str, Any]] = []
        self.wafers_by_id: dict[str, dict[str, Any]] = {}
        self.wm811k_stats: dict[str, Any] = {}
        self.carinthia_items: list[dict[str, Any]] = []
        self.carinthia_by_id: dict[str, dict[str, Any]] = {}
        self.carinthia_stats: dict[str, Any] = {}
        self.secom_data: dict[str, Any] = {}
        self.events: deque[dict[str, Any]] = deque(maxlen=200)
        self.loaded = False

    def load(self) -> None:
        """Load all processed real datasets into memory."""
        wm_wafers_path = DATA_PROCESSED_DIR / "wm811k_wafers.json"
        wm_stats_path = DATA_PROCESSED_DIR / "wm811k_stats.json"
        car_idx_path = DATA_PROCESSED_DIR / "carinthia_index.json"
        car_stats_path = DATA_PROCESSED_DIR / "carinthia_stats.json"
        secom_path = DATA_PROCESSED_DIR / "secom_records.json"

        if wm_wafers_path.exists():
            with open(wm_wafers_path, "r", encoding="utf-8") as f:
                self.wafers = json.load(f)
            self.wafers_by_id = {w["id"]: w for w in self.wafers}

        if wm_stats_path.exists():
            with open(wm_stats_path, "r", encoding="utf-8") as f:
                self.wm811k_stats = json.load(f)

        if car_idx_path.exists():
            with open(car_idx_path, "r", encoding="utf-8") as f:
                self.carinthia_items = json.load(f)
            self.carinthia_by_id = {item["id"]: item for item in self.carinthia_items}

        if car_stats_path.exists():
            with open(car_stats_path, "r", encoding="utf-8") as f:
                self.carinthia_stats = json.load(f)

        if secom_path.exists():
            with open(secom_path, "r", encoding="utf-8") as f:
                self.secom_data = json.load(f)

        self.loaded = True
        self.log_event(
            level="INFO",
            module="SYSTEM",
            message=(
                f"WaferVision 数据服务就绪: WM-811K ({len(self.wafers)} 晶圆), "
                f"Carinthia ({len(self.carinthia_items)} SEM 样本), "
                f"UCI SECOM ({len(self.secom_data.get('records', []))} 生产记录)"
            ),
        )

    def log_event(self, level: str, module: str, message: str, meta: dict[str, Any] | None = None) -> dict[str, Any]:
        entry = {
            "id": f"EVT-{len(self.events) + 1:05d}-{int(datetime.now(timezone.utc).timestamp() * 1000) % 10000}",
            "timestamp": datetime.now(timezone.utc).strftime("%H:%M:%S.%f")[:-3],
            "level": level,
            "module": module,
            "message": message,
            "meta": meta or {},
        }
        self.events.appendleft(entry)
        return entry

    def list_wafers(
        self,
        failure_type: str | None = None,
        lot_name: str | None = None,
        min_yield: float | None = None,
        max_yield: float | None = None,
        search: str | None = None,
        include_matrix: bool = False,
    ) -> list[dict[str, Any]]:
        results = []
        q = search.strip().lower() if search else None
        for w in self.wafers:
            if failure_type and failure_type != "ALL" and w["failureType"] != failure_type:
                continue
            if lot_name and lot_name != "ALL" and w["lotName"] != lot_name:
                continue
            if min_yield is not None and w["yieldRate"] < min_yield:
                continue
            if max_yield is not None and w["yieldRate"] > max_yield:
                continue
            if q and q not in w["id"].lower() and q not in w["lotName"].lower() and q not in w["failureType"].lower():
                continue

            if include_matrix:
                results.append(w)
            else:
                item = {k: v for k, v in w.items() if k != "matrix"}
                results.append(item)
        return results

    def get_wafer(self, wafer_id: str) -> dict[str, Any] | None:
        return self.wafers_by_id.get(wafer_id)

    def list_lots(self) -> list[dict[str, Any]]:
        lots: dict[str, list[dict[str, Any]]] = {}
        for w in self.wafers:
            lots.setdefault(w["lotName"], []).append(w)

        summary = []
        for lot_name, items in sorted(lots.items()):
            total_dies = sum(i["totalDies"] for i in items)
            pass_dies = sum(i["passDies"] for i in items)
            fail_dies = sum(i["failDies"] for i in items)
            avg_yield = round(sum(i["yieldRate"] for i in items) / max(1, len(items)), 2)
            patterns: dict[str, int] = {}
            for i in items:
                patterns[i["failureType"]] = patterns.get(i["failureType"], 0) + 1
            dominant_pattern = max(patterns.items(), key=lambda kv: kv[1])[0]
            summary.append({
                "lotName": lot_name,
                "waferCount": len(items),
                "totalDies": total_dies,
                "passDies": pass_dies,
                "failDies": fail_dies,
                "avgYield": avg_yield,
                "dominantPattern": dominant_pattern,
                "waferIds": [i["id"] for i in items],
            })
        return summary

    def get_yield_trend(self, limit: int = 36) -> list[dict[str, Any]]:
        sample = self.wafers[:limit]
        return [
            {
                "id": w["id"],
                "lotName": w["lotName"],
                "failureType": w["failureType"],
                "failureTypeZh": w["failureTypeZh"],
                "yieldRate": w["yieldRate"],
                "failDies": w["failDies"],
                "totalDies": w["totalDies"],
            }
            for w in sample
        ]

    def list_sem_samples(self, defect_class: str | None = None) -> list[dict[str, Any]]:
        if not defect_class or defect_class == "ALL":
            return self.carinthia_items
        return [s for s in self.carinthia_items if s["groundTruthClass"] == defect_class]

    def get_sem_sample(self, sample_id: str) -> dict[str, Any] | None:
        return self.carinthia_by_id.get(sample_id)

    def get_secom_summary(self) -> dict[str, Any]:
        if not self.secom_data:
            return {}
        return {k: v for k, v in self.secom_data.items() if k != "records"}

    def get_secom_records(self, offset: int = 0, limit: int = 120, only_fail: bool = False) -> dict[str, Any]:
        all_records = self.secom_data.get("records", [])
        filtered = [r for r in all_records if (not only_fail or r["status"] == "FAIL")]
        sliced = filtered[offset : offset + limit]
        return {
            "total": len(filtered),
            "offset": offset,
            "limit": limit,
            "records": sliced,
        }


data_service = DataService()
