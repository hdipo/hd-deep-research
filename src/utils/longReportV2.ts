import type {
  HealthLabelV2,
  LockedDeskSummary,
  LockedMarketSession,
  LockedSystemCall,
  LongReportFundamentalsV2,
  LongReportMetaV2,
} from '../types';
import {
  DEFAULT_LOCKED_CALLS_CONFIG,
  type LockedCallsConfig,
} from '../../server/lockedCallsConfig';

/**
 * PART 7: LONG REPORT / CARD DISPLAY (flag REPORT_V2_ENABLED, display only, default OFF)
 *
 * Pure deterministic display helpers built strictly from real data (zero mock data;
 * missing data => "DATA NOT AVAILABLE"). All numeric defaults come from central config.
 */

export const DATA_NOT_AVAILABLE = 'DATA NOT AVAILABLE';

export const REPORT_V2_DISCLAIMER =
  'Rule-Based Quantitative Model / Educational Research Output — Not SEBI-Registered Investment Advice. Koi bhi trade lene se pehle apna risk aur position sizing zaroor verify karein.';

export function isReportV2ServerEnabled(
  override?: boolean,
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  if (typeof override === 'boolean') return override;
  return env.REPORT_V2_ENABLED !== 'false';
}

export function isReportV2UiEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
  return metaEnv?.VITE_REPORT_V2_ENABLED !== 'false';
}

function r1(n: number): number {
  return Math.round(n * 10) / 10;
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function fmtInrNumber(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return DATA_NOT_AVAILABLE;
  return val.toLocaleString('en-IN', {
    minimumFractionDigits: val >= 1000 ? 0 : 2,
    maximumFractionDigits: val >= 1000 ? 0 : 2,
  });
}

export function fmtRs(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return DATA_NOT_AVAILABLE;
  return `Rs ${fmtInrNumber(val)}`;
}

// ---------------------------------------------------------------------------
// 1) ENTRY BADGE: ENTRY ZONE / ENTRY MISSED / ENTERED
// ---------------------------------------------------------------------------
export type EntryBadgeCodeV2 = 'ENTERED' | 'ENTRY_ZONE' | 'ENTRY_MISSED' | 'WAIT_ZONE';

export interface EntryBadgeResultV2 {
  code: EntryBadgeCodeV2;
  label: string;
  chaseLimit: number;
  tone: 'emerald' | 'blue' | 'amber' | 'slate';
}

export function computeEntryBadgeV2(params: {
  currentPrice: number;
  entryMin: number;
  entryMax: number;
  isEntered: boolean;
  config?: Partial<LockedCallsConfig>;
}): EntryBadgeResultV2 {
  const chasePct =
    params.config?.REPORT_V2_CHASE_LIMIT_PCT_ABOVE_MAX ??
    DEFAULT_LOCKED_CALLS_CONFIG.REPORT_V2_CHASE_LIMIT_PCT_ABOVE_MAX;
  const chaseLimit =
    Number.isFinite(params.entryMax) && params.entryMax > 0
      ? r2(params.entryMax * (1 + chasePct / 100))
      : 0;

  if (params.isEntered) {
    return {
      code: 'ENTERED',
      label: 'ENTERED',
      chaseLimit,
      tone: 'emerald',
    };
  }

  if (
    Number.isFinite(params.currentPrice) &&
    params.currentPrice > 0 &&
    Number.isFinite(params.entryMin) &&
    Number.isFinite(params.entryMax) &&
    params.currentPrice >= params.entryMin &&
    params.currentPrice <= params.entryMax
  ) {
    return {
      code: 'ENTRY_ZONE',
      label: 'ENTRY ZONE',
      chaseLimit,
      tone: 'blue',
    };
  }

  if (
    Number.isFinite(params.currentPrice) &&
    chaseLimit > 0 &&
    params.currentPrice > chaseLimit
  ) {
    return {
      code: 'ENTRY_MISSED',
      label: 'ENTRY MISSED',
      chaseLimit,
      tone: 'amber',
    };
  }

  return {
    code: 'WAIT_ZONE',
    label: 'WAIT FOR ZONE',
    chaseLimit,
    tone: 'slate',
  };
}

// ---------------------------------------------------------------------------
// 2) LIVE P&L ONLY WHEN ENTERED (FROM ACTUAL ENTRY PRICE + BASE LABEL)
// ---------------------------------------------------------------------------
export interface EnteredLivePnlResultV2 {
  visible: boolean;
  pnlPct: number | null;
  pnlAbs: number | null;
  formattedPct: string;
  baseLabel: string;
}

export function computeEnteredLivePnlV2(params: {
  isEntered: boolean;
  actualEntryPrice?: number | null;
  currentPrice: number;
}): EnteredLivePnlResultV2 {
  if (!params.isEntered) {
    return {
      visible: false,
      pnlPct: null,
      pnlAbs: null,
      formattedPct: '',
      baseLabel: 'Live P&L sirf ENTERED hone par dikhega',
    };
  }

  const entry = params.actualEntryPrice;
  const cmp = params.currentPrice;
  if (
    typeof entry !== 'number' ||
    !Number.isFinite(entry) ||
    entry <= 0 ||
    !Number.isFinite(cmp) ||
    cmp <= 0
  ) {
    return {
      visible: false,
      pnlPct: null,
      pnlAbs: null,
      formattedPct: DATA_NOT_AVAILABLE,
      baseLabel: `Base: ${DATA_NOT_AVAILABLE}`,
    };
  }

  const pnlAbs = r2(cmp - entry);
  const pnlPct = r2(((cmp - entry) / entry) * 100);
  const formattedPct = `${pnlPct > 0 ? '+' : ''}${pnlPct.toFixed(2)}%`;

  return {
    visible: true,
    pnlPct,
    pnlAbs,
    formattedPct,
    baseLabel: `Base: Asli Entry ₹${fmtInrNumber(entry)}`,
  };
}

// ---------------------------------------------------------------------------
// 3) FAIR VALUE vs LIVE PRICE ("FV se X% upar/neeche")
// ---------------------------------------------------------------------------
export interface FairValueComparisonV2 {
  available: boolean;
  fairValue: number | null;
  diffPct: number | null;
  label: string;
  keematWord: 'sasta' | 'mehenga' | 'barabar' | null;
}

export function computeFairValueComparisonV2(
  currentPrice: number,
  fairValue: number | null | undefined
): FairValueComparisonV2 {
  if (
    typeof fairValue !== 'number' ||
    !Number.isFinite(fairValue) ||
    fairValue <= 0 ||
    !Number.isFinite(currentPrice) ||
    currentPrice <= 0
  ) {
    return {
      available: false,
      fairValue: null,
      diffPct: null,
      label: DATA_NOT_AVAILABLE,
      keematWord: null,
    };
  }

  const diffPct = r1(((currentPrice - fairValue) / fairValue) * 100);
  const absPct = Math.abs(diffPct).toFixed(1);

  if (diffPct > 0) {
    return {
      available: true,
      fairValue: r2(fairValue),
      diffPct,
      label: `FV se ${absPct}% upar`,
      keematWord: 'mehenga',
    };
  }
  if (diffPct < 0) {
    return {
      available: true,
      fairValue: r2(fairValue),
      diffPct,
      label: `FV se ${absPct}% neeche`,
      keematWord: 'sasta',
    };
  }
  return {
    available: true,
    fairValue: r2(fairValue),
    diffPct: 0,
    label: 'FV ke barabar (0.0%)',
    keematWord: 'barabar',
  };
}

/**
 * Extracts real metrics from `call.reportMetaV2` with safe non-synthetic fallback
 * parsing from `call.rationale` (only when real numbers already exist on the call).
 */
export function extractRealReportMetaV2(call: LockedSystemCall): LongReportMetaV2 {
  const existing = call.reportMetaV2 || {};
  let fairValue =
    typeof existing.fairValue === 'number' && Number.isFinite(existing.fairValue) && existing.fairValue > 0
      ? existing.fairValue
      : null;
  let ret3Y =
    typeof existing.ret3Y === 'number' && Number.isFinite(existing.ret3Y)
      ? existing.ret3Y
      : null;

  if (fairValue === null && typeof call.rationale === 'string') {
    const m = call.rationale.match(/Fair Value\s*[₹Rs.\s]*([\d,]+(?:\.\d+)?)/i);
    if (m && m[1]) {
      const parsed = Number(m[1].replace(/,/g, ''));
      if (Number.isFinite(parsed) && parsed > 0) fairValue = parsed;
    }
  }
  if (ret3Y === null && typeof call.rationale === 'string') {
    const m = call.rationale.match(/3Y\s*([+-]?\d+(?:\.\d+)?)%/i);
    if (m && m[1]) {
      const parsed = Number(m[1]);
      if (Number.isFinite(parsed)) ret3Y = parsed;
    }
  }

  return {
    fairValue,
    ema200:
      typeof existing.ema200 === 'number' && Number.isFinite(existing.ema200) && existing.ema200 > 0
        ? existing.ema200
        : null,
    ema200SlopePct:
      typeof existing.ema200SlopePct === 'number' && Number.isFinite(existing.ema200SlopePct)
        ? existing.ema200SlopePct
        : null,
    ret3Y,
    ret1Y:
      typeof existing.ret1Y === 'number' && Number.isFinite(existing.ret1Y)
        ? existing.ret1Y
        : null,
    ret3M:
      typeof existing.ret3M === 'number' && Number.isFinite(existing.ret3M)
        ? existing.ret3M
        : null,
    fundamentals: existing.fundamentals,
  };
}

// ---------------------------------------------------------------------------
// 4) TARGET LOGIC: ALWAYS EXPLICITLY STATES "targets technical hain"
// ---------------------------------------------------------------------------
export function formatTargetLogicV2(targetLogic?: string): string {
  const base = String(targetLogic || '').trim();
  if (/targets technical hain/i.test(base)) {
    return base;
  }
  if (!base) {
    return 'Ye targets technical hain (chart structure aur ATR measured move par adharit).';
  }
  return `${base} — Note: Ye targets technical hain (chart structure par adharit).`;
}

// ---------------------------------------------------------------------------
// 5) R:R WITH BASE PRICE
// ---------------------------------------------------------------------------
export function formatRiskRewardWithBaseV2(
  riskReward: string | undefined,
  entryPriceRef: number
): string {
  const rr = String(riskReward || '').trim();
  if (!rr || !Number.isFinite(entryPriceRef) || entryPriceRef <= 0) {
    return DATA_NOT_AVAILABLE;
  }
  return `R:R ${rr} (Base ₹${fmtInrNumber(entryPriceRef)})`;
}

// ---------------------------------------------------------------------------
// 6) EXACT SELECTION REASON TEMPLATE
// "Kyu chuna: [Stock] ne 8/8 checks pass kiye (HD x/10). Trend: price rising 200 DMA ke upar (X% upar). 3 saal +X%. Keemat: Fair value ~Rs X, abhi Rs Y (Z% sasta/mehenga). Risk: Entry Rs A-B, SL Rs C (D% neeche)."
// ---------------------------------------------------------------------------
export function buildSelectionReasonV2(call: LockedSystemCall): string {
  const meta = extractRealReportMetaV2(call);
  const stockName = call.companyName || call.symbol;
  const hdStr = Number.isFinite(call.hdRating) ? call.hdRating.toFixed(1) : DATA_NOT_AVAILABLE;

  // Trend part (200 DMA)
  let trendPart = `200 DMA ${DATA_NOT_AVAILABLE}`;
  if (
    typeof meta.ema200 === 'number' &&
    meta.ema200 > 0 &&
    Number.isFinite(call.currentPrice) &&
    call.currentPrice > 0
  ) {
    const dmaDiffPct = r1(((call.currentPrice - meta.ema200) / meta.ema200) * 100);
    const dirWord = dmaDiffPct >= 0 ? 'upar' : 'neeche';
    const slopeWord =
      meta.ema200SlopePct === null || meta.ema200SlopePct === undefined || meta.ema200SlopePct >= 0
        ? 'rising'
        : 'weak';
    trendPart = `price ${slopeWord} 200 DMA ke ${dirWord} (${Math.abs(dmaDiffPct).toFixed(1)}% ${dirWord})`;
  }

  // 3 saal return part
  const ret3YPart =
    typeof meta.ret3Y === 'number' && Number.isFinite(meta.ret3Y)
      ? `${meta.ret3Y >= 0 ? '+' : ''}${meta.ret3Y.toFixed(1)}%`
      : DATA_NOT_AVAILABLE;

  // Keemat part (Fair Value vs Live Price)
  const fvComp = computeFairValueComparisonV2(call.currentPrice, meta.fairValue);
  const cmpStr = fmtInrNumber(call.currentPrice);
  const keematPart =
    fvComp.available && fvComp.fairValue !== null && fvComp.diffPct !== null && fvComp.keematWord
      ? `Fair value ~Rs ${fmtInrNumber(fvComp.fairValue)}, abhi Rs ${cmpStr} (${Math.abs(fvComp.diffPct).toFixed(1)}% ${fvComp.keematWord})`
      : `Fair value ${DATA_NOT_AVAILABLE}, abhi Rs ${cmpStr}`;

  // Risk part
  const entryMinStr = fmtInrNumber(call.entryMin);
  const entryMaxStr = fmtInrNumber(call.entryMax);
  const slStr = fmtInrNumber(call.stopLoss);
  const slDistPct =
    call.entryPriceRef > 0 && call.stopLoss > 0
      ? Math.abs(((call.entryPriceRef - call.stopLoss) / call.entryPriceRef) * 100).toFixed(1)
      : DATA_NOT_AVAILABLE;

  return `Kyu chuna: ${stockName} ne ${call.passCount}/${call.totalChecks} checks pass kiye (HD ${hdStr}/10). Trend: ${trendPart}. 3 saal ${ret3YPart}. Keemat: ${keematPart}. Risk: Entry Rs ${entryMinStr}-${entryMaxStr}, SL Rs ${slStr} (${slDistPct}% neeche).`;
}

// ---------------------------------------------------------------------------
// 7) END SECTIONS: QTY GUIDE, 2-3 RISK POINTS, HEALTH LABEL, NEXT REVIEW DATE,
//    FUNDAMENTALS, PICHLA RECORD, DISCLAIMER
// ---------------------------------------------------------------------------
export interface QtyGuideResultV2 {
  available: boolean;
  qty: number | null;
  riskAmountInr: number | null;
  slDistance: number | null;
  formulaLabel: string;
}

export function computeQtyGuideV2(params: {
  capitalInr: number;
  riskPct: number;
  entryPrice: number;
  stopLoss: number;
}): QtyGuideResultV2 {
  const { capitalInr, riskPct, entryPrice, stopLoss } = params;
  const slDistance =
    Number.isFinite(entryPrice) && Number.isFinite(stopLoss) ? r2(entryPrice - stopLoss) : 0;

  if (
    !Number.isFinite(capitalInr) ||
    capitalInr <= 0 ||
    !Number.isFinite(riskPct) ||
    riskPct <= 0 ||
    slDistance <= 0
  ) {
    return {
      available: false,
      qty: null,
      riskAmountInr: null,
      slDistance: slDistance > 0 ? slDistance : null,
      formulaLabel: DATA_NOT_AVAILABLE,
    };
  }

  const riskAmountInr = r2(capitalInr * (riskPct / 100));
  const qty = Math.floor(riskAmountInr / slDistance);
  return {
    available: true,
    qty,
    riskAmountInr,
    slDistance,
    formulaLabel: `₹${fmtInrNumber(capitalInr)} × ${riskPct}% ÷ ₹${fmtInrNumber(slDistance)} SL distance`,
  };
}

export function buildRiskPointsV2(params: {
  call: LockedSystemCall;
  fvComp: FairValueComparisonV2;
  benchRet1M?: number | null;
}): string[] {
  const { call, fvComp, benchRet1M } = params;
  const points: string[] = [];

  if (call.entryPriceRef > 0 && call.stopLoss > 0) {
    const slPct = Math.abs(((call.entryPriceRef - call.stopLoss) / call.entryPriceRef) * 100);
    points.push(
      `Downside SL risk: Entry ₹${fmtInrNumber(call.entryPriceRef)} se SL ₹${fmtInrNumber(call.stopLoss)} lagbhag ${slPct.toFixed(1)}% neeche hai — SL todne par discipline se exit zaroori hai.`
    );
  }

  if (fvComp.available && fvComp.diffPct !== null && fvComp.diffPct > 0) {
    points.push(
      `Valuation risk: Stock abhi Fair Value se ${fvComp.diffPct.toFixed(1)}% upar trade kar raha hai — sharp pullback par volatility aa sakti hai.`
    );
  } else if (!fvComp.available) {
    points.push(
      `Valuation check: Fair Value data abhi uplabdh nahi (${DATA_NOT_AVAILABLE}) — sirf technical SL aur position size ka dhyan rakhein.`
    );
  }

  if (typeof benchRet1M === 'number' && Number.isFinite(benchRet1M) && benchRet1M <= 0) {
    points.push(
      `Market headwind: Nifty 1 mahine mein ${benchRet1M.toFixed(1)}% par kamzor hai — broad market girawat me individual stock par pressure aa sakta hai.`
    );
  } else if (call.healthLabelV2 === 'WARNING' || call.healthLabelV2 === 'EXIT_SUGGESTED') {
    points.push(
      `Health alert (${call.healthLabelV2.replace('_', ' ')}): ${call.healthLabelReasonV2 || 'Trend flags weak ho rahe hain — fresh entry avoid karein.'}`
    );
  } else {
    points.push(
      `Sector & event risk: ${call.sector} sector me quarterly results, policy ya macro news se achanak gap move aa sakta hai.`
    );
  }

  return points.slice(0, 3);
}

export function resolveEffectiveHealthLabelV2(call: LockedSystemCall): {
  label: HealthLabelV2;
  reason?: string;
} {
  if (call.healthLabelV2) {
    return { label: call.healthLabelV2, reason: call.healthLabelReasonV2 };
  }
  if (call.healthStatus === 'DETERIORATED_WARN') {
    return { label: 'WARNING', reason: call.parameterWarning };
  }
  if (call.healthStatus === 'CAUTION_WATCH') {
    return { label: 'WATCH', reason: call.parameterWarning };
  }
  return {
    label: 'HOLD',
    reason: 'Sabhi trend aur risk checks theek hain — HOLD rakhein.',
  };
}

export function computeNextReviewDateV2(
  call: Pick<LockedSystemCall, 'section' | 'calledAt' | 'lastCheckedAt'>,
  config?: Partial<LockedCallsConfig>
): string {
  const intervalDays =
    call.section === 'long_term'
      ? (config?.REPORT_V2_REVIEW_INTERVAL_DAYS_LONG ??
        DEFAULT_LOCKED_CALLS_CONFIG.REPORT_V2_REVIEW_INTERVAL_DAYS_LONG)
      : (config?.REPORT_V2_REVIEW_INTERVAL_DAYS_SWING ??
        DEFAULT_LOCKED_CALLS_CONFIG.REPORT_V2_REVIEW_INTERVAL_DAYS_SWING);

  const anchorMs = Date.parse(call.lastCheckedAt || call.calledAt || '');
  if (!Number.isFinite(anchorMs)) return DATA_NOT_AVAILABLE;
  const nextMs = anchorMs + intervalDays * 24 * 60 * 60 * 1000;
  try {
    return new Date(nextMs).toLocaleDateString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return DATA_NOT_AVAILABLE;
  }
}

export interface FundamentalDisplayItemV2 {
  label: string;
  value: string;
}

export function formatFundamentalsGridV2(
  fundamentals?: LongReportFundamentalsV2
): FundamentalDisplayItemV2[] {
  const f = fundamentals || {};
  const fmtPctVal = (v?: number | null) =>
    typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(1)}%` : DATA_NOT_AVAILABLE;
  const fmtNumVal = (v?: number | null, suffix = '') =>
    typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(2)}${suffix}` : DATA_NOT_AVAILABLE;
  const fmtMcap = (v?: number | null) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0
      ? `₹${Math.round(v).toLocaleString('en-IN')} Cr`
      : DATA_NOT_AVAILABLE;

  return [
    { label: 'ROE', value: fmtPctVal(f.roePct) },
    { label: 'P/E Ratio', value: fmtNumVal(f.trailingPe, 'x') },
    { label: 'Debt / Equity', value: fmtNumVal(f.debtToEquityRatio, 'x') },
    { label: 'Rev Growth', value: fmtPctVal(f.revenueGrowthPct) },
    { label: 'Profit Margin', value: fmtPctVal(f.profitMarginPct) },
    { label: 'Market Cap', value: fmtMcap(f.marketCapCr) },
  ];
}

export function formatTrackRecordSummaryV2(summary?: LockedDeskSummary | null): string {
  if (!summary || summary.closedCount <= 0) {
    return `Abhi koi closed call record nahi hai (${DATA_NOT_AVAILABLE}).`;
  }
  const winRateStr =
    summary.winRatePct !== null && summary.winRatePct !== undefined
      ? `${summary.winRatePct.toFixed(0)}% accuracy`
      : DATA_NOT_AVAILABLE;
  const avgRetStr =
    summary.avgClosedReturnPct !== null && summary.avgClosedReturnPct !== undefined
      ? `${summary.avgClosedReturnPct >= 0 ? '+' : ''}${summary.avgClosedReturnPct.toFixed(1)}% avg return`
      : DATA_NOT_AVAILABLE;
  return `Closed: ${summary.closedCount} (${summary.winsCount} Win / ${summary.slHitCount} SL) · ${winRateStr} · ${avgRetStr}`;
}

// ---------------------------------------------------------------------------
// 8) MARKET LINE (EXACT COPY FOR NIFTY 1M > 0 vs <= 0)
// ---------------------------------------------------------------------------
export function formatMarketLineV2(benchRet1M?: number | null): string {
  if (typeof benchRet1M !== 'number' || !Number.isFinite(benchRet1M)) {
    return `Market status: ${DATA_NOT_AVAILABLE}`;
  }
  if (benchRet1M > 0) {
    return `Market abhi majboot hai (Nifty 1 mahine mein +${benchRet1M.toFixed(1)}%). Sirf sabse achhi calls hi lengi.`;
  }
  return `Market kamzor hai (Nifty 1 mahine mein ${benchRet1M.toFixed(1)}%). Nayi calls kam ya band.`;
}

// ---------------------------------------------------------------------------
// 9) CLOSED MARKET LABEL: REPLACE "LIVE" WITH "Last session / Friday close"
// ---------------------------------------------------------------------------
export function formatMarketSessionLabelV2(marketSession: LockedMarketSession): string {
  if (marketSession.isOpen) {
    return 'LIVE';
  }
  const raw = String(marketSession.statusLabel || '').trim();
  if (!raw || raw.toUpperCase() === 'LIVE') {
    return 'Last session / Friday close';
  }
  if (/^last session/i.test(raw)) {
    return raw;
  }
  return `Last session / ${raw}`;
}
