"""Backend integration tests for WaferVision API, ONNX inference, and WebSocket telemetry."""

from __future__ import annotations

import sys
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.main import app  # noqa: E402


def test_health_and_real_datasets_loaded():
    with TestClient(app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert body["datasetsLoaded"] is True
        assert body["waferCount"] > 50
        assert body["semSampleCount"] > 20
        assert body["secomRecordCount"] == 1567
        assert body["onnxLoaded"] is True


def test_wm811k_wafers_and_lots():
    with TestClient(app) as client:
        r = client.get("/api/wafers?failure_type=Edge-Ring")
        assert r.status_code == 200
        data = r.json()
        assert data["total"] > 0
        assert all(w["failureType"] == "Edge-Ring" for w in data["wafers"])

        first_id = data["wafers"][0]["id"]
        detail = client.get(f"/api/wafers/{first_id}")
        assert detail.status_code == 200
        d = detail.json()
        assert "matrix" in d
        assert len(d["matrix"]) == d["rows"]
        assert d["totalDies"] == d["passDies"] + d["failDies"]

        lots = client.get("/api/lots")
        assert lots.status_code == 200
        assert lots.json()["total"] > 0


def test_carinthia_sem_and_onnx_inference():
    with TestClient(app) as client:
        r = client.get("/api/sem/samples")
        assert r.status_code == 200
        body = r.json()
        assert body["total"] > 0
        sample_id = body["samples"][0]["id"]

        inf = client.post(f"/api/sem/{sample_id}/infer")
        assert inf.status_code == 200
        pred = inf.json()["prediction"]
        assert 0.0 <= pred["confidence"] <= 1.0
        assert pred["latencyMs"] >= 0.0
        assert len(pred["probabilities"]) >= 2

        batch = client.post("/api/sem/infer-batch", json={"limit": 12, "batchSize": 4})
        assert batch.status_code == 200
        b = batch.json()
        assert b["count"] == 12
        assert b["throughputImgPerSec"] > 0


def test_secom_records_and_websocket_telemetry():
    with TestClient(app) as client:
        summary = client.get("/api/secom/summary")
        assert summary.status_code == 200
        s = summary.json()
        assert s["totalRecords"] == 1567
        assert len(s["features"]) == 16

        recs = client.get("/api/secom/records?limit=10&only_fail=true")
        assert recs.status_code == 200
        assert all(rec["status"] == "FAIL" for rec in recs.json()["records"])

        with client.websocket_connect("/ws/telemetry") as ws:
            msg = ws.receive_json()
            assert msg["type"] == "telemetry"
            assert msg["equipment"]["sourceTag"] == "SIMULATED_EQUIPMENT"
            assert msg["secom"]["sourceTag"] == "REAL_UCI_SECOM"
            assert "kinematics" in msg["equipment"]
            assert "zScores" in msg["secom"]["record"]
