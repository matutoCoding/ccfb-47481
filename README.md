# LPBF SIM STUDIO — 激光选区熔化熔池与层间温度仿真系统

面向金属 3D 打印（LPBF / SLM）工艺工程师的浏览器仿真工作台：
**同一零件换摆放方向导致翘曲开裂**是核心痛点，本系统在打印前提供
STL 切层、摆放/支撑设计、扫描策略、逐层温度场与熔池推演、缺陷预警、
摆放方案对比与工艺库（IndexedDB）/工艺卡导出的完整闭环。

- **技术栈**：TypeScript 5 + Vite 5，零运行时框架依赖；UI 与渲染全部手写
- **WebGPU**：温度场（r32float 纹理 + WGSL 热色阶/缺陷叠层）与
  Rosenthal 熔池特写（WGSL 逐像素解析解）；无 WebGPU 时自动降级 Canvas2D
- **确定性内核**：纯 TypeScript 热求解，核心不使用 `Math.random`/`Date`，
  固定循环顺序 —— **同参数结果逐位一致**（自检对两次运行的全部层温度场
  做逐浮点比对）
- **性能**：1000 层推演内核约 4 秒（Node/浏览器同内核，预算 180 秒）；
  1350 层支架在浏览器端含路径生成约 8–11 秒

## 快速开始

```bash
npm install
npm run gen-parts     # 生成 5 个测试零件的 STL 到 public/parts/（已附带产物）
npm run dev           # 开发服务器 http://127.0.0.1:5180
npm run build        # tsc 类型检查 + vite 构建到 dist/
npm run preview      # 预览构建产物（默认 4173，可用 --port 5190）

npm run selftest      # 内核自检：STL 解析/切片、确定性、参数趋势、方向敏感性、熔池模型
npm run bench         # 五零件计时 + 1000 层压力测试 + 参数标定扫描
```

浏览器建议使用 Edge / Chrome 113+（Windows 上本机 Edge 158 已验证 WebGPU）。
应用启动时会通过真实 STL 解析管线加载 `public/parts/*.stl`；
也可在「零件」页拖入自己的 STL（二进制 / ASCII 均可）。

## 六个页面

| 路由 | 页面 | 能力 |
|---|---|---|
| `#/parts` | 零件 | 5 个自研航空测试件（支架/涡轮叶片/法兰/蜂窝点阵/悬臂散热梁）、STL 导入拖拽、网格缩略图、中层切片、自动层数 |
| `#/placement` | 摆放 | 绕 X/Y/Z 角度（0–90° 预设）、线/网格/块状支撑（间距/厚度/临界角/密度）、可拖拽 3D 预览、悬垂面积/支撑统计、**5 方案最高温/梯度/风险对比**与推荐 |
| `#/scan` | 扫描策略 | 条带 / 棋盘 / 轮廓（多道+内偏+可选填充）、功率/速度/层厚/间距/扫描角/层间旋转/预热/网格分辨率、VED 能量密度、Rosenthal 熔池尺寸、策略路径预览 |
| `#/sim` | 热仿真 | 异步逐层推演（进度/取消）、WebGPU 层温度场+缺陷红叠层+路径/激光动画、层滑杆与自动播放、WebGPU 熔池特写与激光沿路径播放、逐层曲线、**同参数一致性校验**、保存/导出 |
| `#/defects` | 缺陷预警 | 风险仪表、跨层缺陷聚合图、逐层缺陷柱图（点击跳层）、最差 12 层明细表、规则化工艺建议 |
| `#/library` | 工艺库 | IndexedDB 持久化工艺记录（含缩略图/指纹/指标）、载入参数、导出 HTML 工艺卡（可打印 PDF）、导出 JSON、删除 |

工艺卡为自包含 HTML（参数表 + 仿真结论 + 温度场缩略图 + 指纹 + 打印样式），
通过 Blob 下载，可直接交付车间或另存 PDF。

## 五个测试零件（`src/core/testParts.ts`，确定性参数化网格）

1. **航空角形支架** `part-bracket`（TC4）：底板 4 安装孔 + 带减重孔腹板 + 孔台 + 双加强筋
2. **涡轮叶片** `part-blade`（TC11）：榫根阶梯块 + 9 截面扭转/后掠翼型放样 + 叶冠
3. **带孔法兰盘** `part-flange`（316L）：64 段圆盘 + 中央通孔 + 8 螺栓孔 + 凸毂/顶法兰
4. **蜂窝点阵面板** `part-honeycomb`（AlSi10Mg）：底板 + 约 25 个六角薄壁管（确定性高度差）+ 上面板
5. **悬臂散热梁** `part-cantilever`（Inconel 718）：带孔根部块 + 78mm 长悬臂 + 三角筋 + 7 翅片 + 顶连接条（变向翘曲核心案例，建议 35°）

`npm run gen-parts` 用同一套几何写出二进制 STL；应用与自检均走 `parseSTL → sliceMeshAtZ` 管线。

## 架构

```
src/
  core/                  # 纯 TypeScript 确定性内核（无 DOM/WebGPU 依赖，可在 Node 运行）
    types.ts             # 全部数据契约
    mathutil.ts          # 旋转/落板、FNV 指纹、稳定序列化、折线采样
    materials.ts         # 5 种合金热物性与工艺窗口
    stl.ts               # 二进制/ASCII STL 解析与二进制写出
    testParts.ts         # 5 个测试零件 + MeshBuilder（earcut 带孔三角化）
    support.ts           # 悬垂检测 + 线/网格/块支撑生成 + 层面积估计
    slicer.ts            # 三角面∩层平面 → 线段 → 扫描线奇偶栅格 → 条带/棋盘/轮廓路径
    build.ts             # 摆放变换+支撑+单层路径复算（UI 与内核共用）
    thermal.ts           # ThermalEngine：剂量场→非均质显式扩散→层间携带→缺陷判定；
                         # Rosenthal 熔池解析；runSimulation(同步)/runSimulationAsync
  render/
    colormap.ts          # 热色 LUT、世界→画布拟合、缩略图
    heatView.ts          # WebGPU 温度场 + WGSL 热色/缺陷着色（Canvas2D 兜底 + 路径叠加）
    poolView.ts          # WebGPU Rosenthal 熔池 + Canvas2D 兜底 + LayerLaserPlayer
    preview3d.ts         # Canvas2D 正交 3D 预览（画家算法/拖拽）、切片/路径/缺陷图
  db/library.ts          # IndexedDB CRUD
  export/card.ts         # HTML 工艺卡 / JSON 导出
  ui/                    # h() DOM 工具、表单控件、Toast/Modal、SVG 图表
  pages/                 # parts / placement / scan / sim / defects / library
  state.ts               # 全局 store、localStorage 配置、仿真/对比/保存编排
  main.ts                # 外壳 + 哈希路由 + 启动加载
scripts/
  gen-parts.ts  selftest.ts  bench.ts  calib.ts
  smoke-browser.mjs      # CDP 无头 Edge 全页冒烟（WebGPU/控制台/截图）
  smoke-interact.mjs     # CDP 交互冒烟（五方案对比 + 工艺库保存）
```

### 热模型（简化但自洽的多尺度模型）

- 宏观 2.5D 网格（约最长边 / 96，正方形细胞，~5k–9k 细胞）承载层间温度；
- 矢量扫描路径使用真实 hatch 间距（0.06–0.3mm），沿路径按网格半步长采样，
  线能量 `P·dl/v` 经物理尺度高斯核（σ=0.8mm）样条为剂量场；
- 剂量按材料 `ρ·cp·cell²·dz` 柱体热容量与标定增益换算温升；
- 每层 22 次显式五点扩散（D=0.2 稳定），实体/粉末非均质电导（边界低导）；
- 层间按 0.55 留存系数携带温度（模拟向已固化层/基板的三维导热损失），
  因此千层累积有界且后期层温抬升可见；
- 缺陷：层温度场 ≥ `material.tOver` → 过热（红）；< `material.tm` → 未熔合（橙红斜纹）；
- 熔池特写使用 Rosenthal 移动点源解析解
  `ΔT = ηP/(2πkR)·exp(-v/(2α)·(R+a))`，TS 侧计算池长/宽/深读数，WGSL 同公式渲染。

标定常数集中在 `thermal.ts` 顶部，`scripts/calib.ts` 可扫描增益与工况分离度。

### 确定性保证

- 内核所有遍历顺序固定（层 → 三角形 → 路径 → 段 → 采样 → 核条目）；
- 几何哈希 + 全部参数 + 网格/层数进入 `configFingerprint`；
- 每层指标、累计缺陷图、每层温度场字节哈希进入结果 `checksum`（FNV-1a）；
- `npm run selftest` 验证两次运行 checksum 相同且全部层 Float32 场逐位相等；
- 浏览器冒烟中三次独立页面运行得到同一指纹 `bcf389d1`（支架默认方案）。

## 已验证

- `npm run build`（tsc strict + vite）通过；
- `npm run selftest` 全部 PASS（含确定性、趋势单调性、方向敏感性、熔池尺寸区间）；
- `npm run bench`：1000 层压力测试约 3.9s（预算 180s）；五零件全流程 5–10s；
- CDP 无头 Edge 158 + WebGPU：六个页面渲染、1350 层自动推演、双 WebGPU 视图
  零控制台错误；五方案对比与 IndexedDB 保存/列表交互通过。

> 本系统为工艺前评估与方案对比工具，热模型为简化降阶模型，
> 不替代正式工艺认证、热-力有限元与实际金相/力学试验。
