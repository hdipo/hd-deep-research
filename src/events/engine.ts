import type {
  BuybackDualExitMode,
  CorporateEventRecord,
  CorporateEventType,
  EquityCurvePoint,
  EvaluatedEventTrade,
  EventV2DecisionJson,
  ExitTriggerType,
  FilterVerdict,
  RejectionAttributionRow,
  RuleCheckItem,
  RuleFactorGroup,
  StrategyConfig,
  StrategySummaryMetrics,
  YearPerformanceRow,
} from './types';

// === FY 2026-27 Production All-India Corporate Events Constants ===
export const UNIVERSAL_MAX_GAP_UP_PCT = 5; // T+1 Entry-day gap-up hard blocker (> +5% = SKIP)
export const UNIVERSAL_MAX_CMP_ABOVE_ANNOUNCE_PCT = 6; // Hard blocker if CMP > +6% above announcement close
export const UNIVERSAL_MIN_DAILY_VALUE_CR = 5; // 20-Day Median Daily Turnover >= ₹5.0 Cr (Split & Bonus)
export const UNIVERSAL_MIN_DAILY_VALUE_BUYBACK_CR = 3; // 20-Day Median Daily Turnover >= ₹3.0 Cr (Buyback)
export const UNIVERSAL_MIN_PRICE_BAND_PCT = 10; // Reject 2% and 5% circuit-band stocks
export const UNIVERSAL_RSI_MIN = 45;
export const UNIVERSAL_RSI_MAX = 70;
export const UNIVERSAL_MAX_PROMOTER_PLEDGE_PCT = 10;
export const UNIVERSAL_MIN_MARKET_CAP_CR = 1000; // Hard blocker: Market Cap >= ₹1,000 Cr
export const UNIVERSAL_MIN_DELIVERY_5D_PCT = 40; // Informational / conviction boost
export const UNIVERSAL_MAX_PRE_ANNOUNCE_15D_RETURN_PCT = 15;

export const DEFAULT_MAX_INVEST_PER_TRADE = 50_000;
export const BUYBACK_MAX_INVESTMENT_CAP = 185_000;
export const SEBI_RETAIL_BUYBACK_LIMIT = 200_000;
export const SEBI_RETAIL_QUOTA_BUFFER_LIMIT = 190_000; // Buffer against Record-Date closing spike
export const BUYBACK_MIN_PREMIUM_PCT = 20;
export const BUYBACK_MAX_TICKET_PRICE = 6000;
export const BUYBACK_MIN_AFFORDABLE_SHARES = 5;
export const BUYBACK_MAX_PRE_15D_GAIN_PCT = 15;
export const BUYBACK_MAX_RSI_14 = 70;
export const BUYBACK_MIN_VOLUME_MULT = 1.3;
export const BUYBACK_DUAL_EXIT_PREMIUM_THRESHOLD_PCT = 15;
export const BUYBACK_DUAL_EXIT_MIN_ACCEPTANCE_PCT = 40;
export const BUYBACK_DEFAULT_ACCEPTANCE_PCT = 30; // Conservative default (< 40%) until verified
export const BUYBACK_TARGET_PCT_OF_OFFER = 0.95;
export const BUYBACK_STOP_LOSS_PCT = 7;

export const SPLIT_MIN_CMP = 250;
export const SPLIT_MIN_ANNOUNCEMENT_PRICE = 250;
export const SPLIT_MAX_ANNOUNCEMENT_PRICE = 5000;
export const SPLIT_MIN_FACTOR = 2; // >= 2:1 (reject reverse splits)
export const SPLIT_MIN_ROE_PCT = 0; // ROE > 0%
export const SPLIT_MIN_VOLUME_MULT = 1.5;
export const SPLIT_MAX_ENTRY_GAP_UP_PCT = 5;
export const SPLIT_STOP_LOSS_PCT = 5;
export const SPLIT_TRAILING_TARGET_PCT = 12;

export const BONUS_MIN_RATIO_VALUE = 1; // >= 1:1 (1:1, 2:1, 3:1, etc.)
export const BONUS_MIN_ANNOUNCEMENT_PRICE = 300;
export const BONUS_MAX_ANNOUNCEMENT_PRICE = 6000;
export const BONUS_MIN_ROE_PCT = 12; // ROE >= 12% + positive Net Profit / OCF
export const BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT = 15;
export const BONUS_SPLIT_MAX_RSI_14 = 70;
export const BONUS_SPLIT_MIN_VOLUME_MULT = 1.5;
export const BONUS_MAX_DISTANCE_52W_HIGH_PCT = 20;
export const BONUS_STOP_LOSS_PCT = 6;
export const BONUS_TARGET_PCT = 14;

// FY 2026-27 Realistic Indian Statutory Costs & Finance Act 2026 STCG Tax
export const BROKERAGE_SLIPPAGE_RATE = 0.0045; // 0.45% (delivery STT + charges + midcap slippage)
export const STCG_TAX_RATE = 0.208; // 20.8% (20% STCG + 4% Health & Education Cess)
export const BENCHMARK_MIN_WIN_RATE_PCT = 60;

const T2T_SERIES_AND_GROUPS = new Set(['BE', 'BZ', 'Z', 'ZP', 'T', 'XT', 'MT', 'ST', 'TS']);

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

export function formatInr(amount: number, showSign = false): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const formatted = new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: 0,
  }).format(Math.round(abs));
  if (safe < 0) return `-₹${formatted}`;
  if (showSign && safe > 0) return `+₹${formatted}`;
  return `₹${formatted}`;
}

export function formatPrice(price: number): string {
  const safe = Number.isFinite(price) ? price : 0;
  return `₹${new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe)}`;
}

export function formatPct(pct: number, showSign = false): string {
  const safe = Number.isFinite(pct) ? pct : 0;
  const fixed = Math.abs(safe).toFixed(2);
  if (safe < 0) return `-${fixed}%`;
  if (showSign && safe > 0) return `+${fixed}%`;
  return `${fixed}%`;
}

export function eventTypeLabel(type: CorporateEventType): string {
  if (type === 'BUYBACK') return 'Buyback';
  if (type === 'SPLIT') return 'Stock Split';
  return 'Bonus Issue';
}

// Official NSE / BSE Equity Market Public Holidays (2025–2027) so T-1 Golden Exit & T+1 Entry never land on a closed day
export const INDIAN_MARKET_HOLIDAYS_ISO = new Set<string>([
  // 2025
  '2025-02-26', '2025-03-14', '2025-03-31', '2025-04-10', '2025-04-14',
  '2025-04-18', '2025-05-01', '2025-08-15', '2025-08-27', '2025-10-02',
  '2025-10-21', '2025-10-22', '2025-11-05', '2025-12-25',
  // 2026
  '2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31', '2026-04-03',
  '2026-04-14', '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14',
  '2026-10-02', '2026-10-20', '2026-11-10', '2026-11-24', '2026-12-25',
  // 2027 (fixed national + key equity holidays)
  '2027-01-26', '2027-03-22', '2027-03-26', '2027-04-14', '2027-05-01',
  '2027-08-15', '2027-10-02', '2027-10-29', '2027-12-25',
]);

export function isIndianMarketHolidayIso(dateIso: string): boolean {
  return INDIAN_MARKET_HOLIDAYS_ISO.has(String(dateIso || '').trim());
}

function formatUtcDateIso(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addBusinessDaysIso(dateIso: string, deltaBusinessDays: number): string {
  const match = String(dateIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateIso;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  let remaining = Math.abs(deltaBusinessDays);
  const step = deltaBusinessDays >= 0 ? 1 : -1;
  let guard = 0;
  while (remaining > 0 && guard < 365) {
    dt.setUTCDate(dt.getUTCDate() + step);
    const day = dt.getUTCDay();
    const iso = formatUtcDateIso(dt);
    if (day !== 0 && day !== 6 && !isIndianMarketHolidayIso(iso)) {
      remaining -= 1;
    }
    guard += 1;
  }
  return formatUtcDateIso(dt);
}

export function diffCalendarDays(startIso: string, endIso: string): number {
  const a = Date.parse(`${startIso}T00:00:00Z`);
  const b = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(1, Math.round((b - a) / (24 * 60 * 60 * 1000)));
}

export function parseSplitRatioFactor(label: string): number {
  const clean = String(label || '').trim();
  const match = clean.match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
  if (!match) return 0;
  const a = Number(match[1]);
  const b = Number(match[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return 0;
  // Support both "1:5" (1 old share -> 5 new shares) and "5:1" (5 new shares per 1 old share)
  return round2(Math.max(a, b) / Math.min(a, b));
}

export function parseBonusRatioValue(label: string): number {
  const clean = String(label || '').trim();
  const match = clean.match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
  if (!match) return 0;
  const bonusShares = Number(match[1]);
  const heldShares = Number(match[2]);
  if (!Number.isFinite(bonusShares) || !Number.isFinite(heldShares) || heldShares <= 0) return 0;
  return round2(bonusShares / heldShares);
}

export interface BuybackVerdictParams {
  entryPrice: number;
  offerPrice: number;
  retailCapRs: number; // e.g., 200000
  estimatedAcceptanceRatio: number; // 0 to 1, e.g., 0.45 for 45%
  expectedPostDropPct?: number; // default -0.08 (-8% post-buyback dip assumption)
}

/**
 * Dual-Exit Verdict using estimated Acceptance Ratio (AR) + post-buyback dip risk (-8% default)
 * minus statutory cost (0.35% STT + brokerage + tender charges).
 */
export function getBuybackVerdict(params: BuybackVerdictParams): {
  action: 'HOLD_FOR_FULL_TENDER_BUYBACK' | 'BOOK_PROFIT_AT_T_MINUS_1';
  netExpectedReturnPct: number;
  reason: string;
} {
  const { entryPrice, offerPrice, retailCapRs } = params;
  const ar = Math.max(0, Math.min(1, Number(params.estimatedAcceptanceRatio) || 0));
  const postDrop = params.expectedPostDropPct ?? -0.08;

  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(offerPrice) || offerPrice <= 0) {
    return {
      action: 'BOOK_PROFIT_AT_T_MINUS_1',
      netExpectedReturnPct: 0,
      reason: 'Entry or Offer price missing — exit T-1 in open market.',
    };
  }

  const remainingPremium = (offerPrice - entryPrice) / entryPrice;
  const expectedGrossReturn = ar * remainingPremium + (1 - ar) * postDrop;

  const statutoryCostPct = 0.0035; // STT + brokerage + tender charges
  const netExpectedReturnPct = (expectedGrossReturn - statutoryCostPct) * 100;

  if (
    retailCapRs <= 200000 &&
    remainingPremium >= 0.18 &&
    netExpectedReturnPct >= 6.0
  ) {
    return {
      action: 'HOLD_FOR_FULL_TENDER_BUYBACK',
      netExpectedReturnPct: Number(netExpectedReturnPct.toFixed(2)),
      reason: `High Net EV (+${netExpectedReturnPct.toFixed(2)}%) based on ${(ar * 100).toFixed(0)}% AR and ₹2L retail quota.`,
    };
  }

  return {
    action: 'BOOK_PROFIT_AT_T_MINUS_1',
    netExpectedReturnPct: Number(netExpectedReturnPct.toFixed(2)),
    reason: `Risk-adjusted EV (${netExpectedReturnPct >= 0 ? '+' : ''}${netExpectedReturnPct.toFixed(2)}%) insufficient vs post-buyback drop risk. Exit T-1.`,
  };
}

/**
 * Dual-Action Strategy Verdict Logic for Passed Buyback Stocks (evaluated up to T-1):
 * - Delegates to getBuybackVerdict (Acceptance Ratio + -8% post-buyback dip assumption - 0.35% statutory cost).
 */
export function computeBuybackDualExitVerdict(params: {
  buybackPrice: number;
  currentPrice: number;
  estAcceptanceRatio?: number;
  sebiRetailQuotaApplicable?: boolean;
  sebiBuybackValueAtOfferPrice?: number;
}): {
  mode: BuybackDualExitMode;
  badge: string;
  remainingPremiumPct: number;
  estAcceptanceRatio: number;
  advice: string;
} {
  const offer = Math.max(0, Number(params.buybackPrice) || 0);
  const cmp = Math.max(0, Number(params.currentPrice) || 0);
  const remainingPremiumPct = offer > 0 && cmp > 0 ? round2(((offer - cmp) / cmp) * 100) : 0;
  const estAcceptanceRatio = Math.max(
    0,
    Math.min(
      100,
      Number.isFinite(params.estAcceptanceRatio)
        ? Number(params.estAcceptanceRatio)
        : BUYBACK_DEFAULT_ACCEPTANCE_PCT
    )
  );
  const quotaApplicable = params.sebiRetailQuotaApplicable !== false;
  const valueAtOffer = Number(params.sebiBuybackValueAtOfferPrice ?? 0);
  const retailCapRs = !quotaApplicable
    ? SEBI_RETAIL_BUYBACK_LIMIT + 1
    : valueAtOffer > 0
      ? valueAtOffer
      : SEBI_RETAIL_BUYBACK_LIMIT;

  const verdict = getBuybackVerdict({
    entryPrice: cmp,
    offerPrice: offer,
    retailCapRs,
    estimatedAcceptanceRatio: estAcceptanceRatio / 100,
  });

  if (verdict.action === 'HOLD_FOR_FULL_TENDER_BUYBACK') {
    return {
      mode: 'HOLD_FOR_FULL_TENDER',
      badge: 'HOLD FOR FULL TENDER BUYBACK',
      remainingPremiumPct,
      estAcceptanceRatio,
      advice: verdict.reason,
    };
  }

  return {
    mode: 'BOOK_PROFIT_T_MINUS_1',
    badge: 'BOOK PROFIT AT T-1 (3:15 PM IST)',
    remainingPremiumPct,
    estAcceptanceRatio,
    advice: verdict.reason,
  };
}

export interface UniversalSafetyGateResult {
  passed: boolean;
  circuitPass: boolean;
  liquidityPass: boolean;
  asmGsmPass: boolean;
  dilutionPass: boolean;
  marketCapPass: boolean;
  gapUpPass: boolean;
  rules: RuleCheckItem[];
  missingFields: string[];
}

/**
 * Shared Universal Surveillance, Circuit, Liquidity, Market Cap, Dilution & Gap-Up Gate.
 * Runs deterministically across ALL stages (INTIMATION_ONLY, BOARD_APPROVED, RECORD_DATE_DECLARED).
 */
export function runUniversalSafetyGate(record: CorporateEventRecord): UniversalSafetyGateResult {
  const rules: RuleCheckItem[] = [];
  const missingFields: string[] = [];
  const isIntimation = record.eventStage === 'INTIMATION_ONLY';
  const strictV2 = Boolean(record.strictAllIndiaV2);
  const entryPrice = Math.max(0.05, Number(record.entryPrice) || 0);

  // 1. Surveillance & Trade-to-Trade Gate (ANY ASM stage, ANY GSM stage, IRP, BE/BZ/Z, BSE T/XT/Z)
  const cleanSeries = String(record.tradingSeries || '').trim().toUpperCase();
  const cleanGroup = String(record.bseGroup || '').trim().toUpperCase();
  const isT2t =
    Boolean(record.isTradeToTrade) ||
    (Boolean(cleanSeries) && T2T_SERIES_AND_GROUPS.has(cleanSeries)) ||
    (Boolean(cleanGroup) && T2T_SERIES_AND_GROUPS.has(cleanGroup));
  const isAsm = Boolean(record.asmStageLabel);
  const isGsm = Boolean(record.gsmStageLabel);
  const isIrp = Boolean(record.irpFlag);
  const asmGsmBlocked = record.asmGsmFlag === true || isAsm || isGsm || isIrp || isT2t;
  const asmGsmPass = !asmGsmBlocked;

  let surveillanceReason = 'Clean (No ASM/GSM/IRP/T2T)';
  let surveillanceTag = 'ASM / GSM Blocked';
  if (asmGsmBlocked) {
    if (record.asmStageLabel) {
      surveillanceReason = record.asmStageLabel;
      surveillanceTag = `${record.asmStageLabel} Blocked`;
    } else if (record.gsmStageLabel) {
      surveillanceReason = record.gsmStageLabel;
      surveillanceTag = `${record.gsmStageLabel} Blocked`;
    } else if (isIrp) {
      surveillanceReason = 'IRP / Insolvency Surveillance';
      surveillanceTag = 'IRP / Insolvency Blocked';
    } else if (isT2t) {
      const code = cleanSeries || cleanGroup || 'T2T';
      surveillanceReason = `Trade-to-Trade (${code})`;
      surveillanceTag = `T2T Series (${code}) Blocked`;
    } else if (record.asmGsmDetail) {
      surveillanceReason = record.asmGsmDetail;
      surveillanceTag = `${record.asmGsmDetail} Blocked`;
    } else {
      surveillanceReason = 'ASM / GSM / Surveillance Flagged';
      surveillanceTag = 'ASM / GSM Blocked';
    }
  }
  rules.push({
    id: 'safety_asm_gsm_t2t',
    factor: 'Fundamental',
    label: 'Safety · Surveillance & T2T Gate',
    required: 'No ASM (any stage), GSM, IRP, or T2T (BE/BZ/Z)',
    actual: surveillanceReason,
    passed: asmGsmPass,
    rejectionTag: surveillanceTag,
  });

  // 2. Circuit Lock & Daily Price Band Gate (reject upperCircuitLocked OR band < 10%)
  const bandVal =
    typeof record.priceBandPct === 'number' && Number.isFinite(record.priceBandPct) && record.priceBandPct > 0
      ? record.priceBandPct
      : null;
  const narrowBandBlocked = bandVal !== null && bandVal < UNIVERSAL_MIN_PRICE_BAND_PCT;
  const circuitBlocked = Boolean(record.upperCircuitLocked) || narrowBandBlocked;
  const circuitPass = !circuitBlocked;
  const circuitTag = record.upperCircuitLocked
    ? 'Upper Circuit Locked'
    : narrowBandBlocked && bandVal !== null
      ? `Price Band ${bandVal}% < ${UNIVERSAL_MIN_PRICE_BAND_PCT}% Min`
      : 'Circuit / Band Blocked';
  rules.push({
    id: 'safety_circuit_band',
    factor: 'Price Action',
    label: 'Safety · Circuit & Price Band Gate',
    required: `No Upper Circuit & Band >= ${UNIVERSAL_MIN_PRICE_BAND_PCT}%`,
    actual: record.upperCircuitLocked
      ? `Upper Circuit Locked${bandVal !== null ? ` (${bandVal}% band)` : ''}`
      : bandVal !== null
        ? `${bandVal}% Daily Band`
        : 'Unlocked (Normal Band)',
    passed: circuitPass,
    rejectionTag: circuitTag,
  });

  // 3. Liquidity Gate (20-day median daily turnover >= ₹5.0 Cr Split/Bonus, >= ₹3.0 Cr Buyback)
  const minTurnoverCr =
    record.eventType === 'BUYBACK'
      ? UNIVERSAL_MIN_DAILY_VALUE_BUYBACK_CR
      : UNIVERSAL_MIN_DAILY_VALUE_CR;
  const turnoverVal = Number(record.avgDailyValueCr);
  const hasTurnover = Number.isFinite(turnoverVal) && turnoverVal >= 0;
  const liquidityPass = hasTurnover && turnoverVal >= minTurnoverCr;
  rules.push({
    id: 'safety_liquidity',
    factor: 'Price Action',
    label: `Safety · 20D Median Turnover (>= ₹${minTurnoverCr} Cr)`,
    required: `>= ₹${minTurnoverCr.toFixed(1)} Cr / day`,
    actual: hasTurnover ? `₹${turnoverVal.toFixed(1)} Cr` : 'Turnover N/A',
    passed: liquidityPass,
    rejectionTag: hasTurnover
      ? `Turnover ₹${turnoverVal.toFixed(1)} Cr < ₹${minTurnoverCr} Cr`
      : `Turnover N/A (< ₹${minTurnoverCr} Cr)`,
  });

  // 4. Market Cap Gate (>= ₹1,000 Cr)
  const hasMcap = typeof record.marketCapCr === 'number' && Number.isFinite(record.marketCapCr) && record.marketCapCr > 0;
  const mcapVal = hasMcap ? Number(record.marketCapCr) : null;
  const mcapUnverified = mcapVal === null && strictV2 && !isIntimation;
  if (mcapUnverified) missingFields.push('market_cap_cr');
  const marketCapPass =
    mcapVal !== null ? mcapVal >= UNIVERSAL_MIN_MARKET_CAP_CR : !strictV2;
  rules.push({
    id: 'safety_mcap',
    factor: 'Fundamental',
    label: `Safety · Market Cap (>= ₹${UNIVERSAL_MIN_MARKET_CAP_CR.toLocaleString('en-IN')} Cr)`,
    required: `>= ₹${UNIVERSAL_MIN_MARKET_CAP_CR.toLocaleString('en-IN')} Cr`,
    actual: mcapVal !== null ? `₹${Math.round(mcapVal).toLocaleString('en-IN')} Cr` : 'Market Cap Unverified',
    passed: marketCapPass,
    unverified: mcapVal === null && strictV2,
    rejectionTag:
      mcapVal !== null
        ? `MCap ₹${Math.round(mcapVal).toLocaleString('en-IN')} Cr < ₹${UNIVERSAL_MIN_MARKET_CAP_CR.toLocaleString('en-IN')} Cr`
        : 'Market Cap Unverified',
  });

  // 5. Combined Dilution Flag (Split/Bonus alongside QIP, Rights Issue, or Preferential Warrants within ±60d)
  const dilutionBlocked =
    (record.eventType === 'SPLIT' || record.eventType === 'BONUS') &&
    Boolean(record.combinedDilutionRedFlag);
  const dilutionPass = !dilutionBlocked;
  if (record.eventType === 'SPLIT' || record.eventType === 'BONUS') {
    rules.push({
      id: 'safety_dilution',
      factor: 'Event',
      label: 'Safety · Combined Dilution Check (±60d)',
      required: 'No QIP / Rights / Preferential Warrants within ±60d',
      actual: dilutionBlocked
        ? record.combinedDilutionDetail || 'QIP / Rights / Warrants Flagged'
        : 'Clean (No Dilution)',
      passed: dilutionPass,
      rejectionTag: record.combinedDilutionDetail
        ? `Combined Dilution Flag (${record.combinedDilutionDetail})`
        : 'Combined Dilution Flag',
    });
  }

  // 6. Entry-Day Gap-Up Exhaustion Hard Blocker (T+1 gap-up > +5% OR CMP > +6% above announcement close)
  const gapUpPct = Number(record.entryDayGapUpPct ?? 0);
  const announceClose =
    typeof record.finalApprovalPrice === 'number' && record.finalApprovalPrice > 0
      ? record.finalApprovalPrice
      : typeof record.boardMeetingPrice === 'number' && record.boardMeetingPrice > 0
        ? record.boardMeetingPrice
        : null;
  const cmpAboveAnnouncePct =
    announceClose !== null && announceClose > 0 && entryPrice > 0
      ? round2(((entryPrice - announceClose) / announceClose) * 100)
      : null;

  const gapExceeds5 = !isIntimation && Number.isFinite(gapUpPct) && gapUpPct > UNIVERSAL_MAX_GAP_UP_PCT;
  const cmpExceeds6 =
    !isIntimation &&
    cmpAboveAnnouncePct !== null &&
    cmpAboveAnnouncePct > UNIVERSAL_MAX_CMP_ABOVE_ANNOUNCE_PCT;
  const gapUpPass = !gapExceeds5 && !cmpExceeds6;
  const gapUpTag = gapExceeds5
    ? `Gap-Up +${gapUpPct.toFixed(1)}% > +${UNIVERSAL_MAX_GAP_UP_PCT}%`
    : cmpExceeds6 && cmpAboveAnnouncePct !== null
      ? `CMP +${cmpAboveAnnouncePct.toFixed(1)}% > +${UNIVERSAL_MAX_CMP_ABOVE_ANNOUNCE_PCT}% vs Notice`
      : 'Gap-Up Exhaustion';

  if (!isIntimation) {
    rules.push({
      id: 'safety_gap_up',
      factor: 'Price Action',
      label: `Safety · Entry Gap-Up Guard (<= +${UNIVERSAL_MAX_GAP_UP_PCT}% / +${UNIVERSAL_MAX_CMP_ABOVE_ANNOUNCE_PCT}%)`,
      required: `T+1 Gap <= +${UNIVERSAL_MAX_GAP_UP_PCT}% & CMP <= +${UNIVERSAL_MAX_CMP_ABOVE_ANNOUNCE_PCT}% vs Notice Close`,
      actual: `${gapUpPct >= 0 ? '+' : ''}${gapUpPct.toFixed(1)}% Day Gap${cmpAboveAnnouncePct !== null ? ` · ${cmpAboveAnnouncePct >= 0 ? '+' : ''}${cmpAboveAnnouncePct.toFixed(1)}% vs Notice` : ''}`,
      passed: gapUpPass,
      rejectionTag: gapUpTag,
    });
  }

  return {
    passed: asmGsmPass && circuitPass && liquidityPass && marketCapPass && dilutionPass && gapUpPass,
    circuitPass,
    liquidityPass,
    asmGsmPass,
    dilutionPass,
    marketCapPass,
    gapUpPass,
    rules,
    missingFields,
  };
}

function resolveVerdictAndScore(params: {
  rules: RuleCheckItem[];
  eventStage?: CorporateEventRecord['eventStage'];
  missingUnverifiedFields: string[];
  quantity: number;
  record: CorporateEventRecord;
}): { status: FilterVerdict; convictionScore: number } {
  const { rules, eventStage, missingUnverifiedFields, quantity, record } = params;
  if (quantity <= 0 && Number(record.entryPrice) > 0) {
    rules.push({
      id: 'cap_qty_check',
      factor: 'Event',
      label: 'Position Sizing (1 Share Affordability)',
      required: `Per-Trade Cap >= 1 Share (${formatPrice(record.entryPrice)})`,
      actual: `0 Shares — Increase Max Invest Per Trade above ${formatPrice(record.entryPrice)}`,
      passed: false,
      rejectionTag: `1 Share (${formatInr(record.entryPrice)}) > Per-Trade Cap`,
    });
  }
  const hardFailures = rules.filter((r) => !r.passed && !r.unverified);
  const passedCount = rules.filter((r) => r.passed).length;
  const baseRatio = rules.length > 0 ? passedCount / rules.length : 0;

  if (hardFailures.length > 0 || quantity <= 0) {
    return {
      status: 'SKIP',
      convictionScore: Math.max(5, Math.min(35, Math.round(baseRatio * 40))),
    };
  }
  if (eventStage === 'INTIMATION_ONLY') {
    return {
      status: 'PRE_WATCHLIST',
      convictionScore: Math.max(35, Math.min(62, Math.round(baseRatio * 68))),
    };
  }
  if (missingUnverifiedFields.length > 0) {
    return {
      status: 'PENDING_VERIFICATION',
      convictionScore: Math.max(40, Math.min(68, Math.round(baseRatio * 74))),
    };
  }

  let bonus = 0;
  if (record.avgDailyValueCr >= 50) bonus += 6;
  else if (record.avgDailyValueCr >= 10) bonus += 3;
  if (record.rsi14 >= 55 && record.rsi14 <= 78) bonus += 4;
  if ((record.marketCapCr ?? 0) >= 2000) bonus += 4;
  if ((record.avgDelivery5dPct ?? 0) >= UNIVERSAL_MIN_DELIVERY_5D_PCT) bonus += 2;
  if ((record.roePct ?? 0) >= BONUS_MIN_ROE_PCT) bonus += 2;
  return {
    status: 'PASS',
    convictionScore: Math.min(96, 78 + bonus),
  };
}

export function evaluateCorporateEvent(
  record: CorporateEventRecord,
  config: StrategyConfig
): EvaluatedEventTrade {
  const capital = Math.max(10_000, Number.isFinite(config.tradingCapital) ? config.tradingCapital : 250_000);
  const allocPct = Math.max(20, Math.min(25, Number.isFinite(config.splitBonusAllocationPct) ? config.splitBonusAllocationPct : 25));
  const maxInvestCap = Math.max(
    5_000,
    Number.isFinite(config.maxInvestPerTrade) ? Number(config.maxInvestPerTrade) : DEFAULT_MAX_INVEST_PER_TRADE
  );
  const bearishRegime = Boolean(config.marketRegimeBearish);
  const strictV2 = Boolean(record.strictAllIndiaV2);
  const yearSource =
    record.announceDate ||
    record.boardMeetingDate ||
    record.finalApprovalDate ||
    record.recordOrExDate ||
    '2026';
  const year = Number(String(yearSource).slice(0, 4)) || 2026;
  const entryPrice = Math.max(0.05, Number(record.entryPrice) || 0);
  const effectiveNoticeDate =
    record.announceDate || record.boardMeetingDate || record.finalApprovalDate || null;
  const buyDate =
    record.buyDate ||
    (effectiveNoticeDate ? addBusinessDaysIso(effectiveNoticeDate, 1) : record.recordOrExDate || '');
  const sellDate = record.tMinus1ExitDate || addBusinessDaysIso(record.recordOrExDate, -1);
  const holdingCalendarDays = diffCalendarDays(buyDate, sellDate);

  const rules: RuleCheckItem[] = [];
  const missingUnverifiedFields: string[] = [];

  const isIntimationStage = record.eventStage === 'INTIMATION_ONLY';

  // =========================================================================
  // A. UNIVERSAL SURVEILLANCE, CIRCUIT, LIQUIDITY, MCAP, DILUTION & GAP GATE (ALL STAGES)
  // =========================================================================
  const safetyGate = runUniversalSafetyGate(record);
  rules.push(...safetyGate.rules);
  for (const mf of safetyGate.missingFields) {
    if (!missingUnverifiedFields.includes(mf)) missingUnverifiedFields.push(mf);
  }

  // Block faked T0 when historical announcement date is missing on confirmed V2 live records
  const missingNoticeDate = strictV2 && !isIntimationStage && !effectiveNoticeDate;
  if (missingNoticeDate) {
    missingUnverifiedFields.push('announce_date');
    rules.push({
      id: 'notice_date_anchor',
      factor: 'Event',
      label: 'Notice Date Anchor (T0 Verification)',
      required: 'Verified BSE/NSE Board Meeting or Corp. Action Date',
      actual: 'Announcement Date Unresolved — Volume Anchor Blocked',
      passed: false,
      unverified: true,
      rejectionTag: 'Announcement Date Missing',
    });
  }

  // =========================================================================
  // B. STRATEGY 1: BUYBACK (FY 2026-27 Rules + Dual-Action T-1 Verdict)
  // =========================================================================
  if (record.eventType === 'BUYBACK') {
    const offerType = record.offerType ?? (strictV2 ? 'UNKNOWN' : 'TENDER');
    const buybackPrice = Math.max(0, Number(record.buybackPrice) || 0);
    const premiumPct = entryPrice > 0 ? round2(((buybackPrice - entryPrice) / entryPrice) * 100) : 0;
    const retailQuotaOk = record.sebiRetailQuotaApplicable !== false;

    const hasRunup =
      !missingNoticeDate &&
      typeof record.preAnnounce15dReturnPct === 'number' &&
      Number.isFinite(record.preAnnounce15dReturnPct);
    const ret15 = hasRunup ? Number(record.preAnnounce15dReturnPct) : null;
    const hasRsi = typeof record.rsi14 === 'number' && Number.isFinite(record.rsi14) && record.rsi14 > 0;
    const rsiVal = hasRsi ? Number(record.rsi14) : null;
    const volMult = missingNoticeDate ? 0 : Number(record.announcementVolumeMultiple ?? 0);
    const hasVol = Number.isFinite(volMult) && volMult > 0;

    // 1. Buyback Route Filter: Confirmed TENDER only (OPEN_MARKET = hard reject; UNKNOWN = PENDING_VERIFICATION)
    const isUnknownRoute = offerType === 'UNKNOWN';
    if (isUnknownRoute && !isIntimationStage) missingUnverifiedFields.push('buyback_route');
    rules.push({
      id: 'bb_route',
      factor: 'Event',
      label: '1 · Buyback Route Filter (Confirmed Tender Only)',
      required: 'Confirmed Tender Offer (Reject Open Market; Verify Unknown)',
      actual:
        offerType === 'TENDER'
          ? 'Confirmed Tender Offer'
          : offerType === 'OPEN_MARKET'
            ? 'Open Market (Blocked)'
            : isIntimationStage
              ? 'Route TBA (Verify Tender on Outcome)'
              : 'Route Unconfirmed — Verify Tender vs Open Market',
      passed: offerType === 'TENDER',
      unverified: isUnknownRoute,
      rejectionTag:
        offerType === 'OPEN_MARKET'
          ? 'Open Market Buyback Blocked'
          : 'Buyback Route Unconfirmed (VERIFY)',
    });

    // 2. Offer Premium Filter: Buyback Offer Price MUST be >= 20% higher than CMP
    const hasOfferPrice = buybackPrice > 0;
    const holdOfferForMeeting = isIntimationStage && !hasOfferPrice;
    if (!hasOfferPrice && strictV2 && !isIntimationStage) missingUnverifiedFields.push('buyback_offer_price');
    rules.push({
      id: 'bb_spread',
      factor: 'Event',
      label: '2 · Offer Premium Filter (>= 20%)',
      required: `Offer Price >= ${BUYBACK_MIN_PREMIUM_PCT}% above CMP`,
      actual: hasOfferPrice
        ? `${premiumPct.toFixed(1)}% (${formatPrice(buybackPrice)} vs ${formatPrice(entryPrice)})`
        : isIntimationStage
          ? `Board Meeting Pending — Trigger: Tender >= ${BUYBACK_MIN_PREMIUM_PCT}% Premium`
          : 'Offer Price Missing — Enter Offer Price or Run AI Audit',
      passed: hasOfferPrice && premiumPct >= BUYBACK_MIN_PREMIUM_PCT,
      unverified: holdOfferForMeeting || (!hasOfferPrice && strictV2),
      rejectionTag: hasOfferPrice
        ? `Offer Premium ${premiumPct.toFixed(1)}% < ${BUYBACK_MIN_PREMIUM_PCT}%`
        : 'Buyback Offer Price Missing',
    });

    // 3. Ticket Price & SEBI ₹1.9L Affordability Filter: CMP <= ₹6,000 AND floor(190000 / max(Offer, CMP*1.05)) >= 5 shares
    const sebiBufferPrice = Math.max(buybackPrice, entryPrice * 1.05);
    const maxSebiQuotaShares =
      sebiBufferPrice > 0 ? Math.max(0, Math.floor(SEBI_RETAIL_QUOTA_BUFFER_LIMIT / sebiBufferPrice)) : 0;
    const ticketPriceOk =
      entryPrice > 0 &&
      entryPrice <= BUYBACK_MAX_TICKET_PRICE &&
      maxSebiQuotaShares >= BUYBACK_MIN_AFFORDABLE_SHARES;
    rules.push({
      id: 'bb_ticket_price',
      factor: 'Price Action',
      label: `3 · Ticket Price & Quota Affordability (<= ₹${BUYBACK_MAX_TICKET_PRICE.toLocaleString('en-IN')}, >= ${BUYBACK_MIN_AFFORDABLE_SHARES} Qty)`,
      required: `CMP <= ₹${BUYBACK_MAX_TICKET_PRICE.toLocaleString('en-IN')} & >= ${BUYBACK_MIN_AFFORDABLE_SHARES} shares in ₹1.9L buffer`,
      actual: `${formatPrice(entryPrice)} (${maxSebiQuotaShares} max retail shares)`,
      passed: ticketPriceOk,
      rejectionTag:
        entryPrice > BUYBACK_MAX_TICKET_PRICE
          ? `Buyback Price ₹${Math.round(entryPrice).toLocaleString('en-IN')} > ₹${BUYBACK_MAX_TICKET_PRICE.toLocaleString('en-IN')} Max`
          : `SEBI ₹1.9L Quota < ${BUYBACK_MIN_AFFORDABLE_SHARES} Shares (${maxSebiQuotaShares} qty)`,
    });

    // 4. Pre-Rally & Volume Filter: 15D Gain <= +15%, RSI(14) <= 70, Post-Notice Vol >= 1.3x 20D Avg
    const pre15Ok = ret15 !== null && ret15 <= BUYBACK_MAX_PRE_15D_GAIN_PCT;
    const rsiOk = rsiVal !== null && rsiVal <= BUYBACK_MAX_RSI_14;
    const volOk = hasVol && volMult >= BUYBACK_MIN_VOLUME_MULT;
    const preRallyVolPassed = isIntimationStage ? pre15Ok && rsiOk : pre15Ok && rsiOk && volOk;
    const preRallyVolReasons: string[] = [];
    if (ret15 === null) preRallyVolReasons.push('15D Pre-Gain N/A');
    else if (!pre15Ok) preRallyVolReasons.push(`15D +${ret15.toFixed(1)}% > +${BUYBACK_MAX_PRE_15D_GAIN_PCT}%`);
    if (rsiVal === null) preRallyVolReasons.push('RSI(14) N/A');
    else if (!rsiOk) preRallyVolReasons.push(`RSI ${rsiVal.toFixed(1)} > ${BUYBACK_MAX_RSI_14}`);
    if (!isIntimationStage) {
      if (!hasVol) preRallyVolReasons.push('Post-Notice Vol N/A');
      else if (!volOk) preRallyVolReasons.push(`Vol ${volMult.toFixed(2)}x < ${BUYBACK_MIN_VOLUME_MULT}x`);
    }

    rules.push({
      id: 'bb_pre_rally_vol',
      factor: 'Technical',
      label: isIntimationStage
        ? '4 · Pre-Meeting Rally & RSI Check (Vol on Outcome)'
        : '4 · Pre-Rally & Volume Filter (15D, RSI & Vol)',
      required: isIntimationStage
        ? `15D <= +${BUYBACK_MAX_PRE_15D_GAIN_PCT}% · RSI <= ${BUYBACK_MAX_RSI_14} (Outcome Vol >= ${BUYBACK_MIN_VOLUME_MULT}x)`
        : `15D <= +${BUYBACK_MAX_PRE_15D_GAIN_PCT}% · RSI <= ${BUYBACK_MAX_RSI_14} · Vol >= ${BUYBACK_MIN_VOLUME_MULT}x`,
      actual: `${ret15 !== null ? `15D ${ret15 >= 0 ? '+' : ''}${ret15.toFixed(1)}%` : '15D N/A'} · ${rsiVal !== null ? `RSI ${rsiVal.toFixed(1)}` : 'RSI N/A'}${isIntimationStage ? ' · Vol check on Outcome' : ` · ${hasVol ? `Vol ${volMult.toFixed(2)}x` : 'Vol N/A'}`}`,
      passed: preRallyVolPassed,
      unverified: missingNoticeDate && !isIntimationStage,
      rejectionTag: preRallyVolReasons.join(' · ') || 'Pre-Rally / Volume Filter Failed',
    });

    const allocatedCapitalCap = Math.min(capital, BUYBACK_MAX_INVESTMENT_CAP, maxInvestCap);
    const rawQuantityBeforeTrim = Math.floor(allocatedCapitalCap / entryPrice);
    // SEBI ₹2,00,000 Retail Quota Buffer: floor(190000 / Math.max(OfferPrice, CMP * 1.05))
    const rawValueAtBuffer = round2(rawQuantityBeforeTrim * sebiBufferPrice);
    const needsSebiTrim = sebiBufferPrice > 0 && rawQuantityBeforeTrim > maxSebiQuotaShares;
    const quantity = needsSebiTrim ? maxSebiQuotaShares : rawQuantityBeforeTrim;
    const investedAmount = round2(quantity * entryPrice);
    const sebiBuybackValueAtOfferPrice = round2(quantity * Math.max(buybackPrice, entryPrice));

    const sebiLimitWarning = needsSebiTrim
      ? `SEBI ₹2,00,000 Retail Buffer Guard (₹1.9L safe cap): ${rawQuantityBeforeTrim} qty × ${formatPrice(sebiBufferPrice)} = ${formatInr(rawValueAtBuffer)}. Quantity auto-trimmed to ${quantity} shares (${formatInr(round2(quantity * sebiBufferPrice))} buffered) to stay safely under ₹2,00,000 on Record Date.`
      : undefined;

    const target95Price = round2(buybackPrice * BUYBACK_TARGET_PCT_OF_OFFER);
    const targetPct = entryPrice > 0 ? round2(((target95Price - entryPrice) / entryPrice) * 100) : 0;
    const stopLossPrice = round2(entryPrice * (1 - BUYBACK_STOP_LOSS_PCT / 100));
    const maxRiskInr = round2(Math.max(0, (entryPrice - stopLossPrice) * quantity));

    const acceptancePct = Math.max(
      0,
      Math.min(
        100,
        Number(record.estAcceptanceRatio ?? record.acceptanceRatioPct ?? BUYBACK_DEFAULT_ACCEPTANCE_PCT)
      )
    );
    const acceptedShares = Math.min(quantity, Math.round((quantity * acceptancePct) / 100));
    const unacceptedShares = Math.max(0, quantity - acceptedShares);
    const estCost = round2(investedAmount * BROKERAGE_SLIPPAGE_RATE);
    const unacceptedBreakevenPrice =
      unacceptedShares > 0
        ? round2(Math.max(0, (investedAmount + estCost - acceptedShares * buybackPrice) / unacceptedShares))
        : 0;

    const dualExit = hasOfferPrice
      ? computeBuybackDualExitVerdict({
          buybackPrice,
          currentPrice: entryPrice,
          estAcceptanceRatio: acceptancePct,
          sebiRetailQuotaApplicable: retailQuotaOk,
          sebiBuybackValueAtOfferPrice,
        })
      : undefined;

    const buyDateTimeLabel = `${buyDate} · 9:45 AM–10:15 AM IST (CMP > Intraday VWAP)`;
    const entryPriceZoneLabel = `${formatPrice(entryPrice)} – ${formatPrice(entryPrice * 1.015)}`;
    const sellDateTimeLabel = `${sellDate} @ 3:15 PM IST (or 95% Target ${formatPrice(target95Price)})`;
    const holdingTimelineNote = `${holdingCalendarDays} days to Record Date (Pre-Record 95% exit ~15–35d; +20d if tendered)`;

    const { status, convictionScore } = resolveVerdictAndScore({
      rules,
      eventStage: record.eventStage,
      missingUnverifiedFields,
      quantity,
      record,
    });

    if (status !== 'PASS') {
      return {
        record,
        year,
        status,
        rules,
        failedReasons: rules.filter((r) => !r.passed).map((r) => `${r.label}: ${r.actual}`),
        rejectionTags: rules.filter((r) => !r.passed && r.rejectionTag).map((r) => r.rejectionTag!),
        missingUnverifiedFields,
        aiConvictionScore: convictionScore,
        buyDateTimeLabel,
        entryPriceZoneLabel,
        sellDateTimeLabel,
        holdingCalendarDays,
        holdingTimelineNote,
        allocatedCapitalCap,
        rawQuantityBeforeTrim,
        quantity,
        investedAmount,
        sebiBuybackValueAtOfferPrice,
        sebiAutoTrimmed: needsSebiTrim,
        sebiLimitWarning,
        stopLossPrice,
        stopLossPct: BUYBACK_STOP_LOSS_PCT,
        maxRiskInr,
        targetPrice: target95Price,
        targetPct,
        buybackTarget95Price: target95Price,
        unacceptedBreakevenPrice,
        acceptedShares,
        unacceptedShares,
        buybackDualExitMode: dualExit?.mode,
        buybackDualExitBadge: dualExit?.badge,
        buybackRemainingPremiumPct: dualExit?.remainingPremiumPct,
        buybackDualExitAdvice: dualExit?.advice,
        exitType: 'SKIPPED',
        exitLabel:
          status === 'PRE_WATCHLIST'
            ? 'PRE-WATCHLIST — Awaiting Board Approval'
            : status === 'PENDING_VERIFICATION'
              ? 'PENDING VERIFICATION — Verify Missing Data'
              : 'AVOID — Blocked by Filter',
        effectiveExitPrice: entryPrice,
        grossProceeds: 0,
        grossPnl: 0,
        grossRoiPct: 0,
        brokerageAndSlippage: 0,
        profitAfterCost: 0,
        stcgTax: 0,
        netPnl: 0,
        netRoiPct: 0,
      };
    }

    const lowestPre = Number(record.lowestPreRecordPrice ?? entryPrice);
    const peakPre = Number(record.preRecordPeakPrice ?? 0);
    const slHit = lowestPre > 0 && lowestPre <= stopLossPrice;
    const hit95Target = !slHit && target95Price > 0 && peakPre >= target95Price;

    let exitType: ExitTriggerType;
    let exitLabel: string;
    let grossProceeds: number;
    let effectiveExitPrice: number;

    if (slHit) {
      exitType = 'STOP_LOSS_HIT';
      exitLabel = `Pre-Record -7% Hard SL (${formatPrice(stopLossPrice)})`;
      effectiveExitPrice = stopLossPrice;
      grossProceeds = round2(quantity * stopLossPrice);
    } else if (hit95Target) {
      exitType = 'TARGET_95_OPEN_MARKET';
      exitLabel = `95% Open-Market Target (${formatPrice(target95Price)})`;
      effectiveExitPrice = target95Price;
      grossProceeds = round2(quantity * target95Price);
    } else {
      exitType = 'RECORD_DATE_TENDER';
      const postExit = Number(record.postRecordExitPrice ?? entryPrice);
      grossProceeds = round2(acceptedShares * buybackPrice + unacceptedShares * postExit);
      effectiveExitPrice = quantity > 0 ? round2(grossProceeds / quantity) : entryPrice;
      exitLabel = `100% Tender (${acceptancePct}% acc @ ${formatPrice(buybackPrice)}, rest @ ${formatPrice(postExit)})`;
    }

    const grossPnl = round2(grossProceeds - investedAmount);
    const grossRoiPct = investedAmount > 0 ? round2((grossPnl / investedAmount) * 100) : 0;
    const brokerageAndSlippage = round2(investedAmount * BROKERAGE_SLIPPAGE_RATE);
    const profitAfterCost = round2(grossPnl - brokerageAndSlippage);
    const stcgTax = profitAfterCost > 0 ? round2(profitAfterCost * STCG_TAX_RATE) : 0;
    const netPnl = round2(profitAfterCost - stcgTax);
    const netRoiPct = investedAmount > 0 ? round2((netPnl / investedAmount) * 100) : 0;

    return {
      record,
      year,
      status: 'PASS',
      rules,
      failedReasons: [],
      rejectionTags: [],
      missingUnverifiedFields: [],
      aiConvictionScore: convictionScore,
      buyDateTimeLabel,
      entryPriceZoneLabel,
      sellDateTimeLabel,
      holdingCalendarDays,
      holdingTimelineNote,
      allocatedCapitalCap,
      rawQuantityBeforeTrim,
      quantity,
      investedAmount,
      sebiBuybackValueAtOfferPrice,
      sebiAutoTrimmed: needsSebiTrim,
      sebiLimitWarning,
      stopLossPrice,
      stopLossPct: BUYBACK_STOP_LOSS_PCT,
      maxRiskInr,
      targetPrice: target95Price,
      targetPct,
      buybackTarget95Price: target95Price,
      unacceptedBreakevenPrice,
      acceptedShares,
      unacceptedShares,
      buybackDualExitMode: dualExit?.mode,
      buybackDualExitBadge: dualExit?.badge,
      buybackRemainingPremiumPct: dualExit?.remainingPremiumPct,
      buybackEstAcceptanceRatioPct: dualExit?.estAcceptanceRatio,
      buybackDualExitAdvice: dualExit?.advice,
      exitType,
      exitLabel,
      effectiveExitPrice,
      grossProceeds,
      grossPnl,
      grossRoiPct,
      brokerageAndSlippage,
      profitAfterCost,
      stcgTax,
      netPnl,
      netRoiPct,
    };
  }

  // =========================================================================
  // C. STRATEGY 2: STOCK SPLIT (FY 2026-27 Production Rules)
  // =========================================================================
  if (record.eventType === 'SPLIT') {
    const isReverseSplit =
      /\b(reverse|consolidat)/i.test(record.splitRatioLabel || '') ||
      (typeof record.splitFactor === 'number' && record.splitFactor > 0 && record.splitFactor < 1);
    const splitFactor = isReverseSplit
      ? 0
      : typeof record.splitFactor === 'number' && record.splitFactor > 0
        ? record.splitFactor
        : parseSplitRatioFactor(record.splitRatioLabel || '');
    const announcementPrice =
      typeof record.boardMeetingPrice === 'number' &&
      Number.isFinite(record.boardMeetingPrice) &&
      record.boardMeetingPrice > 0
        ? record.boardMeetingPrice
        : typeof record.finalApprovalPrice === 'number' &&
            Number.isFinite(record.finalApprovalPrice) &&
            record.finalApprovalPrice > 0
          ? record.finalApprovalPrice
          : entryPrice;
    const hasRunup =
      !missingNoticeDate &&
      typeof record.preAnnounce15dReturnPct === 'number' &&
      Number.isFinite(record.preAnnounce15dReturnPct);
    const ret15 = hasRunup ? Number(record.preAnnounce15dReturnPct) : null;
    const hasRsi = typeof record.rsi14 === 'number' && Number.isFinite(record.rsi14) && record.rsi14 > 0;
    const rsiVal = hasRsi ? Number(record.rsi14) : null;
    const volMult = missingNoticeDate ? 0 : Number(record.announcementVolumeMultiple ?? 0);
    const hasVol = Number.isFinite(volMult) && volMult > 0;
    const hasRoe = typeof record.roePct === 'number' && Number.isFinite(record.roePct);
    const roeVal = hasRoe ? Number(record.roePct) : null;

    // 1. Ratio Filter: Split ratio MUST be >= 2:1 (reject reverse splits)
    const hasExplicitSplitRatio =
      Boolean(record.splitRatioLabel && record.splitRatioLabel.trim()) ||
      (typeof record.splitFactor === 'number' && record.splitFactor > 0);
    const holdSplitRatioForMeeting = isIntimationStage && !hasExplicitSplitRatio;
    rules.push({
      id: 'sp_ratio',
      factor: 'Event',
      label: '1 · Ratio Filter (>= 2:1)',
      required: '>= 2:1 (₹10→₹5/₹2/₹1; reject reverse splits)',
      actual: holdSplitRatioForMeeting
        ? 'Board Meeting Pending — Trigger: Split >= 2:1'
        : isReverseSplit
          ? `Reverse Split (${record.splitRatioLabel || 'Consolidation'})`
          : record.splitRatioLabel || `${splitFactor}:1`,
      passed: !holdSplitRatioForMeeting && !isReverseSplit && splitFactor >= SPLIT_MIN_FACTOR,
      unverified: holdSplitRatioForMeeting,
      rejectionTag: isReverseSplit
        ? 'Reverse Split Blocked'
        : `Split Ratio ${record.splitRatioLabel || `${splitFactor}:1`} < 2:1`,
    });

    // 2. Price Filter: ₹250 – ₹5,000 (eliminates penny operator traps below ₹250)
    const splitPricePass =
      announcementPrice >= SPLIT_MIN_ANNOUNCEMENT_PRICE &&
      announcementPrice <= SPLIT_MAX_ANNOUNCEMENT_PRICE;
    rules.push({
      id: 'sb_price_range',
      factor: 'Price Action',
      label: `2 · Split Price Range (₹${SPLIT_MIN_ANNOUNCEMENT_PRICE} – ₹${SPLIT_MAX_ANNOUNCEMENT_PRICE.toLocaleString('en-IN')})`,
      required: `₹${SPLIT_MIN_ANNOUNCEMENT_PRICE} – ₹${SPLIT_MAX_ANNOUNCEMENT_PRICE.toLocaleString('en-IN')}`,
      actual: formatPrice(announcementPrice),
      passed: splitPricePass,
      rejectionTag:
        announcementPrice < SPLIT_MIN_ANNOUNCEMENT_PRICE
          ? `Split Price ₹${Math.round(announcementPrice)} < ₹${SPLIT_MIN_ANNOUNCEMENT_PRICE} Min`
          : `Split Price ₹${Math.round(announcementPrice).toLocaleString('en-IN')} > ₹${SPLIT_MAX_ANNOUNCEMENT_PRICE.toLocaleString('en-IN')} Max`,
    });

    // 3. Pre-Rally Filter: 15-trading-day gain prior to announcement <= +15% AND RSI(14) <= 70
    const preRallyPassed =
      ret15 !== null &&
      ret15 <= BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT &&
      rsiVal !== null &&
      rsiVal <= BONUS_SPLIT_MAX_RSI_14;
    const preRallyRejection =
      ret15 === null
        ? '15D Pre-Gain Data N/A'
        : ret15 > BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT && (rsiVal === null || rsiVal > BONUS_SPLIT_MAX_RSI_14)
          ? `15D +${ret15.toFixed(1)}% > +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}% & RSI ${rsiVal?.toFixed(0) ?? 'N/A'} > ${BONUS_SPLIT_MAX_RSI_14}`
          : ret15 > BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT
            ? `15D Pre-Gain +${ret15.toFixed(1)}% > +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}%`
            : rsiVal === null
              ? 'RSI(14) Data N/A'
              : `RSI ${rsiVal.toFixed(1)} > ${BONUS_SPLIT_MAX_RSI_14}`;
    rules.push({
      id: 'sb_pre_rally',
      factor: 'Technical',
      label: '3 · Pre-Rally Filter (15D Gain & RSI)',
      required: `15D Pre-Gain <= +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}% & RSI(14) <= ${BONUS_SPLIT_MAX_RSI_14}`,
      actual: `${ret15 !== null ? `15D ${ret15 >= 0 ? '+' : ''}${ret15.toFixed(1)}%` : '15D N/A'} · ${rsiVal !== null ? `RSI ${rsiVal.toFixed(1)}` : 'RSI N/A'}`,
      passed: preRallyPassed,
      unverified: missingNoticeDate && !isIntimationStage,
      rejectionTag: preRallyRejection,
    });

    // 4. Volume Confirmation Filter: Post-announcement volume spike >= 1.5x vs 20D avg
    rules.push({
      id: 'sb_volume_spike',
      factor: 'Price Action',
      label: '4 · Volume Confirmation Filter (1–3D Post-Notice)',
      required: `>= ${BONUS_SPLIT_MIN_VOLUME_MULT}x 20-Day Avg Volume`,
      actual: isIntimationStage
        ? `Outcome ke baad check hoga (Trigger >= ${BONUS_SPLIT_MIN_VOLUME_MULT}x)`
        : hasVol
          ? `${volMult.toFixed(2)}x 20D Avg Vol`
          : 'Volume Spike N/A',
      passed: !isIntimationStage && hasVol && volMult >= BONUS_SPLIT_MIN_VOLUME_MULT,
      unverified: isIntimationStage || missingNoticeDate,
      rejectionTag: hasVol
        ? `Vol ${volMult.toFixed(2)}x < ${BONUS_SPLIT_MIN_VOLUME_MULT}x Min`
        : 'Volume Data N/A',
    });

    // 5. Quality Filter: Return on Equity (ROE) MUST be > 0%
    rules.push({
      id: 'sb_quality_roe',
      factor: 'Fundamental',
      label: '5 · Quality Filter (ROE > 0%)',
      required: 'ROE > 0%',
      actual: roeVal !== null ? `ROE ${roeVal.toFixed(1)}%` : 'ROE N/A',
      passed: roeVal !== null && roeVal > SPLIT_MIN_ROE_PCT,
      unverified: isIntimationStage && roeVal === null,
      rejectionTag: roeVal !== null ? `ROE ${roeVal.toFixed(1)}% <= 0%` : 'ROE Data N/A',
    });

    const baseCap = Math.min(capital, round2(capital * (allocPct / 100)), maxInvestCap);
    const allocatedCapitalCap = bearishRegime ? round2(baseCap * 0.5) : baseCap;
    const quantity = Math.floor(allocatedCapitalCap / entryPrice);
    const investedAmount = round2(quantity * entryPrice);
    const stopLossPrice = round2(entryPrice * (1 - SPLIT_STOP_LOSS_PCT / 100));
    const targetPrice = round2(entryPrice * (1 + SPLIT_TRAILING_TARGET_PCT / 100));
    const maxRiskInr = round2(Math.max(0, (entryPrice - stopLossPrice) * quantity));

    const buyDateTimeLabel = `${buyDate} · 9:45 AM – 10:15 AM IST (CMP > VWAP & > 15m High)`;
    const entryPriceZoneLabel = `${formatPrice(entryPrice)} – ${formatPrice(entryPrice * 1.015)}`;
    const sellDateTimeLabel = `${sellDate} @ 3:15 PM IST (T-1 Compulsory Golden Exit)`;
    const holdingTimelineNote = `${holdingCalendarDays} calendar days (Ideal pre-split window: 10–25 days)`;

    const { status, convictionScore } = resolveVerdictAndScore({
      rules,
      eventStage: record.eventStage,
      missingUnverifiedFields,
      quantity,
      record,
    });

    if (status !== 'PASS') {
      return {
        record,
        year,
        status,
        rules,
        failedReasons: rules.filter((r) => !r.passed).map((r) => `${r.label}: ${r.actual}`),
        rejectionTags: rules.filter((r) => !r.passed && r.rejectionTag).map((r) => r.rejectionTag!),
        missingUnverifiedFields,
        aiConvictionScore: convictionScore,
        bearishRegimeHalved: bearishRegime,
        buyDateTimeLabel,
        entryPriceZoneLabel,
        sellDateTimeLabel,
        holdingCalendarDays,
        holdingTimelineNote,
        allocatedCapitalCap,
        rawQuantityBeforeTrim: quantity,
        quantity,
        investedAmount,
        stopLossPrice,
        stopLossPct: SPLIT_STOP_LOSS_PCT,
        maxRiskInr,
        targetPrice,
        targetPct: SPLIT_TRAILING_TARGET_PCT,
        exitType: 'SKIPPED',
        exitLabel:
          status === 'PRE_WATCHLIST'
            ? 'PRE-WATCHLIST — Awaiting Board Approval'
            : status === 'PENDING_VERIFICATION'
              ? 'PENDING VERIFICATION — Verify Missing Data'
              : 'AVOID — Blocked by Filter',
        effectiveExitPrice: entryPrice,
        grossProceeds: 0,
        grossPnl: 0,
        grossRoiPct: 0,
        brokerageAndSlippage: 0,
        profitAfterCost: 0,
        stcgTax: 0,
        netPnl: 0,
        netRoiPct: 0,
      };
    }

    const lowest = Number(record.lowestPriceBeforeExit ?? entryPrice);
    const peak = Number(record.peakPriceBeforeExit ?? record.tMinus1ExitPrice ?? entryPrice);
    const tMinus1Price = Number(record.tMinus1ExitPrice ?? entryPrice);
    const slHit = lowest > 0 && lowest <= stopLossPrice;
    const hitTrailingTarget = !slHit && peak >= targetPrice;

    let exitType: ExitTriggerType;
    let exitLabel: string;
    let grossProceeds: number;
    let effectiveExitPrice: number;

    if (slHit) {
      exitType = 'STOP_LOSS_HIT';
      exitLabel = `Strict -5% Hard SL (${formatPrice(stopLossPrice)})`;
      effectiveExitPrice = stopLossPrice;
      grossProceeds = round2(quantity * stopLossPrice);
    } else if (hitTrailingTarget) {
      // Book 50% at +10–12% Target, trail remaining 50% via 10-EMA / Prev Day Low (floor at Cost) until T-1 3:15 PM
      const halfQty = Math.floor(quantity / 2);
      const remQty = quantity - halfQty;
      const remExitPrice = Math.max(entryPrice, tMinus1Price);
      grossProceeds = round2(halfQty * targetPrice + remQty * remExitPrice);
      effectiveExitPrice = round2(grossProceeds / quantity);
      exitType = 'PARTIAL_TARGET_AND_T_MINUS_1';
      exitLabel = `50% @ +12% (${formatPrice(targetPrice)}) + 50% Trail 10-EMA/T-1 (${formatPrice(remExitPrice)})`;
    } else {
      exitType = 'GOLDEN_EXIT_T_MINUS_1';
      effectiveExitPrice = tMinus1Price;
      grossProceeds = round2(quantity * tMinus1Price);
      exitLabel = `T-1 3:15 PM Golden Exit (${formatPrice(tMinus1Price)})`;
    }

    const grossPnl = round2(grossProceeds - investedAmount);
    const grossRoiPct = investedAmount > 0 ? round2((grossPnl / investedAmount) * 100) : 0;
    const brokerageAndSlippage = round2(investedAmount * BROKERAGE_SLIPPAGE_RATE);
    const profitAfterCost = round2(grossPnl - brokerageAndSlippage);
    const stcgTax = profitAfterCost > 0 ? round2(profitAfterCost * STCG_TAX_RATE) : 0;
    const netPnl = round2(profitAfterCost - stcgTax);
    const netRoiPct = investedAmount > 0 ? round2((netPnl / investedAmount) * 100) : 0;

    return {
      record,
      year,
      status: 'PASS',
      rules,
      failedReasons: [],
      rejectionTags: [],
      missingUnverifiedFields: [],
      aiConvictionScore: convictionScore,
      bearishRegimeHalved: bearishRegime,
      buyDateTimeLabel,
      entryPriceZoneLabel,
      sellDateTimeLabel,
      holdingCalendarDays,
      holdingTimelineNote,
      allocatedCapitalCap,
      rawQuantityBeforeTrim: quantity,
      quantity,
      investedAmount,
      stopLossPrice,
      stopLossPct: SPLIT_STOP_LOSS_PCT,
      maxRiskInr,
      targetPrice,
      targetPct: SPLIT_TRAILING_TARGET_PCT,
      exitType,
      exitLabel,
      effectiveExitPrice,
      grossProceeds,
      grossPnl,
      grossRoiPct,
      brokerageAndSlippage,
      profitAfterCost,
      stcgTax,
      netPnl,
      netRoiPct,
    };
  }

  // =========================================================================
  // D. STRATEGY 3: BONUS ISSUE (FY 2026-27 Production Rules)
  // =========================================================================
  const bonusVal =
    typeof record.bonusRatioValue === 'number' && record.bonusRatioValue > 0
      ? record.bonusRatioValue
      : parseBonusRatioValue(record.bonusRatioLabel || '');
  const announcementPrice =
    typeof record.boardMeetingPrice === 'number' &&
    Number.isFinite(record.boardMeetingPrice) &&
    record.boardMeetingPrice > 0
      ? record.boardMeetingPrice
      : typeof record.finalApprovalPrice === 'number' &&
          Number.isFinite(record.finalApprovalPrice) &&
          record.finalApprovalPrice > 0
        ? record.finalApprovalPrice
        : entryPrice;
  const hasRunup =
    !missingNoticeDate &&
    typeof record.preAnnounce15dReturnPct === 'number' &&
    Number.isFinite(record.preAnnounce15dReturnPct);
  const ret15 = hasRunup ? Number(record.preAnnounce15dReturnPct) : null;
  const hasRsi = typeof record.rsi14 === 'number' && Number.isFinite(record.rsi14) && record.rsi14 > 0;
  const rsiVal = hasRsi ? Number(record.rsi14) : null;
  const volMult = missingNoticeDate ? 0 : Number(record.announcementVolumeMultiple ?? 0);
  const hasVol = Number.isFinite(volMult) && volMult > 0;
  const hasRoe = typeof record.roePct === 'number' && Number.isFinite(record.roePct);
  const roeVal = hasRoe ? Number(record.roePct) : null;

  // 1. Ratio Filter: Bonus ratio MUST be >= 1:1 (1:1, 2:1, 3:1, etc.)
  const hasExplicitBonusRatio =
    Boolean(record.bonusRatioLabel && record.bonusRatioLabel.trim()) ||
    (typeof record.bonusRatioValue === 'number' && record.bonusRatioValue > 0);
  const holdBonusRatioForMeeting = isIntimationStage && !hasExplicitBonusRatio;
  rules.push({
    id: 'bn_ratio',
    factor: 'Event',
    label: '1 · Ratio Filter (>= 1:1)',
    required: '>= 1:1 (1:1, 2:1, 3:1, etc.)',
    actual: holdBonusRatioForMeeting
      ? 'Board Meeting Pending — Trigger: Bonus >= 1:1'
      : record.bonusRatioLabel || `${bonusVal}:1`,
    passed: !holdBonusRatioForMeeting && bonusVal >= BONUS_MIN_RATIO_VALUE,
    unverified: holdBonusRatioForMeeting,
    rejectionTag: `Bonus Ratio ${record.bonusRatioLabel || `${bonusVal}:1`} < 1:1`,
  });

  // 2. Price Filter: ₹300 – ₹6,000
  const bonusPricePass =
    announcementPrice >= BONUS_MIN_ANNOUNCEMENT_PRICE &&
    announcementPrice <= BONUS_MAX_ANNOUNCEMENT_PRICE;
  rules.push({
    id: 'sb_price_range',
    factor: 'Price Action',
    label: `2 · Bonus Price Range (₹${BONUS_MIN_ANNOUNCEMENT_PRICE} – ₹${BONUS_MAX_ANNOUNCEMENT_PRICE.toLocaleString('en-IN')})`,
    required: `₹${BONUS_MIN_ANNOUNCEMENT_PRICE} – ₹${BONUS_MAX_ANNOUNCEMENT_PRICE.toLocaleString('en-IN')}`,
    actual: formatPrice(announcementPrice),
    passed: bonusPricePass,
    rejectionTag:
      announcementPrice < BONUS_MIN_ANNOUNCEMENT_PRICE
        ? `Bonus Price ₹${Math.round(announcementPrice)} < ₹${BONUS_MIN_ANNOUNCEMENT_PRICE} Min`
        : `Bonus Price ₹${Math.round(announcementPrice).toLocaleString('en-IN')} > ₹${BONUS_MAX_ANNOUNCEMENT_PRICE.toLocaleString('en-IN')} Max`,
  });

  // 3. Pre-Rally Filter: 15-trading-day gain prior to announcement <= +15% AND RSI(14) <= 70
  const preRallyPassed =
    ret15 !== null &&
    ret15 <= BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT &&
    rsiVal !== null &&
    rsiVal <= BONUS_SPLIT_MAX_RSI_14;
  const preRallyRejection =
    ret15 === null
      ? '15D Pre-Gain Data N/A'
      : ret15 > BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT && (rsiVal === null || rsiVal > BONUS_SPLIT_MAX_RSI_14)
        ? `15D +${ret15.toFixed(1)}% > +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}% & RSI ${rsiVal?.toFixed(0) ?? 'N/A'} > ${BONUS_SPLIT_MAX_RSI_14}`
        : ret15 > BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT
          ? `15D Pre-Gain +${ret15.toFixed(1)}% > +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}%`
          : rsiVal === null
            ? 'RSI(14) Data N/A'
            : `RSI ${rsiVal.toFixed(1)} > ${BONUS_SPLIT_MAX_RSI_14}`;
  rules.push({
    id: 'sb_pre_rally',
    factor: 'Technical',
    label: '3 · Pre-Rally Filter (15D Gain & RSI)',
    required: `15D Pre-Gain <= +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}% & RSI(14) <= ${BONUS_SPLIT_MAX_RSI_14}`,
    actual: `${ret15 !== null ? `15D ${ret15 >= 0 ? '+' : ''}${ret15.toFixed(1)}%` : '15D N/A'} · ${rsiVal !== null ? `RSI ${rsiVal.toFixed(1)}` : 'RSI N/A'}`,
    passed: preRallyPassed,
    unverified: missingNoticeDate && !isIntimationStage,
    rejectionTag: preRallyRejection,
  });

  // 4. Volume Confirmation Filter: Post-announcement volume spike >= 1.5x vs 20D avg
  rules.push({
    id: 'sb_volume_spike',
    factor: 'Price Action',
    label: '4 · Volume Confirmation Filter (1–3D Post-Notice)',
    required: `>= ${BONUS_SPLIT_MIN_VOLUME_MULT}x 20-Day Avg Volume`,
    actual: isIntimationStage
      ? `Outcome ke baad check hoga (Trigger >= ${BONUS_SPLIT_MIN_VOLUME_MULT}x)`
      : hasVol
        ? `${volMult.toFixed(2)}x 20D Avg Vol`
        : 'Volume Spike N/A',
    passed: !isIntimationStage && hasVol && volMult >= BONUS_SPLIT_MIN_VOLUME_MULT,
    unverified: isIntimationStage || missingNoticeDate,
    rejectionTag: hasVol
      ? `Vol ${volMult.toFixed(2)}x < ${BONUS_SPLIT_MIN_VOLUME_MULT}x Min`
      : 'Volume Data N/A',
  });

  // 5. Quality Filter: ROE >= 12% + Positive Net Profit / Operating Cash Flow
  const roeOk = roeVal !== null && roeVal >= BONUS_MIN_ROE_PCT;
  const profitFailed = record.netProfitPositive === false;
  const ocfFailed = record.operatingCashflowPositive === false;
  const bonusQualityPassed = roeOk && !profitFailed && !ocfFailed;
  const bonusQualityTag = profitFailed
    ? 'Net Profit Negative'
    : ocfFailed
      ? 'Operating Cash Flow Negative'
      : roeVal !== null
        ? `ROE ${roeVal.toFixed(1)}% < ${BONUS_MIN_ROE_PCT}% Min`
        : 'ROE Data N/A';
  const profitLabel =
    record.netProfitPositive === true
      ? 'PAT +ve'
      : record.netProfitPositive === false
        ? 'PAT -ve'
        : 'PAT N/A';
  const ocfLabel =
    record.operatingCashflowPositive === true
      ? 'OCF +ve'
      : record.operatingCashflowPositive === false
        ? 'OCF -ve'
        : null;
  rules.push({
    id: 'sb_quality_roe',
    factor: 'Fundamental',
    label: `5 · Quality Filter (ROE >= ${BONUS_MIN_ROE_PCT}% & +ve PAT/OCF)`,
    required: `ROE >= ${BONUS_MIN_ROE_PCT}% & Positive Net Profit / OCF`,
    actual: `${roeVal !== null ? `ROE ${roeVal.toFixed(1)}%` : 'ROE N/A'} · ${profitLabel}${ocfLabel ? ` · ${ocfLabel}` : ''}`,
    passed: bonusQualityPassed,
    unverified: isIntimationStage && roeVal === null && !profitFailed && !ocfFailed,
    rejectionTag: bonusQualityTag,
  });

  const baseCap = Math.min(capital, round2(capital * (allocPct / 100)), maxInvestCap);
  const allocatedCapitalCap = bearishRegime ? round2(baseCap * 0.5) : baseCap;
  const quantity = Math.floor(allocatedCapitalCap / entryPrice);
  const investedAmount = round2(quantity * entryPrice);
  const stopLossPrice = round2(entryPrice * (1 - BONUS_STOP_LOSS_PCT / 100));
  const targetPrice = round2(entryPrice * (1 + BONUS_TARGET_PCT / 100));
  const maxRiskInr = round2(Math.max(0, (entryPrice - stopLossPrice) * quantity));

  const buyDateTimeLabel = `${buyDate} · 9:45 AM – 10:15 AM IST (CMP > Intraday VWAP)`;
  const entryPriceZoneLabel = `${formatPrice(entryPrice)} – ${formatPrice(entryPrice * 1.015)}`;
  const sellDateTimeLabel = `${sellDate} @ 3:15 PM IST (T-1 Compulsory Golden Exit)`;
  const holdingTimelineNote = `${holdingCalendarDays} calendar days (Ideal pre-bonus window: 8–22 days)`;

  const { status, convictionScore } = resolveVerdictAndScore({
    rules,
    eventStage: record.eventStage,
    missingUnverifiedFields,
    quantity,
    record,
  });

  if (status !== 'PASS') {
    return {
      record,
      year,
      status,
      rules,
      failedReasons: rules.filter((r) => !r.passed).map((r) => `${r.label}: ${r.actual}`),
      rejectionTags: rules.filter((r) => !r.passed && r.rejectionTag).map((r) => r.rejectionTag!),
      missingUnverifiedFields,
      aiConvictionScore: convictionScore,
      bearishRegimeHalved: bearishRegime,
      buyDateTimeLabel,
      entryPriceZoneLabel,
      sellDateTimeLabel,
      holdingCalendarDays,
      holdingTimelineNote,
      allocatedCapitalCap,
      rawQuantityBeforeTrim: quantity,
      quantity,
      investedAmount,
      stopLossPrice,
      stopLossPct: BONUS_STOP_LOSS_PCT,
      maxRiskInr,
      targetPrice,
      targetPct: BONUS_TARGET_PCT,
      exitType: 'SKIPPED',
      exitLabel:
        status === 'PRE_WATCHLIST'
          ? 'PRE-WATCHLIST — Awaiting Board Approval'
          : status === 'PENDING_VERIFICATION'
            ? 'PENDING VERIFICATION — Verify Missing Data'
            : 'AVOID — Blocked by Filter',
      effectiveExitPrice: entryPrice,
      grossProceeds: 0,
      grossPnl: 0,
      grossRoiPct: 0,
      brokerageAndSlippage: 0,
      profitAfterCost: 0,
      stcgTax: 0,
      netPnl: 0,
      netRoiPct: 0,
    };
  }

  const lowest = Number(record.lowestPriceBeforeExit ?? entryPrice);
  const peak = Number(record.peakPriceBeforeExit ?? record.tMinus1ExitPrice ?? entryPrice);
  const tMinus1Price = Number(record.tMinus1ExitPrice ?? entryPrice);
  const slHit = lowest > 0 && lowest <= stopLossPrice;
  const targetHit = !slHit && peak >= targetPrice;

  let exitType: ExitTriggerType;
  let exitLabel: string;
  let effectiveExitPrice: number;

  if (slHit) {
    exitType = 'STOP_LOSS_HIT';
    effectiveExitPrice = stopLossPrice;
    exitLabel = `Strict -6% Hard SL (${formatPrice(stopLossPrice)})`;
  } else if (targetHit) {
    exitType = 'TARGET_14_HIT';
    effectiveExitPrice = targetPrice;
    exitLabel = `+14% Target Hit (${formatPrice(targetPrice)})`;
  } else {
    exitType = 'GOLDEN_EXIT_T_MINUS_1';
    effectiveExitPrice = tMinus1Price;
    exitLabel = `T-1 3:15 PM Golden Exit (${formatPrice(tMinus1Price)})`;
  }

  const grossProceeds = round2(quantity * effectiveExitPrice);
  const grossPnl = round2(grossProceeds - investedAmount);
  const grossRoiPct = investedAmount > 0 ? round2((grossPnl / investedAmount) * 100) : 0;
  const brokerageAndSlippage = round2(investedAmount * BROKERAGE_SLIPPAGE_RATE);
  const profitAfterCost = round2(grossPnl - brokerageAndSlippage);
  const stcgTax = profitAfterCost > 0 ? round2(profitAfterCost * STCG_TAX_RATE) : 0;
  const netPnl = round2(profitAfterCost - stcgTax);
  const netRoiPct = investedAmount > 0 ? round2((netPnl / investedAmount) * 100) : 0;

  return {
    record,
    year,
    status: 'PASS',
    rules,
    failedReasons: [],
    rejectionTags: [],
    missingUnverifiedFields: [],
    aiConvictionScore: convictionScore,
    bearishRegimeHalved: bearishRegime,
    buyDateTimeLabel,
    entryPriceZoneLabel,
    sellDateTimeLabel,
    holdingCalendarDays,
    holdingTimelineNote,
    allocatedCapitalCap,
    rawQuantityBeforeTrim: quantity,
    quantity,
    investedAmount,
    stopLossPrice,
    stopLossPct: BONUS_STOP_LOSS_PCT,
    maxRiskInr,
    targetPrice,
    targetPct: BONUS_TARGET_PCT,
    exitType,
    exitLabel,
    effectiveExitPrice,
    grossProceeds,
    grossPnl,
    grossRoiPct,
    brokerageAndSlippage,
    profitAfterCost,
    stcgTax,
    netPnl,
    netRoiPct,
  };
}

/**
 * Deterministic V2 JSON Decision Builder matching exact Section 6 Schema.
 */
export function buildEventV2DecisionJson(
  evaluated: EvaluatedEventTrade,
  opts?: {
    recordDateConfirmed?: boolean;
    timingPass?: boolean;
    projectedTargetNetPnl?: number;
  }
): EventV2DecisionJson {
  const { record, rules } = evaluated;
  const rulePass = (id: string, fallback = true) => {
    const found = rules.find((r) => r.id === id);
    return found ? found.passed : fallback;
  };
  const strategyIds = [
    'bb_route',
    'bb_spread',
    'bb_ticket_price',
    'bb_pre_rally_vol',
    'sp_ratio',
    'bn_ratio',
    'sb_price_range',
    'sb_pre_rally',
    'sb_volume_spike',
    'sb_quality_roe',
  ];
  const strategyRules = rules.filter((r) => strategyIds.includes(r.id));
  const strategyPass = strategyRules.length > 0 && strategyRules.every((r) => r.passed);

  const eventTypeSchema =
    record.eventType === 'BUYBACK'
      ? 'BUYBACK'
      : record.eventType === 'SPLIT'
        ? 'STOCK_SPLIT'
        : 'BONUS_ISSUE';

  const eventStage =
    record.eventStage ||
    (opts?.recordDateConfirmed === false ? 'BOARD_APPROVED' : 'RECORD_DATE_DECLARED');

  const bucket: EventV2DecisionJson['final_decision']['bucket'] =
    evaluated.status === 'PASS'
      ? 'WATCHLIST_BUY_READY'
      : evaluated.status === 'PRE_WATCHLIST'
        ? 'PRE_WATCHLIST'
        : evaluated.status === 'PENDING_VERIFICATION'
          ? 'PENDING_VERIFICATION'
          : 'SKIPPED_TRAP';

  const ratioOrPrice =
    record.eventType === 'BUYBACK'
      ? record.buybackPrice && record.buybackPrice > 0
        ? `₹${record.buybackPrice} Offer Price`
        : 'Offer Price TBA'
      : record.eventType === 'SPLIT'
        ? `${record.splitRatioLabel || '1:2'} Split`
        : `${record.bonusRatioLabel || '1:1'} Bonus`;

  const slGrossLoss = round2(
    Math.max(0, (record.entryPrice - evaluated.stopLossPrice) * evaluated.quantity)
  );
  const slCost = round2(evaluated.investedAmount * BROKERAGE_SLIPPAGE_RATE);
  const projectedNetLossAtSl = round2(-(slGrossLoss + slCost));

  const targetGrossProfit =
    evaluated.targetPrice > 0
      ? round2((evaluated.targetPrice - record.entryPrice) * evaluated.quantity)
      : 0;
  const targetAfterCost = round2(targetGrossProfit - slCost);
  const targetTax = targetAfterCost > 0 ? round2(targetAfterCost * STCG_TAX_RATE) : 0;
  const projectedNetProfitAtTarget =
    typeof opts?.projectedTargetNetPnl === 'number'
      ? round2(opts.projectedTargetNetPnl)
      : round2(targetAfterCost - targetTax);

  const trailingOrTender =
    record.eventType === 'BUYBACK'
      ? evaluated.buybackDualExitBadge ||
        `T-1 Dual-Exit: Hold Tender only if Rem. Premium >= ${BUYBACK_DUAL_EXIT_PREMIUM_THRESHOLD_PCT}% & Est. Acceptance >= ${BUYBACK_DUAL_EXIT_MIN_ACCEPTANCE_PCT}%; else BOOK PROFIT AT T-1 (3:15 PM IST)`
      : record.eventType === 'SPLIT'
        ? `50% book @ +12% (${formatPrice(evaluated.targetPrice)}), trail remaining 50% via 10-EMA / Prev Day Low (Cost floor) until T-1 3:15 PM IST`
        : `+14% (${formatPrice(evaluated.targetPrice)}) full exit or T-1 @ 3:15 PM IST compulsory Golden Exit`;

  const summaryHinglish =
    bucket === 'WATCHLIST_BUY_READY'
      ? `${record.symbol} ne saare FY 2026-27 safety & strategy gates pass kar liye hain (Score ${evaluated.aiConvictionScore}/100). 9:45–10:15 AM IST par VWAP ke upar ${evaluated.quantity} qty (${formatInr(evaluated.investedAmount)}) plan karein with strict ${formatPrice(evaluated.stopLossPrice)} SL.`
      : bucket === 'PRE_WATCHLIST'
        ? `${record.symbol} abhi Board Meeting Intimation stage par hai — fresh BUY locked hai. Board Outcome ke baad entry unlock hogi.`
        : bucket === 'PENDING_VERIFICATION'
          ? `${record.symbol} me verification pending hai (${evaluated.missingUnverifiedFields.join(', ')}). Confirm hone tak BUY blocked hai.`
          : `${record.symbol} safety/strategy gate se SKIP hua hai (${evaluated.rejectionTags.slice(0, 3).join(' · ') || 'Filter fail'}). Trap avoid karein.`;

  // Direct deterministic mapping (no legacy mismatched aliases)
  const circuitPass = rulePass('safety_circuit_band', true);
  const liquidityPass = rulePass('safety_liquidity', true);
  const asmGsmPass = rulePass('safety_asm_gsm_t2t', true);
  const dilutionPass = rulePass('safety_dilution', true);
  const marketCapPass = rulePass('safety_mcap', true);
  const gapUpPass = rulePass('safety_gap_up', true);
  const timingPass = opts?.timingPass ?? rulePass('timing_entry_window_closed', true);
  const preRallyAndRsiPass =
    record.eventType === 'BUYBACK'
      ? rulePass('bb_pre_rally_vol', false)
      : rulePass('sb_pre_rally', false);

  return {
    stock_info: {
      company_name: record.stockName,
      nse_symbol: record.exchange === 'NSE' ? record.symbol : null,
      bse_scrip_code: record.bseScripCode || record.symbol,
      isin: record.isin || null,
      market_cap_cr: round2(Number(record.marketCapCr ?? 0)),
      event_type: eventTypeSchema,
      event_stage: eventStage,
    },
    extracted_event_details: {
      ratio_or_offer_price: ratioOrPrice,
      buyback_route:
        record.eventType === 'BUYBACK'
          ? record.offerType === 'OPEN_MARKET'
            ? 'OPEN_MARKET'
            : record.offerType === 'TENDER'
              ? 'TENDER_OFFER'
              : 'UNKNOWN'
          : 'NA',
      promoter_participating:
        record.eventType === 'BUYBACK'
          ? record.promoterParticipating === null || record.promoterParticipating === undefined
            ? 'UNKNOWN'
            : Boolean(record.promoterParticipating)
          : 'NA',
      record_date: opts?.recordDateConfirmed === false ? 'TBA' : record.recordOrExDate || 'TBA',
      ex_date: opts?.recordDateConfirmed === false ? 'TBA' : record.recordOrExDate || 'TBA',
      t_minus_1_golden_exit_date:
        opts?.recordDateConfirmed === false ? 'TBA' : record.tMinus1ExitDate || 'TBA',
      combined_dilution_red_flag: Boolean(record.combinedDilutionRedFlag),
    },
    safety_gate_audit: {
      circuit_pass: circuitPass,
      liquidity_pass: liquidityPass,
      asm_gsm_pass: asmGsmPass,
      dilution_pass: dilutionPass,
      market_cap_pass: marketCapPass,
      gap_up_pass: gapUpPass,
      timing_t_minus_2_pass: timingPass,
      pre_rally_and_rsi_pass: preRallyAndRsiPass,
      missing_unverified_fields: evaluated.missingUnverifiedFields,
    },
    universal_7_filters_audit: {
      f1_circuit_and_gap_pass: circuitPass && gapUpPass,
      f2_liquidity_5cr_pass: liquidityPass,
      f3_ema_and_rsi_55_78_pass: preRallyAndRsiPass,
      f4_pledge_profit_asm_pass: asmGsmPass && dilutionPass,
      f5_timing_t_minus_2_pass: timingPass,
      f6_mcap_500cr_and_delivery_40pct_pass: marketCapPass,
      f7_pre_15d_runup_under_25pct_pass: preRallyAndRsiPass,
      missing_unverified_fields: evaluated.missingUnverifiedFields,
    },
    strategy_specific_filters_pass: strategyPass,
    final_decision: {
      bucket,
      ai_conviction_score: evaluated.aiConvictionScore,
      skip_or_warning_reasons: evaluated.rejectionTags,
      summary_hinglish: summaryHinglish,
    },
    trade_plan: {
      recommended_capital_inr: evaluated.allocatedCapitalCap,
      quantity: evaluated.quantity,
      entry_window_ist:
        record.eventType === 'SPLIT'
          ? '9:45 AM - 10:15 AM (Above Intraday VWAP & First 15-Min High)'
          : '9:45 AM - 10:15 AM (Above Intraday VWAP)',
      ideal_entry_price_range: evaluated.entryPriceZoneLabel,
      hard_stop_loss_price: evaluated.stopLossPrice,
      target_1_price: evaluated.targetPrice,
      trailing_or_tender_rule: trailingOrTender,
      compulsory_exit_deadline: 'T-1 @ 3:15 PM IST',
      projected_net_profit_at_target_inr: projectedNetProfitAtTarget,
      projected_net_loss_at_sl_inr: projectedNetLossAtSl,
    },
  };
}

export function buildEquityCurve(
  trades: EvaluatedEventTrade[],
  startingCapital: number
): { points: EquityCurvePoint[]; maxDrawdownPct: number } {
  const passed = trades
    .filter((t) => t.status === 'PASS')
    .slice()
    .sort((a, b) => a.record.tMinus1ExitDate.localeCompare(b.record.tMinus1ExitDate));

  let cumulativeNetPnl = 0;
  let peakEquity = startingCapital;
  let maxDrawdownPct = 0;
  const points: EquityCurvePoint[] = [];

  passed.forEach((trade, idx) => {
    cumulativeNetPnl = round2(cumulativeNetPnl + trade.netPnl);
    const equity = round2(startingCapital + cumulativeNetPnl);
    if (equity > peakEquity) peakEquity = equity;
    const ddPct = peakEquity > 0 ? round2(((peakEquity - equity) / peakEquity) * 100) : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    points.push({
      index: idx + 1,
      tradeId: trade.record.id,
      date: trade.record.tMinus1ExitDate,
      symbol: trade.record.symbol,
      stockName: trade.record.stockName,
      eventType: trade.record.eventType,
      tradeNetPnl: trade.netPnl,
      cumulativeNetPnl,
      equity,
      drawdownPct: ddPct,
    });
  });

  return { points, maxDrawdownPct: round2(maxDrawdownPct) };
}

export function summarizeStrategyMetrics(
  trades: EvaluatedEventTrade[],
  eventType: CorporateEventType | 'ALL',
  startingCapital: number
): StrategySummaryMetrics {
  const scoped = eventType === 'ALL' ? trades : trades.filter((t) => t.record.eventType === eventType);
  const passed = scoped.filter((t) => t.status === 'PASS');
  const skipped = scoped.filter((t) => t.status !== 'PASS');

  const wins = passed.filter((t) => t.netPnl > 0).length;
  const losses = passed.filter((t) => t.netPnl <= 0).length;
  const winRatePct = passed.length > 0 ? round2((wins / passed.length) * 100) : 0;
  const avgNetRoiPct =
    passed.length > 0
      ? round2(passed.reduce((sum, t) => sum + t.netRoiPct, 0) / passed.length)
      : 0;
  const avgHoldingDays =
    passed.length > 0
      ? round2(passed.reduce((sum, t) => sum + t.holdingCalendarDays, 0) / passed.length)
      : 0;

  const grossProfit = round2(passed.filter((t) => t.grossPnl > 0).reduce((s, t) => s + t.grossPnl, 0));
  const grossLoss = round2(passed.filter((t) => t.grossPnl < 0).reduce((s, t) => s + t.grossPnl, 0));
  const grossPnl = round2(grossProfit + grossLoss);
  const totalBrokerageSlippage = round2(passed.reduce((s, t) => s + t.brokerageAndSlippage, 0));
  const totalStcgTax = round2(passed.reduce((s, t) => s + t.stcgTax, 0));
  const cumulativeNetPnl = round2(passed.reduce((s, t) => s + t.netPnl, 0));
  const { maxDrawdownPct } = buildEquityCurve(passed, startingCapital);

  const label =
    eventType === 'ALL'
      ? 'All 3 Strategies'
      : eventType === 'BUYBACK'
        ? 'Buyback (Retail Arbitrage)'
        : eventType === 'SPLIT'
          ? 'Stock Split (Momentum)'
          : 'Bonus Issue (Quality Swing)';

  return {
    eventType,
    label,
    totalScanned: scoped.length,
    passedCount: passed.length,
    skippedCount: skipped.length,
    wins,
    losses,
    winRatePct,
    avgNetRoiPct,
    avgHoldingDays,
    grossProfit,
    grossLoss,
    grossPnl,
    totalBrokerageSlippage,
    totalStcgTax,
    cumulativeNetPnl,
    maxDrawdownPct,
    benchmarkPassed:
      passed.length > 0 && winRatePct >= BENCHMARK_MIN_WIN_RATE_PCT && avgNetRoiPct > 0 && cumulativeNetPnl > 0,
  };
}

export function buildCalendarYearReport(trades: EvaluatedEventTrade[]): YearPerformanceRow[] {
  const baseYears = [2021, 2022, 2023, 2024, 2025];
  const extraYears = Array.from(
    new Set(trades.map((t) => t.year).filter((y) => Number.isFinite(y) && y > 2025))
  ).sort((a, b) => a - b);
  const years = [...baseYears, ...extraYears];
  return years.map((yr) => {
    const bucket = trades.filter((t) => t.year === yr);
    const passed = bucket.filter((t) => t.status === 'PASS');
    const skipped = bucket.filter((t) => t.status !== 'PASS');
    const wins = passed.filter((t) => t.netPnl > 0).length;
    const losses = passed.filter((t) => t.netPnl <= 0).length;
    const winRatePct = passed.length > 0 ? round2((wins / passed.length) * 100) : 0;
    const avgNetRoiPct =
      passed.length > 0 ? round2(passed.reduce((s, t) => s + t.netRoiPct, 0) / passed.length) : 0;
    const avgHoldingDays =
      passed.length > 0
        ? round2(passed.reduce((s, t) => s + t.holdingCalendarDays, 0) / passed.length)
        : 0;
    const brokerageAndSlippage = round2(passed.reduce((s, t) => s + t.brokerageAndSlippage, 0));
    const stcgTax = round2(passed.reduce((s, t) => s + t.stcgTax, 0));
    const netPnl = round2(passed.reduce((s, t) => s + t.netPnl, 0));

    return {
      year: yr,
      totalScanned: bucket.length,
      passedCount: passed.length,
      skippedCount: skipped.length,
      wins,
      losses,
      winRatePct,
      avgNetRoiPct,
      avgHoldingDays,
      brokerageAndSlippage,
      stcgTax,
      netPnl,
    };
  });
}

export function buildRejectionAttribution(trades: EvaluatedEventTrade[]): RejectionAttributionRow[] {
  const counts = new Map<string, { factor: RuleFactorGroup; count: number }>();
  let totalFlags = 0;

  for (const trade of trades) {
    if (trade.status === 'PASS') continue;
    for (const r of trade.rules) {
      if (r.passed || !r.rejectionTag) continue;
      const existing = counts.get(r.rejectionTag);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(r.rejectionTag, { factor: r.factor, count: 1 });
      }
      totalFlags += 1;
    }
  }

  return Array.from(counts.entries())
    .map(([tag, info]) => ({
      tag,
      factor: info.factor,
      count: info.count,
      sharePct: totalFlags > 0 ? round2((info.count / totalFlags) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count);
}

export function exportLedgerToCsv(trades: EvaluatedEventTrade[]): string {
  const headers = [
    'Stock Name',
    'Symbol',
    'Event Type',
    'Announce Date',
    'Buy Date',
    'Sell Date (T-1)',
    'Hold Days',
    'Entry Price (INR)',
    'Stop Loss (INR)',
    'Target Price (INR)',
    'Filter Status (PASS/SKIP/PENDING/PRE_WATCHLIST)',
    'Exit Trigger',
    'Quantity',
    'Capital Deployed (INR)',
    'Gross P&L (INR)',
    'Statutory Cost, STT & Slippage 0.45% (INR)',
    'STCG Tax 20.8% (INR)',
    'Net ROI % (After Tax & Slippage)',
    'Net P&L (INR)',
    'Failed Rules',
  ];

  const escapeCell = (v: string | number) => {
    const s = String(v ?? '');
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };

  const rows = trades.map((t) =>
    [
      t.record.stockName,
      t.record.symbol,
      eventTypeLabel(t.record.eventType),
      t.record.announceDate || 'N/A',
      t.record.buyDate,
      t.record.tMinus1ExitDate,
      t.holdingCalendarDays,
      t.record.entryPrice.toFixed(2),
      t.stopLossPrice.toFixed(2),
      t.targetPrice.toFixed(2),
      t.status,
      t.exitLabel,
      t.quantity,
      t.investedAmount.toFixed(2),
      t.grossPnl.toFixed(2),
      t.brokerageAndSlippage.toFixed(2),
      t.stcgTax.toFixed(2),
      t.netRoiPct.toFixed(2),
      t.netPnl.toFixed(2),
      t.failedReasons.join(' | '),
    ]
      .map(escapeCell)
      .join(',')
  );

  return [headers.map(escapeCell).join(','), ...rows].join('\n');
}
