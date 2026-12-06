// 跨页面会话数据（内存态；工艺卡/工艺库读取最近一次仿真与对比）
import type { RunSummary, SchemeMetric } from '../core/types';

class Session {
  lastRun: RunSummary | null = null;
  lastCompare: SchemeMetric[] | null = null;
  determinism: { equal: boolean; hashA: string; hashB: string; msA: number; msB: number } | null = null;
  benchmark: { layers: number; wallMs: number; hash: string; maxT: number; risk: number } | null = null;
  focusLayer: number | null = null;
}

export const session = new Session();
