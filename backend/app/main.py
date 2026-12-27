"""WaferVision FastAPI Application Entrypoint."""

from __future__ import annotations

import asyncio
import json
import platform
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, File, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.config import CARINTHIA_IMG_DIR
from app.services.data_service import data_service
from app.services.inference_service import inference_service
from app.services.telemetry_service import EquipmentSimulator, get_secom_frame


@asynccontextmanager
async def lifespan(_app: FastAPI):
    data_service.load()
    inference_service.load()
    yield


app = FastAPI(
    title="WaferVision Industrial Inspection API",
    version="1.0.0",
    description="WebGL Semiconductor Wafer Inspection, 3D Equipment Twin, AI SEM Classification & SECOM Monitoring API",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

if CARINTHIA_IMG_DIR.exists():
    app.mount("/static/carinthia", StaticFiles(directory=str(CARINTHIA_IMG_DIR)), name="carinthia_images")


class BatchInferRequest(BaseModel):
    sampleIds: list[str] | None = None
    defectClass: str | None = None
    limit: int = 32
    batchSize: int = 16


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "datasetsLoaded": data_service.loaded,
        "waferCount": len(data_service.wafers),
        "semSampleCount": len(data_service.carinthia_items),
        "secomRecordCount": len(data_service.secom_data.get("records", [])),
        "onnxLoaded": inference_service.session is not None,
        "onnxProvider": inference_service.active_provider,
    }


@app.get("/api/system/info")
def system_info() -> dict[str, Any]:
    return {
        "name": "WaferVision",
        "version": "1.0.0",
        "python": platform.python_version(),
        "platform": platform.platform(),
        "datasets": {
            "wm811k": data_service.wm811k_stats,
            "carinthia": data_service.carinthia_stats,
            "secom": data_service.get_secom_summary(),
        },
        "inference": inference_service.get_status(),
    }


@app.get("/api/wafers")
def list_wafers(
    failure_type: str | None = Query(default=None),
    lot_name: str | None = Query(default=None),
    min_yield: float | None = Query(default=None),
    max_yield: float | None = Query(default=None),
    search: str | None = Query(default=None),
    include_matrix: bool = Query(default=False),
) -> dict[str, Any]:
    items = data_service.list_wafers(
        failure_type=failure_type,
        lot_name=lot_name,
        min_yield=min_yield,
        max_yield=max_yield,
        search=search,
        include_matrix=include_matrix,
    )
    return {
        "total": len(items),
        "stats": data_service.wm811k_stats,
        "wafers": items,
    }


@app.get("/api/wafers/{wafer_id}")
def get_wafer(wafer_id: str) -> dict[str, Any]:
    wafer = data_service.get_wafer(wafer_id)
    if not wafer:
        raise HTTPException(status_code=404, detail=f"Wafer {wafer_id} not found")
    return wafer


@app.get("/api/lots")
def list_lots() -> dict[str, Any]:
    lots = data_service.list_lots()
    return {
        "total": len(lots),
        "lots": lots,
        "yieldTrend": data_service.get_yield_trend(),
    }


@app.get("/api/sem/samples")
def list_sem_samples(defect_class: str | None = Query(default=None)) -> dict[str, Any]:
    items = data_service.list_sem_samples(defect_class=defect_class)
    return {
        "total": len(items),
        "stats": data_service.carinthia_stats,
        "model": inference_service.get_status(),
        "samples": items,
    }


@app.post("/api/sem/{sample_id}/infer")
def infer_sem_sample(sample_id: str) -> dict[str, Any]:
    sample = data_service.get_sem_sample(sample_id)
    if not sample:
        raise HTTPException(status_code=404, detail=f"SEM sample {sample_id} not found")
    try:
        result = inference_service.predict_sample(sample["filename"])
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    is_match = result["predictedClass"] == sample["groundTruthClass"]
    data_service.log_event(
        level="INFO" if is_match else "WARNING",
        module="AI-SEM",
        message=(
            f"Carinthia {sample_id}: 预测 {result['predictedClass']} ({result['confidencePct']:.1f}%), "
            f"真实标注 {sample['groundTruthClass']}, 耗时 {result['latencyMs']:.2f}ms"
        ),
    )
    return {
        "sample": sample,
        "match": is_match,
        "prediction": result,
    }


@app.post("/api/sem/infer-batch")
def infer_sem_batch(req: BatchInferRequest) -> dict[str, Any]:
    if req.sampleIds:
        items = [s for sid in req.sampleIds if (s := data_service.get_sem_sample(sid))]
    else:
        items = data_service.list_sem_samples(defect_class=req.defectClass)[: max(1, min(req.limit, 128))]

    try:
        res = inference_service.predict_batch_samples(items, batch_size=max(1, min(req.batchSize, 64)))
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    data_service.log_event(
        level="INFO",
        module="AI-BATCH",
        message=(
            f"批量推理完成: {res['count']} 张 Carinthia SEM (BS={res['batchSize']}), "
            f"吞吐 {res['throughputImgPerSec']} img/s, 准确率 {res['batchAccuracyPct']}%"
        ),
    )
    return res


@app.post("/api/sem/infer-upload")
async def infer_sem_upload(file: UploadFile = File(...)) -> dict[str, Any]:
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    try:
        result = inference_service.predict_bytes(content)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to classify image: {exc}") from exc
    data_service.log_event(
        level="INFO",
        module="AI-UPLOAD",
        message=f"上传图像 {file.filename}: 预测 {result['predictedClass']} ({result['confidencePct']:.1f}%)",
    )
    return {"filename": file.filename, "prediction": result}


@app.get("/api/secom/summary")
def secom_summary() -> dict[str, Any]:
    return data_service.get_secom_summary()


@app.get("/api/secom/records")
def secom_records(
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=120, ge=1, le=500),
    only_fail: bool = Query(default=False),
) -> dict[str, Any]:
    return data_service.get_secom_records(offset=offset, limit=limit, only_fail=only_fail)


@app.get("/api/events")
def get_events(limit: int = Query(default=40, ge=1, le=200)) -> dict[str, Any]:
    return {"events": list(data_service.events)[:limit]}


@app.websocket("/ws/telemetry")
async def telemetry_ws(websocket: WebSocket) -> None:
    await websocket.accept()
    sim = EquipmentSimulator()
    secom_idx = 0
    interval_sec = 0.5
    paused = False

    async def recv_control() -> None:
        nonlocal secom_idx, interval_sec, paused
        try:
            while True:
                raw = await websocket.receive_text()
                cmd = json.loads(raw)
                action = cmd.get("action")
                if action == "pause":
                    paused = True
                elif action == "resume":
                    paused = False
                elif action == "speed":
                    hz = float(cmd.get("hz", 2.0))
                    interval_sec = max(0.1, min(2.0, 1.0 / max(0.5, hz)))
                elif action == "seek":
                    secom_idx = max(0, int(cmd.get("index", 0)))
        except (WebSocketDisconnect, Exception):
            pass

    control_task = asyncio.create_task(recv_control())
    try:
        while True:
            if not paused:
                eq_frame = sim.step()
                secom_frame = get_secom_frame(secom_idx)
                secom_idx += 1

                if secom_frame and secom_frame.get("alarm"):
                    al = secom_frame["alarm"]
                    data_service.log_event(al["severity"], "SECOM", al["message"])
                if eq_frame.get("alarm"):
                    al = eq_frame["alarm"]
                    data_service.log_event(al["severity"], "EQUIPMENT", al["message"])

                payload = {
                    "type": "telemetry",
                    "equipment": eq_frame,
                    "secom": secom_frame,
                }
                await websocket.send_json(payload)
            await asyncio.sleep(interval_sec)
    except WebSocketDisconnect:
        pass
    finally:
        control_task.cancel()
