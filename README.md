# WaferVision — 基于 WebGL 2.0 的半导体晶圆检测与工业数据可视化平台

**WaferVision** 是一个面向半导体晶圆检测设备的三维工业可视化、数字孪生仿真、AI 缺陷识别与 WebGL 2.0 高性能渲染分析平台。项目完整接入三套真实公开半导体工业数据集，并在浏览器端构建了支持**十万级至百万级晶粒**的六维渲染性能优化基准实验室。

---

## 一、核心功能模块

| 模块 | 数据来源 | 核心能力 |
|---|---|---|
| **批次管理 (`BatchManagement`)** | **WM-811K** (真实晶圆图) | 按批次 Lot、9 类失效模式与良率筛选；支持最多 4 片晶圆二维空间分布同屏对比 |
| **晶圆检测 (`WaferInspection`)** | **WM-811K** (真实晶圆图) | Three.js 三维晶圆与真空承载台；支持晶圆图 / 缺陷散点 / 密度热力图、X 轴实时剖视裁剪、O(1) 网格空间拾取与 `Shift+拖拽` 框选良率统计 |
| **设备仿真 (`EquipmentTwin`)** | **仿真设备遥测 `[SIM]`** | 半导体电子束/光学检测设备三维数字孪生：FOUP 晶圆盒、双臂联动机械臂、晶圆传输动画、XY-θ 花岗岩精密承载台、电子束柱扫描光斑与实时缺陷轨迹 |
| **缺陷分析 (`DefectAnalysis`)** | **Carinthia SEM** (真实显微图) | 4,591 张真实 SEM 缺陷图像浏览（缩放、对比度/亮度、反相）；内置 PyTorch 训练并导出的 **ONNX Runtime** 分类模型，支持单图实时推理、自定义上传与批量推理吞吐基准 |
| **设备监控 (`Monitoring`)** | **UCI SECOM** (真实产线时序) | WebSocket 实时按时间顺序回放 1,567 条真实制造过程记录；支持历史时间轴定位、Top 16 高相关性匿名传感器 Z-Score 监控、异常报警与故障通道定位 |
| **性能分析 (`BenchmarkLab`)** | **WM-811K 多晶圆拼接压力集** | 10K – 1,000K（百万级）晶粒实时 WebGL 压力视口，一键执行 **6 维性能优化对比实验**并导出 Markdown 实测报告 |

---

## 二、真实公开数据集与数据严谨性声明

本项目严格区分不同来源数据集，绝不虚构或混用数据语义：

1. **WM-811K Wafer Map Dataset**（通过 [Infineon/StreamGen](https://github.com/Infineon/StreamGen) 公开标注 Parquet 镜像获取）
   - 矩阵编码：`0 = 非晶圆区域`，`1 = 正常晶粒 (Pass)`，`2 = 失效晶粒 (Fail)`。
   - 覆盖全部 9 类失效模式：`Center`、`Donut`、`Edge-Loc`、`Edge-Ring`、`Loc`、`Random`、`Scratch`、`Near-full`、`none`。
   - 从 40,788 条真实标注记录中分层抽样 180 片代表性晶圆供实时交互，同时在统计图中保留源库真实分布。
2. **Carinthia Semiconductor SEM Defect Dataset**（Zenodo DOI: [`10.5281/zenodo.10696644`](https://zenodo.org/records/10696644)，KAI / Infineon / 萨拉热窝大学）
   - 4,591 张真实半导体生产层扫描电子显微镜（SEM）缺陷图像，共 6 类工业脱敏缺陷类别（`Class_1` – `Class_6`）。
   - **独立性说明**：Carinthia SEM 为独立数据集，绝不冒充 WM-811K 晶圆图中某一颗晶粒的真实显微图。
3. **UCI SECOM Semiconductor Manufacturing Dataset**（[UCI #179](https://archive.ics.uci.edu/dataset/179/secom)，CC BY 4.0）
   - 1,567 条真实制造记录、590 维匿名过程传感器特征、时间戳与 Pass/Fail 标签（Pass=1,463, Fail=104）。
   - **匿名性说明**：传感器特征保持原始编号 `F###`，不将其任意解释为温度、压力或真空度。
4. **仿真设备遥测 (`[SIM]`)**
   - 三维设备数字孪生中的机械臂运动学、腔室真空度、承载台温控、电子束流及聚焦误差均明确标注 `[SIM]` 为仿真设备数据。

---

## 三、技术架构与 6 维 WebGL 渲染性能优化

- **前端**：Vue 3 + TypeScript + Vite + Pinia + Three.js (WebGL 2.0) + 自定义 GLSL Shader + ECharts + Web Worker + TypedArray
- **后端**：Python 3.12 + FastAPI + Uvicorn + WebSocket + NumPy + Pandas + PyTorch + ONNX Runtime
- **测试与工程化**：Pytest（后端 API / ONNX / WebSocket）、Vitest（空间索引单元测试）、Playwright（端到端 WebGL 冒烟测试）、GitHub Actions CI、Docker Compose

### 6 维渲染性能优化基准设计 & 实测结果

在 AMD Radeon WebGL 2.0 (ANGLE) 环境下运行内置自动化 6 维基准套件的实测数据如下（基于真实 WM-811K 晶圆图拼接构造 10万–50万级晶粒阵列）：

| 优化维度 | 基准方案 (Baseline) | 优化方案 (Optimized) | 实测对比结果 |
|---|---|---|---|
| **绘制调用** | 独立 `THREE.Mesh` (2.5K 安全上限) | `THREE.InstancedMesh` (100K) / `THREE.Points` (500K) | Draw Calls **2,501 → 2**（100K @ **61 FPS**，500K 点云 @ **54 FPS**） |
| **大规模内存布局** | 普通 JS Object Array (100K) | `TypedArray` + `BufferGeometry` 复用 (100K) | 内存布局紧凑化（~96B/对象 → 13B/晶粒），支持零拷贝 GPU 上传 |
| **多线程解耦** | 主线程同步解析与建索引 (100K) | **Web Worker** + `Transferable ArrayBuffer` | 主线程阻塞耗时 **14.8 ms → 0.2 ms**（降低 **74×**） |
| **动态数据更新** | 全量 Buffer 重建 (100K) | **GPU Buffer 增量更新** (`addUpdateRange`, 1K 脏晶粒) | 更新延迟 **8.4 ms → 0.2 ms**（加速 **42×**） |
| **着色与高亮** | CPU 逐实例循环计算颜色 (100K) | **自定义 GLSL Shader**（热力图/脉冲/剖视） | 模式切换着色耗时 **26.9 ms → 0.01 ms**（单 Uniform GPU 并行） |
| **空间拾取与 LOD** | O(N) 线性遍历 (100K, 200 次查询) | **O(1) 二维空间网格索引** + 距离自适应 LOD + 分块视锥裁剪 | 200 次拾取耗时 **48.4 ms → 1.7 ms**（加速 **28.5×**） |

### 界面预览

- 3D 晶圆检测视口：`docs/screenshots/01_wafer_inspection_3d.png`
- 批次管理与多晶圆对比：`docs/screenshots/02_batch_comparison.png`
- 半导体检测设备 3D 数字孪生：`docs/screenshots/03_equipment_twin_3d.png`
- Carinthia SEM 缺陷分析与 ONNX 实时推理：`docs/screenshots/04_sem_ai_classification.png`
- UCI SECOM 时序回放与故障定位：`docs/screenshots/05_secom_monitoring.png`
- WebGL 2.0 渲染性能分析实验室：`docs/screenshots/06_webgl_benchmark_lab.png`

---

## 四、快速启动

### 1. 本地开发运行

```bash
# 1) 创建 Python 虚拟环境并安装后端依赖
python -m venv .venv
# Windows: .venv\Scripts\activate  |  Linux/macOS: source .venv/bin/activate
pip install -r backend/requirements.txt python-multipart

# 2) （可选）重新拉取与预处理三套真实公开数据集，并训练导出 ONNX 模型
python scripts/prepare_datasets.py
python scripts/train_carinthia_onnx.py

# 3) 启动 FastAPI 后端 (默认端口 8000)
cd backend
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload

# 4) 新终端启动 Vue 3 + Vite 前端 (默认端口 5173)
cd frontend
npm install
npm run dev
```

访问 `http://localhost:5173` 即可进入 WaferVision 工业控制台。

### 2. Docker Compose 一键部署

```bash
docker compose up --build
```

### 3. 自动化测试

```bash
# 后端 Pytest 集成测试（API + ONNX Runtime + WebSocket）
pytest backend/tests -v

# 前端 TypeScript 检查 + Vitest 单元测试 + 生产构建
cd frontend
npm run typecheck
npm run test:unit
npm run build

# Playwright 端到端测试（需先启动前后端服务）
npx playwright test
```
