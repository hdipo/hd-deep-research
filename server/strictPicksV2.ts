import type {
  LockedCallSection,
  LockedSystemCall,
  StrictPicksFunnelSummary,
  StrictPicksSkipLogEntry,
} from '../src/types.ts';
import { getLockedCallsConfig, type LockedCallsConfig } from './lockedCallsConfig.ts';

/**
 * PART 5: STRICT PICKS (flag STRICT_PICKS_ENABLED, default OFF)
 *
 * Pipeline from 500-stock universe:
 *   1) Liquidity & Safety: turnover >= ₹20 Cr/day, skip ASM/GSM & circuit-locked stocks.
 *   2) Quality: close > 20/50/200 EMA, 3M return > Nifty 3M, MACD bullish (hist > 0),
 *      RSI 45–65, price within 3% of 20 EMA, R:R >= 1:2 (SL/Target formula NEVER touched).
 *   3) Rank & Pick: TOP 3 NEW calls per day (halved when Nifty < 50 EMA).
 *   4) Portfolio Limits: Total OPEN max 10 (Long + Swing combined, config), max 2 per sector.
 *      When limit is full -> skip new calls, NEVER remove/evict existing OPEN calls.
 *   5) Funnel & Skip Logs: 500 > liquidity > quality > top 3 + per-reason skip counts & log.
 */

export type StrictSkipReasonCode =
  | 'NO_MARKET_DATA'
  | 'LOW_LIQUIDITY'
  | 'ASM_GSM'
  | 'CIRCUIT_LOCKED'
  | 'BELOW_EMA_TREND'
  | 'UNDERPERFORMING_NIFTY_3M'
  | 'MACD_NOT_BULLISH'
  | 'RSI_OUT_OF_RANGE'
  | 'FAR_FROM_20EMA'
  | 'RR_BELOW_MIN'
  | 'ALREADY_OPEN'
  | 'TOTAL_OPEN_LIMIT_REACHED'
  | 'SECTOR_LIMIT_REACHED'
  | 'DAILY_CAP_REACHED';

export interface StrictLiquidityInput {
  symbol: string;
  avgTurnoverCr: number;
  dayChangePct: number;
  dayHigh?: number;
  dayLow?: number;
  asmGsmSymbols?: ReadonlySet<string>;
  asmGsmFeedAvailable?: boolean;
  isCircuitFlagged?: boolean;
}

export interface StrictQualityInput {
  symbol: string;
  close: number;
  ema20: number;
  ema50: number;
  ema200: number;
  ret3M: number;
  niftyRet3M: number;
  macdHist: number;
  rsi14: number;
  rrValue: number;
}

export interface StrictRankedCandidate<T = unknown> {
  symbol: string;
  sector: string;
  section: LockedCallSection;
  rankScore: number;
  payload: T;
}

export interface StrictGateResult {
  passed: boolean;
  reasonCode?: StrictSkipReasonCode;
  detail?: string;
}

export interface StrictSelectionResult<T = unknown> {
  selected: StrictRankedCandidate<T>[];
  skipped: StrictPicksSkipLogEntry[];
  effectiveDailyCap: number;
  dailyRemainingSlots: number;
  totalOpenBefore: number;
  totalOpenAfter: number;
}

/**
 * Feature flag for PART 5: STRICT_PICKS_ENABLED (default OFF).
 */
export function isStrictPicksEnabled(
  override?: boolean,
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  if (typeof override === 'boolean') return override;
  return env.STRICT_PICKS_ENABLED === 'true';
}

export function normalizeStrictSymbol(symbol: string): string {
  return String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '');
}

export function normalizeStrictSector(sector: string | undefined | null): string {
  const s = String(sector || '').trim().toUpperCase();
  return s || 'OTHER';
}

export function toIstDateKeyStrict(isoOrMs: string | number | Date): string {
  const d = isoOrMs instanceof Date ? isoOrMs : new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/**
 * Stage 1: Liquidity & Surveillance Gate
 * - Turnover < ₹20 Cr (config) -> skip LOW_LIQUIDITY
 * - NSE ASM/GSM surveillance -> skip ASM_GSM
 * - Circuit-locked (flat high-low with large move OR extreme move >= 19.5% OR explicit flag) -> skip CIRCUIT_LOCKED
 */
export function evaluateStrictLiquidityGateV2(
  input: StrictLiquidityInput,
  config?: Partial<LockedCallsConfig>
): StrictGateResult {
  const cfg = getLockedCallsConfig(config);
  const sym = normalizeStrictSymbol(input.symbol);

  if (!Number.isFinite(input.avgTurnoverCr) || input.avgTurnoverCr < cfg.STRICT_MIN_TURNOVER_CR) {
    return {
      passed: false,
      reasonCode: 'LOW_LIQUIDITY',
      detail: `${sym}: Turnover ₹${Number.isFinite(input.avgTurnoverCr) ? input.avgTurnoverCr.toFixed(1) : '0.0'} Cr < ₹${cfg.STRICT_MIN_TURNOVER_CR} Cr`,
    };
  }

  if (input.asmGsmFeedAvailable !== false && input.asmGsmSymbols && input.asmGsmSymbols.has(sym)) {
    return {
      passed: false,
      reasonCode: 'ASM_GSM',
      detail: `${sym}: NSE ASM/GSM surveillance list me hai`,
    };
  }

  const hasRange =
    typeof input.dayHigh === 'number' &&
    typeof input.dayLow === 'number' &&
    input.dayHigh > 0 &&
    input.dayLow > 0;
  const flatCircuit =
    hasRange &&
    (Math.abs((input.dayHigh as number) - (input.dayLow as number)) / (input.dayHigh as number)) * 100 <=
      cfg.STRICT_CIRCUIT_FLAT_RANGE_PCT &&
    Math.abs(input.dayChangePct) >= cfg.STRICT_CIRCUIT_MIN_MOVE_PCT;
  const extremeCircuit = Math.abs(input.dayChangePct) >= cfg.STRICT_CIRCUIT_EXTREME_MOVE_PCT;

  if (input.isCircuitFlagged || flatCircuit || extremeCircuit) {
    return {
      passed: false,
      reasonCode: 'CIRCUIT_LOCKED',
      detail: `${sym}: Circuit lock detected (${input.dayChangePct >= 0 ? '+' : ''}${input.dayChangePct.toFixed(2)}%)`,
    };
  }

  return { passed: true };
}

/**
 * Stage 2: Strict Quality Gate
 * - close > 20/50/200 EMA
 * - 3M return > Nifty 3M return
 * - MACD bullish (macdHist > 0)
 * - RSI 45–65 (config)
 * - Price within 3% of 20 EMA (config)
 * - R:R >= 1:2 (config; SL/Target formula stays completely untouched!)
 */
export function evaluateStrictQualityGateV2(
  input: StrictQualityInput,
  config?: Partial<LockedCallsConfig>
): StrictGateResult {
  const cfg = getLockedCallsConfig(config);
  const sym = normalizeStrictSymbol(input.symbol);

  if (
    !Number.isFinite(input.close) ||
    input.close <= 0 ||
    !Number.isFinite(input.ema20) ||
    !Number.isFinite(input.ema50) ||
    !Number.isFinite(input.ema200) ||
    input.ema20 <= 0
  ) {
    return {
      passed: false,
      reasonCode: 'NO_MARKET_DATA',
      detail: `${sym}: EMA/price data incomplete`,
    };
  }

  if (!(input.close > input.ema20 && input.close > input.ema50 && input.close > input.ema200)) {
    return {
      passed: false,
      reasonCode: 'BELOW_EMA_TREND',
      detail: `${sym}: Close (₹${input.close.toFixed(1)}) 20/50/200 EMA ke upar nahi hai`,
    };
  }

  if (!(input.ret3M > input.niftyRet3M)) {
    return {
      passed: false,
      reasonCode: 'UNDERPERFORMING_NIFTY_3M',
      detail: `${sym}: 3M return (${input.ret3M.toFixed(1)}%) Nifty 3M (${input.niftyRet3M.toFixed(1)}%) se kam`,
    };
  }

  if (!(input.macdHist > 0)) {
    return {
      passed: false,
      reasonCode: 'MACD_NOT_BULLISH',
      detail: `${sym}: MACD histogram (${input.macdHist.toFixed(2)}) bullish nahi hai`,
    };
  }

  if (input.rsi14 < cfg.STRICT_RSI_MIN || input.rsi14 > cfg.STRICT_RSI_MAX) {
    return {
      passed: false,
      reasonCode: 'RSI_OUT_OF_RANGE',
      detail: `${sym}: RSI ${input.rsi14.toFixed(1)} (${cfg.STRICT_RSI_MIN}–${cfg.STRICT_RSI_MAX} range se bahar)`,
    };
  }

  const dist20Pct = (Math.abs(input.close - input.ema20) / input.ema20) * 100;
  if (dist20Pct > cfg.STRICT_MAX_DIST_20EMA_PCT) {
    return {
      passed: false,
      reasonCode: 'FAR_FROM_20EMA',
      detail: `${sym}: 20 EMA se ${dist20Pct.toFixed(2)}% door (max ${cfg.STRICT_MAX_DIST_20EMA_PCT}%)`,
    };
  }

  if (!Number.isFinite(input.rrValue) || input.rrValue < cfg.STRICT_MIN_RR) {
    return {
      passed: false,
      reasonCode: 'RR_BELOW_MIN',
      detail: `${sym}: R:R 1:${Number.isFinite(input.rrValue) ? input.rrValue.toFixed(2) : '0'} < 1:${cfg.STRICT_MIN_RR}`,
    };
  }

  return { passed: true };
}

/**
 * Computes effective daily new-call cap:
 * - Normal market (Nifty >= 50 EMA): STRICT_DAILY_TOP_NEW_CALLS (default 3)
 * - Weak trend (Nifty < 50 EMA): halved via Math.floor(cap / divisor) (default 3 -> 1)
 */
export function computeStrictDailyNewCapV2(
  niftyBelow50Ema: boolean,
  config?: Partial<LockedCallsConfig>
): number {
  const cfg = getLockedCallsConfig(config);
  const baseCap = Math.max(0, cfg.STRICT_DAILY_TOP_NEW_CALLS);
  if (!niftyBelow50Ema) return baseCap;
  const divisor = Math.max(1, cfg.STRICT_BELOW_NIFTY_50EMA_DIVISOR);
  return Math.floor(baseCap / divisor);
}

/**
 * Stage 3: Rank & Select TOP N NEW calls while enforcing:
 * - Combined Long + Swing OPEN max 10 (config) — if full, skip new, NEVER evict old OPEN calls!
 * - Max 2 OPEN calls per sector (across existing OPEN + newly selected)
 * - Daily new calls cap (default 3, halved when Nifty < 50 EMA), accounting for calls already issued today
 * - Zero duplicate symbols across & within sections
 */
export function selectStrictTopPicksV2<T>(params: {
  rankedCandidates: StrictRankedCandidate<T>[];
  existingOpenCallsAllSections: ReadonlyArray<Pick<LockedSystemCall, 'symbol' | 'sector' | 'isClosed' | 'calledAt'>>;
  niftyBelow50Ema: boolean;
  todayIstDate?: string;
  config?: Partial<LockedCallsConfig>;
}): StrictSelectionResult<T> {
  const cfg = getLockedCallsConfig(params.config);
  const todayIst = params.todayIstDate || toIstDateKeyStrict(Date.now());
  const effectiveDailyCap = computeStrictDailyNewCapV2(params.niftyBelow50Ema, cfg);

  const openOnly = params.existingOpenCallsAllSections.filter((c) => !c.isClosed);
  const openSymbols = new Set<string>();
  const sectorCounts = new Map<string, number>();
  let dailyIssuedSoFar = 0;

  for (const c of openOnly) {
    const sym = normalizeStrictSymbol(c.symbol);
    if (sym) openSymbols.add(sym);
    const sec = normalizeStrictSector(c.sector);
    sectorCounts.set(sec, (sectorCounts.get(sec) || 0) + 1);
    if (todayIst && toIstDateKeyStrict(c.calledAt) === todayIst) {
      dailyIssuedSoFar += 1;
    }
  }

  const totalOpenBefore = openOnly.length;
  let currentTotalOpen = totalOpenBefore;
  const dailyRemainingSlots = Math.max(0, effectiveDailyCap - dailyIssuedSoFar);

  const sorted = [...params.rankedCandidates].sort(
    (a, b) => b.rankScore - a.rankScore || a.symbol.localeCompare(b.symbol)
  );

  const selected: StrictRankedCandidate<T>[] = [];
  const skipped: StrictPicksSkipLogEntry[] = [];

  for (const cand of sorted) {
    const sym = normalizeStrictSymbol(cand.symbol);
    const sec = normalizeStrictSector(cand.sector);
    if (!sym) continue;

    if (openSymbols.has(sym)) {
      skipped.push({
        symbol: sym,
        stage: 'PORTFOLIO_LIMIT',
        reasonCode: 'ALREADY_OPEN',
        detail: `${sym}: Pehle se OPEN call me maujood hai`,
      });
      continue;
    }

    if (currentTotalOpen >= cfg.STRICT_MAX_TOTAL_OPEN_COMBINED) {
      skipped.push({
        symbol: sym,
        stage: 'PORTFOLIO_LIMIT',
        reasonCode: 'TOTAL_OPEN_LIMIT_REACHED',
        detail: `${sym}: Total OPEN limit (${cfg.STRICT_MAX_TOTAL_OPEN_COMBINED}, Long+Swing) poori hai — purani calls safe rahengi`,
      });
      continue;
    }

    if (selected.length >= dailyRemainingSlots) {
      skipped.push({
        symbol: sym,
        stage: 'PORTFOLIO_LIMIT',
        reasonCode: 'DAILY_CAP_REACHED',
        detail: `${sym}: Aaj ki daily limit (${effectiveDailyCap}${params.niftyBelow50Ema ? ', Nifty < 50 EMA half cap' : ''}) poori hui`,
      });
      continue;
    }

    const secCount = sectorCounts.get(sec) || 0;
    if (secCount >= cfg.STRICT_MAX_OPEN_PER_SECTOR) {
      skipped.push({
        symbol: sym,
        stage: 'PORTFOLIO_LIMIT',
        reasonCode: 'SECTOR_LIMIT_REACHED',
        detail: `${sym}: Sector ${cand.sector} me max ${cfg.STRICT_MAX_OPEN_PER_SECTOR} OPEN calls pehle se hain`,
      });
      continue;
    }

    selected.push({ ...cand, symbol: sym });
    openSymbols.add(sym);
    sectorCounts.set(sec, secCount + 1);
    currentTotalOpen += 1;
  }

  return {
    selected,
    skipped,
    effectiveDailyCap,
    dailyRemainingSlots,
    totalOpenBefore,
    totalOpenAfter: currentTotalOpen,
  };
}

/**
 * Builds UI funnel summary (`500 > liquidity > quality > top 3`) + aggregated skip reason counts.
 */
export function buildStrictPicksFunnelSummaryV2(params: {
  universeCount: number;
  liquidityPassedCount: number;
  qualityPassedCount: number;
  selectedCount: number;
  dailyNewCap: number;
  dailyIssuedSoFar: number;
  niftyBelow50Ema: boolean;
  totalOpenCombined: number;
  skipLogs: StrictPicksSkipLogEntry[];
  config?: Partial<LockedCallsConfig>;
  evaluatedAt?: string;
}): StrictPicksFunnelSummary {
  const cfg = getLockedCallsConfig(params.config);
  const skipReasonCounts: Record<string, number> = {};
  for (const entry of params.skipLogs) {
    skipReasonCounts[entry.reasonCode] = (skipReasonCounts[entry.reasonCode] || 0) + 1;
  }
  return {
    universeCount: params.universeCount,
    liquidityPassedCount: params.liquidityPassedCount,
    qualityPassedCount: params.qualityPassedCount,
    selectedCount: params.selectedCount,
    dailyNewCap: params.dailyNewCap,
    dailyIssuedSoFar: params.dailyIssuedSoFar,
    niftyBelow50Ema: params.niftyBelow50Ema,
    totalOpenCombined: params.totalOpenCombined,
    maxTotalOpenCombined: cfg.STRICT_MAX_TOTAL_OPEN_COMBINED,
    maxOpenPerSector: cfg.STRICT_MAX_OPEN_PER_SECTOR,
    skipReasonCounts,
    skipLogs: params.skipLogs.slice(0, 60),
    evaluatedAt: params.evaluatedAt || new Date().toISOString(),
  };
}

/**
 * Logs structured skip summary without leaking any secrets.
 */
export function logStrictPicksFunnelV2(
  section: LockedCallSection,
  funnel: StrictPicksFunnelSummary
): void {
  const topReasons = Object.entries(funnel.skipReasonCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([code, count]) => `${code}=${count}`)
    .join(', ');
  console.log(
    `[StrictPicksV2][${section}] Funnel: ${funnel.universeCount} > liquidity ${funnel.liquidityPassedCount} > quality ${funnel.qualityPassedCount} > selected ${funnel.selectedCount}/${funnel.dailyNewCap} | TotalOpen=${funnel.totalOpenCombined}/${funnel.maxTotalOpenCombined} | Nifty<50EMA=${funnel.niftyBelow50Ema} | Skips: ${topReasons || 'none'}`
  );
}
