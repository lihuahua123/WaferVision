"""Real-time WebSocket telemetry stream for UCI SECOM replay and simulated 3D inspection tool."""

from __future__ import annotations

import math
import random
from datetime import datetime, timezone
from typing import Any

from app.services.data_service import data_service


class EquipmentSimulator:
    """
    Simulated Semiconductor E-Beam / Optical Wafer Inspection Equipment Kinematics & Telemetry.
    Explicitly tagged as simulated ([SIM]) telemetry to drive the 3D Inspection Tool Digital Twin.
    """

    PHASES = [
        ("FOUP_LOAD", "FOUP 晶圆盒对接", 12),
        ("ROBOT_PICK", "机械臂取片", 16),
        ("PRE_ALIGN", "光学预对准", 10),
        ("STAGE_LOAD", "机械臂传送至承载台", 18),
        ("EBEAM_SCAN", "检测平台高速扫描", 36),
        ("STAGE_UNLOAD", "检测完成机械臂回取", 16),
        ("ROBOT_RETURN", "晶圆回送 FOUP", 12),
    ]

    def __init__(self) -> None:
        self.tick = 0
        self.phase_idx = 4  # Start right in EBEAM_SCAN so live motion is immediately visible
        self.phase_step = 0
        self.cycle_count = 1
        self.rng = random.Random(2026)

    def step(self) -> dict[str, Any]:
        self.tick += 1
        phase_code, phase_label, duration = self.PHASES[self.phase_idx]
        t = self.phase_step / max(1, duration - 1)

        # Default kinematics
        robot_angle = 0.0        # radians (-1.35 FOUP .. 0 pre-align .. +1.35 chuck)
        robot_extend = 0.25      # 0..1 arm extension
        robot_z = 0.0            # vertical lift
        wafer_location = "chuck" # foup | robot | chuck
        stage_x = 0.0            # mm (-120..+120)
        stage_y = 0.0            # mm (-120..+120)
        stage_theta = 0.0        # deg
        beam_active = False
        scan_progress = 0.0

        if phase_code == "FOUP_LOAD":
            robot_angle = -1.35
            robot_extend = 0.2
            wafer_location = "foup"
        elif phase_code == "ROBOT_PICK":
            robot_angle = -1.35
            robot_extend = 0.2 + 0.75 * math.sin(t * math.pi)
            robot_z = 0.15 * t
            wafer_location = "foup" if t < 0.5 else "robot"
        elif phase_code == "PRE_ALIGN":
            robot_angle = -1.35 * (1.0 - t)
            robot_extend = 0.35
            robot_z = 0.15
            wafer_location = "robot"
        elif phase_code == "STAGE_LOAD":
            robot_angle = 1.35 * t
            robot_extend = 0.35 + 0.6 * math.sin(t * math.pi)
            robot_z = 0.15 * (1.0 - t)
            wafer_location = "robot" if t < 0.72 else "chuck"
        elif phase_code == "EBEAM_SCAN":
            robot_angle = 0.0
            robot_extend = 0.2
            wafer_location = "chuck"
            beam_active = True
            scan_progress = round(t * 100.0, 1)
            # Serpentine raster scan across 300mm wafer chuck
            rows = 6
            row_f = t * rows
            row_i = min(rows - 1, int(row_f))
            col_t = row_f - row_i
            if row_i % 2 == 1:
                col_t = 1.0 - col_t
            stage_y = -105.0 + (row_i / max(1, rows - 1)) * 210.0
            max_x = math.sqrt(max(100.0, 130.0 * 130.0 - stage_y * stage_y))
            stage_x = -max_x + 2.0 * max_x * col_t
            stage_theta = math.sin(t * math.pi * 2.0) * 1.2
        elif phase_code == "STAGE_UNLOAD":
            robot_angle = 1.35 * (1.0 - t)
            robot_extend = 0.2 + 0.75 * math.sin(t * math.pi)
            robot_z = 0.15 * t
            wafer_location = "chuck" if t < 0.35 else "robot"
        elif phase_code == "ROBOT_RETURN":
            robot_angle = -1.35 * t
            robot_extend = 0.25 + 0.55 * math.sin(t * math.pi)
            robot_z = 0.15 * (1.0 - t)
            wafer_location = "robot" if t < 0.75 else "foup"

        # Simulated sensor telemetry with realistic micro-fluctuations + occasional drift spike
        drift_spike = 1.0 if (self.tick % 47 == 0) else 0.0
        vacuum_torr = round((1.18e-6 + self.rng.uniform(-0.08e-6, 0.12e-6) + drift_spike * 4.5e-6), 9)
        chuck_temp_c = round(22.0 + math.sin(self.tick * 0.08) * 0.06 + self.rng.uniform(-0.02, 0.02) + drift_spike * 0.85, 3)
        beam_current_pa = round(420.0 + self.rng.uniform(-6.0, 6.0) if beam_active else 12.0, 2)
        focus_error_nm = round(self.rng.uniform(-4.5, 4.5) + drift_spike * 28.0, 2)
        stage_vib_nm = round(abs(self.rng.gauss(1.8, 0.5)) + (1.4 if beam_active else 0.3), 2)

        alarm = None
        if drift_spike > 0:
            alarm = {
                "severity": "WARNING",
                "code": "SIM-VAC-DRIFT",
                "message": f"[SIM] 腔室真空度瞬态波动 ({vacuum_torr:.2e} Torr) / 焦距偏移 {focus_error_nm:+.1f} nm",
            }

        # Incremental inspection delta (simulated defect point detected during scan)
        incremental_defect = None
        if beam_active and self.tick % 2 == 0:
            incremental_defect = {
                "xMm": round(stage_x + self.rng.uniform(-8, 8), 2),
                "yMm": round(stage_y + self.rng.uniform(-8, 8), 2),
                "severity": round(self.rng.uniform(0.35, 1.0), 2),
                "defectTag": self.rng.choice(["Particle", "Scratch", "Bridge", "Void"]),
            }

        self.phase_step += 1
        if self.phase_step >= duration:
            self.phase_step = 0
            self.phase_idx = (self.phase_idx + 1) % len(self.PHASES)
            if self.phase_idx == 0:
                self.cycle_count += 1

        return {
            "sourceTag": "SIMULATED_EQUIPMENT",
            "tick": self.tick,
            "cycleCount": self.cycle_count,
            "timestamp": datetime.now(timezone.utc).strftime("%H:%M:%S.%f")[:-3],
            "phase": phase_code,
            "phaseLabel": phase_label,
            "scanProgressPct": scan_progress,
            "beamActive": beam_active,
            "kinematics": {
                "robotBaseAngle": round(robot_angle, 4),
                "robotArmExtend": round(robot_extend, 4),
                "robotZ": round(robot_z, 4),
                "waferLocation": wafer_location,
                "stageX": round(stage_x, 2),
                "stageY": round(stage_y, 2),
                "stageTheta": round(stage_theta, 3),
            },
            "telemetry": {
                "vacuumTorr": vacuum_torr,
                "chuckTempC": chuck_temp_c,
                "beamCurrentPa": beam_current_pa,
                "focusErrorNm": focus_error_nm,
                "stageVibrationNm": stage_vib_nm,
            },
            "incrementalDefect": incremental_defect,
            "alarm": alarm,
        }


def get_secom_frame(index: int) -> dict[str, Any] | None:
    records = data_service.secom_data.get("records", [])
    if not records:
        return None
    rec = records[index % len(records)]
    alarm = None
    if rec["status"] == "FAIL" or rec["anomalyScore"] >= 2.2:
        alarm = {
            "severity": "CRITICAL" if rec["status"] == "FAIL" else "WARNING",
            "code": f"SECOM-{rec['topAnomalySensor']}",
            "message": (
                f"[SECOM 实测] {rec['recordId']} 状态={rec['status']}, "
                f"综合异常分={rec['anomalyScore']:.2f}, 主异常匿名通道={rec['topAnomalySensor']} (Z={rec['topAnomalyZ']:+.2f})"
            ),
        }
    return {
        "sourceTag": "REAL_UCI_SECOM",
        "totalRecords": len(records),
        "record": rec,
        "alarm": alarm,
    }
