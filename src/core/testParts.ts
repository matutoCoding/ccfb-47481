// ============================================================
// 五个自研航空金属打印测试零件 (确定性参数化网格, 单位 mm)。
// 设计目标: 覆盖典型 LPBF 失效场景 —— 变向翘曲/开裂、悬垂、
// 薄壁、孔系、热累积; 所有零件 z 向从 0 起, 可直接切层。
// 零件之间的组合体素只在面处接触、不发生体积重叠,
// 保证通用 STL 切片器的扫描线奇偶填充正确。
// ============================================================

import earcut from 'earcut';
import type { MeshData, Vec2 } from './types';
import { mulberry32 } from './mathutil';

type P3 = [number, number, number];

export class MeshBuilder {
  tris: number[] = [];

  tri(a: P3, b: P3, c: P3): void {
    this.tris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  }

  quad(a: P3, b: P3, c: P3, d: P3): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  /** 轴对齐长方体 (中心 cx,cy,cz, 全尺寸 sx,sy,sz) */
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): void {
    const x0 = cx - sx / 2, x1 = cx + sx / 2;
    const y0 = cy - sy / 2, y1 = cy + sy / 2;
    const z0 = cz - sz / 2, z1 = cz + sz / 2;
    // 底面 z0
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]);
    // 顶面 z1
    this.quad([x0, y0, z1], [x0, y1, z1], [x1, y1, z1], [x1, y0, z1]);
    // 侧面
    this.quad([x0, y0, z0], [x0, y0, z1], [x1, y0, z1], [x1, y0, z0]); // y0
    this.quad([x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [x0, y1, z0]); // y1
    this.quad([x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]); // x0
    this.quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]); // x1
  }

  /**
   * 沿任意轴拉伸 2D 轮廓 (含孔)。
   * @param outer 外轮廓 (u,v)
   * @param holes 孔轮廓数组
   * @param map  (u,v,w) -> 世界坐标, w 为拉伸轴坐标
   * @param w0,w1 拉伸起止
   */
  extrudeProfile(
    outer: Vec2[],
    holes: Vec2[][],
    map: (u: number, v: number, w: number) => P3,
    w0: number,
    w1: number,
  ): void {
    // ---- 端盖三角化 (earcut, 带孔) ----
    const data: number[] = [];
    const holeIdx: number[] = [];
    for (const p of outer) data.push(p.x, p.y);
    for (const h of holes) {
      holeIdx.push(data.length / 2);
      for (const p of h) data.push(p.x, p.y);
    }
    const idx = earcut(data, holeIdx, 2);
    for (const w of [w0, w1]) {
      for (let k = 0; k < idx.length; k += 3) {
        const ia = idx[k], ib = idx[k + 1], ic = idx[k + 2];
        this.tri(map(data[ia * 2], data[ia * 2 + 1], w),
                map(data[ib * 2], data[ib * 2 + 1], w),
                map(data[ic * 2], data[ic * 2 + 1], w));
      }
    }
    // ---- 侧壁: 外轮廓 + 每个孔 ----
    const addWall = (loop: Vec2[], flip: boolean) => {
      const n = loop.length;
      for (let i = 0; i < n; i++) {
        const a = loop[i], b = loop[(i + 1) % n];
        const a0 = map(a.x, a.y, w0), b0 = map(b.x, b.y, w0);
        const a1 = map(a.x, a.y, w1), b1 = map(b.x, b.y, w1);
        if (!flip) this.quad(a0, b0, b1, a1);
        else this.quad(a0, a1, b1, b0);
      }
    };
    addWall(outer, false);
    for (const h of holes) addWall(h, true);
  }

  /** 沿 Z 轴圆柱/圆管 (圆心 cx,cy, z0..z1; rInner>0 为管) */
  tubeZ(cx: number, cy: number, rOut: number, rIn: number, z0: number, z1: number, seg = 40): void {
    const outer: Vec2[] = [];
    const inner: Vec2[] = [];
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      outer.push({ x: cx + Math.cos(a) * rOut, y: cy + Math.sin(a) * rOut });
      inner.push({ x: cx + Math.cos(a) * rIn, y: cy + Math.sin(a) * rIn });
    }
    this.extrudeProfile(outer, rIn > 0 ? [inner] : [], (u, v, w) => [u, v, w], z0, z1);
  }

  /** 放样: 多个同点数环 (世界坐标 P3[]) 之间铺四边形 + 端盖扇形 */
  loft(rings: P3[][], capStart = true, capEnd = true): void {
    for (let r = 0; r < rings.length - 1; r++) {
      const a = rings[r], b = rings[r + 1];
      const n = a.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        this.quad(a[i], a[j], b[j], b[i]);
      }
    }
    const fan = (ring: P3[], flip: boolean) => {
      const c: P3 = [
        ring.reduce((s, p) => s + p[0], 0) / ring.length,
        ring.reduce((s, p) => s + p[1], 0) / ring.length,
        ring.reduce((s, p) => s + p[2], 0) / ring.length,
      ];
      for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length;
        if (flip) this.tri(c, ring[j], ring[i]);
        else this.tri(c, ring[i], ring[j]);
      }
    };
    if (capStart) fan(rings[0], true);
    if (capEnd) fan(rings[rings.length - 1], false);
  }

  build(id: string, name: string): MeshData {
    return { id, name, tris: new Float32Array(this.tris) };
  }
}

/** 圆轮廓 */
function circle(cx: number, cy: number, r: number, seg = 40): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return pts;
}

function rect(x0: number, y0: number, x1: number, y1: number): Vec2[] {
  return [
    { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
  ];
}

// ------------------------------------------------------------
// 零件 1: 航空角形安装支架 (L 支架 + 减重孔 + 双加强筋 + 孔台)
// 平放(0°)层截面大、悬垂少; 竖放(90°)层高翻倍、筋板悬垂 → 翘曲差异大
// ------------------------------------------------------------
function buildBracket(): MeshData {
  const b = new MeshBuilder();
  // 底板 90 x 60 x 6, 4 个安装通孔 r4
  const baseOuter = rect(-45, -30, 45, 30);
  const baseHoles = [
    circle(-35, -20, 4, 24), circle(35, -20, 4, 24),
    circle(-35, 20, 4, 24), circle(35, 20, 4, 24),
  ];
  b.extrudeProfile(baseOuter, baseHoles, (u, v, w) => [u, v, w], 0, 6);

  // 立式腹板: XZ 平面轮廓 (u=x, v=z), 沿 Y 拉伸 y 22..30 (贴底板后缘)
  const webOuter = rect(-40, 6, 40, 54);
  const webHoles = [
    circle(0, 33, 10, 48),          // 中央减重/走线孔
    circle(-25, 30, 5, 28),         // 两侧小孔
    circle(25, 30, 5, 28),
  ];
  b.extrudeProfile(webOuter, webHoles, (u, v, w) => [u, w, v], 22, 30);

  // 中央孔台 (环套, 只凸出于腹板前侧 y 12..22, 与腹板在 y=22 面接触)
  const bossOuter = circle(0, 33, 14, 48);
  const bossInner = circle(0, 33, 10, 48);
  b.extrudeProfile(bossOuter, [bossInner], (u, v, w) => [u, w, v], 12, 22);

  // 双三角加强筋 (YZ 三角轮廓: 竖直边贴腹板前面 y=22, 水平边贴底板顶面 z=6)
  const ribProfile: Vec2[] = [
    { x: 22, y: 6 },    // (u=y, v=z) 底板上、腹板处
    { x: 22, y: 38 },   // 沿腹板向上
    { x: -10, y: 6 },   // 向前伸到底板
  ];
  for (const xc of [-28, 28]) {
    b.extrudeProfile(ribProfile, [], (u, v, w) => [w, u, v], xc - 3, xc + 3);
  }
  return b.build('part-bracket', '航空角形支架');
}

// ------------------------------------------------------------
// 零件 2: 涡轮叶片 (带榫根 + 扭转变截面翼型放样)
// 细长扭转件: 竖直打印截面小、层高 ~55mm; 倾斜摆放时每层截面
// 面积与扫描路径显著变化, 梯度/热累积对比最强烈
// ------------------------------------------------------------
function airfoilRing(z: number, chord: number, thick: number, twistDeg: number, sweepX: number, seg = 28): P3[] {
  const ring: P3[] = [];
  const tw = (twistDeg * Math.PI) / 180;
  const ct = Math.cos(tw), st = Math.sin(tw);
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    // 翼型近似: 弦向 x = chord/2 * cos(a); 厚度向 y = thick/2 * sin(a) * (0.75+0.25*cos?)
    const lx = (chord / 2) * Math.cos(a);
    const ly = (thick / 2) * Math.sin(a) * (1 + 0.18 * Math.cos(a));
    // 扭转 + 后掠
    const x = sweepX + lx * ct - ly * st;
    const y = lx * st + ly * ct;
    ring.push([x, y, z]);
  }
  return ring;
}

function buildBlade(): MeshData {
  const b = new MeshBuilder();
  // 榫根 ( fir-tree 近似为阶梯块, 逐级面接触 )
  b.box(0, 0, 5, 34, 22, 10);          // 根座 z 0..10
  b.box(0, 0, 13, 26, 16, 6);          // 榫头 z 10..16
  b.box(0, 0, 17.5, 20, 12, 3);        // 颈 z 16..19
  // 翼型放样: z 19 -> 57, 弦长 26 -> 12, 厚度 7 -> 2.6, 扭转 +18° -> -14°, 后掠 0 -> 7
  const rings: P3[][] = [];
  const N = 9;
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    const z = 19 + t * 38;
    const chord = 26 - t * 14;
    const thick = 7 - t * 4.4;
    const twist = 18 - t * 32;
    const sweep = t * 7;
    rings.push(airfoilRing(z, chord, thick, twist, sweep));
  }
  b.loft(rings, true, true);
  // 叶冠 (顶部小平台, 坐在叶尖 z=57 之上)
  b.box(7, 0, 58.5, 16, 7, 3);
  return b.build('part-blade', '涡轮叶片');
}

// ------------------------------------------------------------
// 零件 3: 带孔法兰盘 (圆盘 + 中央通孔 + 8 螺栓孔 + 凸起毂 + 加强环)
// 对称件: 0° 平放最稳; 倾斜后孔系层截面变椭圆、支撑需求上升
// ------------------------------------------------------------
function buildFlange(): MeshData {
  const b = new MeshBuilder();
  // 法兰盘 r=42, 厚 8 (z 0..8), 中央孔 r=14, 8 个螺栓孔 r=4.2 在节圆 r=32
  const outer = circle(0, 0, 42, 64);
  const holes: Vec2[][] = [circle(0, 0, 14, 48)];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    holes.push(circle(Math.cos(a) * 32, Math.sin(a) * 32, 4.2, 24));
  }
  b.extrudeProfile(outer, holes, (u, v, w) => [u, v, w], 0, 8);
  // 凸起毂: 环 rOut 22 / rIn 14, z 8.. 20 (与盘顶面接触)
  b.extrudeProfile(circle(0, 0, 22, 56), [circle(0, 0, 14, 48)], (u, v, w) => [u, v, w], 8, 20);
  // 毂顶法兰边 r 26 厚 4 z 20..24 (带中央孔)
  b.extrudeProfile(circle(0, 0, 26, 56), [circle(0, 0, 14, 48)], (u, v, w) => [u, v, w], 20, 24);
  return b.build('part-flange', '带孔法兰盘');
}

// ------------------------------------------------------------
// 零件 4: 蜂窝点阵面板 (底板 + 六角蜂窝芯 + 上面板)
// 大量薄壁与悬空蜂窝壁: 热累积与未熔合/过热敏感, 适合缺陷预警演示
// ------------------------------------------------------------
function hexCell(cx: number, cy: number, r: number): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return pts;
}

function buildHoneycomb(): MeshData {
  const b = new MeshBuilder();
  // 底板 84 x 72 x 4
  b.extrudeProfile(rect(-42, -36, 42, 36), [], (u, v, w) => [u, v, w], 0, 4);
  // 蜂窝芯: 六角管 (外 r=7, 内 r=5.6 → 壁厚 1.4), 中心按六角密排
  const rOut = 7, rIn = 5.6;
  const dx = Math.sqrt(3) * rOut;          // 水平间距
  const dy = 1.5 * rOut;                   // 行间距
  const rnd = mulberry32(20240607);
  let count = 0;
  for (let row = -3; row <= 3; row++) {
    for (let col = -4; col <= 4; col++) {
      const cx = col * dx + (row % 2 !== 0 ? dx / 2 : 0);
      const cy = row * dy;
      if (Math.abs(cx) > 36 || Math.abs(cy) > 30) continue;
      // 确定性的少量高度差 (工艺几何真实感); 最高芯顶 z=22 与上面板底面接触, 不重叠
      const h = 14 + Math.floor(rnd() * 3) * 2;
      b.extrudeProfile(hexCell(cx, cy, rOut), [hexCell(cx, cy, rIn)], (u, v, w) => [u, v, w], 4, 4 + h);
      count++;
    }
  }
  // 上面板 80 x 68 x 2, 盖在蜂窝顶 (z 22..24 取最高芯 22)
  b.extrudeProfile(rect(-40, -34, 40, 34), [], (u, v, w) => [u, v, w], 22, 24);
  // count 仅用于元信息挂在 name? 这里通过 tris 规模体现
  void count;
  return b.build('part-honeycomb', '蜂窝点阵面板');
}

// ------------------------------------------------------------
// 零件 5: 悬臂散热梁 (根部安装块 + 长悬臂 + 7 片散热翅片)
// 水平摆放时长悬臂无支撑→严重翘曲/开裂风险; 倾斜 30~45° 后
// 悬垂长度缩短、支撑减少, 是"同件换方向"故事的核心件
// ------------------------------------------------------------
function buildCantilever(): MeshData {
  const b = new MeshBuilder();
  // 根部安装块 24(X) x 44(Y) x 26(Z), 位于 x -46..-22, 带 2 个安装通孔 (沿 Z)
  b.extrudeProfile(
    rect(-46, -22, -22, 22),
    [circle(-34, -12, 3.5, 24), circle(-34, 12, 3.5, 24)],
    (u, v, w) => [u, v, w], 0, 26,
  );
  // 悬臂梁: 长 78 (x -22..56), 宽 20 (y -10..10), 厚 8 (z 14..22)
  // 与根块在 x=-22 面接触 (根块 z 0..26 覆盖)
  b.box(17, 0, 18, 78, 20, 8);
  // 梁下加强筋 (三角, YZ? 沿 X 长筋): 剖面 XZ? 筋沿梁长方向, 剖面在 XZ, 宽沿 Y
  const ribXZ: Vec2[] = [
    { x: -22, y: 14 },  // (u=x, v=z) 梁底与根交接
    { x: -22, y: 6 },   // 向下? 根块只到 x=-22... 筋应贴根块右侧面向下
    { x: 6, y: 14 },    // 沿梁底向前
  ];
  // 该三角在 x-z 平面, 沿 Y 拉伸 y -3..3
  b.extrudeProfile(ribXZ, [], (u, v, w) => [u, w, v], -3, 3);
  // 7 片散热翅片: 沿 X 向立片, 厚 1.6 (Y), 高 18 (z 22..40), 长 60 (x -14..46)
  for (let i = 0; i < 7; i++) {
    const y = -9 + i * 3;
    b.box(16, y, 31, 60, 1.6, 18);
  }
  // 翅片顶端横向连接条 (坐在翅片顶上 z=40..41.6, 面接触)
  b.box(16, 0, 40.8, 60, 20, 1.6);
  return b.build('part-cantilever', '悬臂散热梁');
}

// ------------------------------------------------------------
// 注册表
// ------------------------------------------------------------

export interface TestPartDef {
  id: string;
  name: string;
  category: string;
  story: string;
  /** 推荐演示摆放 (度) */
  suggestedAngle: number;
  /** 默认材料 */
  materialId: string;
  build: () => MeshData;
}

export const TEST_PARTS: TestPartDef[] = [
  {
    id: 'part-bracket',
    name: '航空角形支架',
    category: '承力支架',
    story: 'L 形支架带减重孔与加强筋: 平放层截面大、受热均匀; 竖放后腹板逐层堆叠、筋板悬垂, 最高梯度与翘曲风险显著上升。',
    suggestedAngle: 0,
    materialId: 'ti64',
    build: buildBracket,
  },
  {
    id: 'part-blade',
    name: '涡轮叶片',
    category: '复杂曲面',
    story: '扭转翼型 + 榫根的细长件: 竖直打印层高约 56mm、截面小而路径长; 倾斜摆放改变每层截面与热累积, 是变向开裂的典型。',
    suggestedAngle: 15,
    materialId: 'tc11',
    build: buildBlade,
  },
  {
    id: 'part-flange',
    name: '带孔法兰盘',
    category: '孔系回转件',
    story: '中央通孔 + 8 螺栓孔 + 凸毂: 0° 平放最稳; 倾斜后圆孔在切片中变椭圆、孔边悬垂需要支撑, 孔周易出现未熔合。',
    suggestedAngle: 0,
    materialId: '316l',
    build: buildFlange,
  },
  {
    id: 'part-honeycomb',
    name: '蜂窝点阵面板',
    category: '薄壁点阵',
    story: '数十个六角薄壁管 + 上下板: 薄壁热容量小、扫描路径密, 易局部过热; 层间热量在点阵中累积, 缺陷预警重点件。',
    suggestedAngle: 0,
    materialId: 'alsi10mg',
    build: buildHoneycomb,
  },
  {
    id: 'part-cantilever',
    name: '悬臂散热梁',
    category: '悬臂悬垂',
    story: '长悬臂 + 翅片: 水平摆放时长 78mm 悬臂无支撑, 热梯度导致翘曲开裂; 摆到 30°~45° 后悬垂投影缩短、支撑用量下降。',
    suggestedAngle: 35,
    materialId: 'in718',
    build: buildCantilever,
  },
];

const cache = new Map<string, MeshData>();

/** 获取内置测试零件网格 (带缓存, 保证同一 id 多次取用是同一确定性数据) */
export function getTestPart(id: string): MeshData {
  const hit = cache.get(id);
  if (hit) return hit;
  const def = TEST_PARTS.find((p) => p.id === id) ?? TEST_PARTS[0];
  const mesh = def.build();
  cache.set(def.id, mesh);
  return mesh;
}

export function getTestPartDef(id: string): TestPartDef {
  return TEST_PARTS.find((p) => p.id === id) ?? TEST_PARTS[0];
}
