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

// === Short-Term (5–15 Day) All-India Corporate Events Constants (V2.1) ===
export const UNIVERSAL_MAX_GAP_UP_PCT = 8;
export const UNIVERSAL_MIN_DAILY_VALUE_CR = 2;
export const UNIVERSAL_RSI_MIN = 45;
export const UNIVERSAL_RSI_MAX = 85;
export const UNIVERSAL_MAX_PROMOTER_PLEDGE_PCT = 10;
export const UNIVERSAL_MIN_MARKET_CAP_CR = 250;
export const UNIVERSAL_MIN_DELIVERY_5D_PCT = 40; // Informational / conviction boost (non-blocking for short-term swings)
export const UNIVERSAL_MAX_PRE_ANNOUNCE_15D_RETURN_PCT = 30;

export const DEFAULT_MAX_INVEST_PER_TRADE = 50_000;
export const BUYBACK_MAX_INVESTMENT_CAP = 185_000;
export const SEBI_RETAIL_BUYBACK_LIMIT = 200_000;
export const BUYBACK_MIN_PREMIUM_PCT = 20;
export const BUYBACK_MAX_TICKET_PRICE = 1500;
export const BUYBACK_MAX_PRE_15D_GAIN_PCT = 15;
export const BUYBACK_MAX_RSI_14 = 70;
export const BUYBACK_MIN_VOLUME_MULT = 1.3;
export const BUYBACK_DUAL_EXIT_PREMIUM_THRESHOLD_PCT = 18;
export const BUYBACK_TARGET_PCT_OF_OFFER = 0.95;
export const BUYBACK_STOP_LOSS_PCT = 7;

export const SPLIT_MIN_CMP = 50;
export const SPLIT_MAX_ANNOUNCEMENT_PRICE = 300;
export const SPLIT_MIN_FACTOR = 5;
export const SPLIT_MIN_VOLUME_MULT = 1.5;
export const SPLIT_MAX_ENTRY_GAP_UP_PCT = 8;
export const SPLIT_STOP_LOSS_PCT = 5;
export const SPLIT_TRAILING_TARGET_PCT = 12;

export const BONUS_MIN_RATIO_VALUE = 5;
export const BONUS_MAX_ANNOUNCEMENT_PRICE = 300;
export const BONUS_MIN_ROE_PCT = 0;
export const BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT = 15;
export const BONUS_SPLIT_MAX_RSI_14 = 70;
export const BONUS_SPLIT_MIN_VOLUME_MULT = 1.5;
export const BONUS_MAX_DISTANCE_52W_HIGH_PCT = 20;
export const BONUS_STOP_LOSS_PCT = 6;
export const BONUS_TARGET_PCT = 14;

// FY 2026-27 Realistic Indian Statutory Costs & Tax
export const BROKERAGE_SLIPPAGE_RATE = 0.0035; // 0.35% (0.20% delivery STT + stamp duty + exchange + DP + slippage)
export const STCG_TAX_RATE = 0.2; // 20% flat STCG on positive profit after cost
export const BENCHMARK_MIN_WIN_RATE_PCT = 60;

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

/**
 * Dual-Action Strategy Verdict Logic for Passed Buyback Stocks (evaluated up to T-1):
 * - Mode 1 ("BOOK PROFIT AT T-1"): Remaining Buyback Premium < 18% -> exit 100% open market at T-1.
 * - Mode 2 ("HOLD FOR FULL TENDER BUYBACK"): Remaining Buyback Premium >= 18% & Retail Quota <= ₹2L -> hold through Record Date & tender.
 */
export function computeBuybackDualExitVerdict(params: {
  buybackPrice: number;
  currentPrice: number;
  sebiRetailQuotaApplicable?: boolean;
  sebiBuybackValueAtOfferPrice?: number;
}): {
  mode: BuybackDualExitMode;
  badge: string;
  remainingPremiumPct: number;
  advice: string;
} {
  const offer = Math.max(0, Number(params.buybackPrice) || 0);
  const cmp = Math.max(0, Number(params.currentPrice) || 0);
  const remainingPremiumPct = offer > 0 && cmp > 0 ? round2(((offer - cmp) / cmp) * 100) : 0;
  const quotaApplicable = params.sebiRetailQuotaApplicable !== false;
  const valueAtOffer = Number(params.sebiBuybackValueAtOfferPrice ?? 0);
  const withinRetailCap = valueAtOffer <= 0 || valueAtOffer <= SEBI_RETAIL_BUYBACK_LIMIT;

  if (
    remainingPremiumPct >= BUYBACK_DUAL_EXIT_PREMIUM_THRESHOLD_PCT &&
    quotaApplicable &&
    withinRetailCap
  ) {
    return {
      mode: 'HOLD_FOR_FULL_TENDER',
      badge: 'HOLD FOR FULL TENDER BUYBACK',
      remainingPremiumPct,
      advice: `Remaining Buyback Premium is ${remainingPremiumPct.toFixed(1)}% (>= ${BUYBACK_DUAL_EXIT_PREMIUM_THRESHOLD_PCT}%) with Small Shareholder Retail Quota (<= ₹2L) — hold through Record Date to tender shares in the Buyback.`,
    };
  }

  return {
    mode: 'BOOK_PROFIT_T_MINUS_1',
    badge: 'BOOK PROFIT AT T-1',
    remainingPremiumPct,
    advice:
      remainingPremiumPct < BUYBACK_DUAL_EXIT_PREMIUM_THRESHOLD_PCT
        ? `Remaining Buyback Premium dropped to ${remainingPremiumPct.toFixed(1)}% (< ${BUYBACK_DUAL_EXIT_PREMIUM_THRESHOLD_PCT}%) — exit 100% in open market 1 trading day before Record/Ex-Date (T-1).`
        : 'Small Shareholder Retail Quota (<= ₹2L) not met — exit 100% in open market 1 trading day before Record/Ex-Date (T-1).',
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
  const year = Number(record.announceDate.slice(0, 4)) || 2026;
  const entryPrice = Math.max(0.05, Number(record.entryPrice) || 0);
  const buyDate = record.buyDate || addBusinessDaysIso(record.announceDate, 1);
  const sellDate = record.tMinus1ExitDate || addBusinessDaysIso(record.recordOrExDate, -1);
  const holdingCalendarDays = diffCalendarDays(buyDate, sellDate);

  const rules: RuleCheckItem[] = [];
  const missingUnverifiedFields: string[] = [];

  const isIntimationStage = record.eventStage === 'INTIMATION_ONLY';

  // =========================================================================
  // B. STRATEGY 1: BUYBACK (Exact 4 Backtested Rules + Dual-Action T-1 Verdict)
  // =========================================================================
  if (record.eventType === 'BUYBACK') {
    const offerType = record.offerType ?? 'TENDER';
    const buybackPrice = Math.max(0, Number(record.buybackPrice) || 0);
    const premiumPct = entryPrice > 0 ? round2(((buybackPrice - entryPrice) / entryPrice) * 100) : 0;
    const retailQuotaOk = record.sebiRetailQuotaApplicable !== false;

    const hasRunup =
      typeof record.preAnnounce15dReturnPct === 'number' &&
      Number.isFinite(record.preAnnounce15dReturnPct);
    const ret15 = hasRunup ? Number(record.preAnnounce15dReturnPct) : null;
    const hasRsi = typeof record.rsi14 === 'number' && Number.isFinite(record.rsi14) && record.rsi14 > 0;
    const rsiVal = hasRsi ? Number(record.rsi14) : null;
    const volMult = Number(record.announcementVolumeMultiple ?? 0);
    const hasVol = Number.isFinite(volMult) && volMult > 0;

    // 1. Buyback Route Filter: Route MUST be Tender Offer (reject Open Market)
    rules.push({
      id: 'bb_route',
      factor: 'Event',
      label: '1 · Buyback Route Filter (Tender Offer Only)',
      required: 'Tender Offer (Reject Open Market)',
      actual:
        isIntimationStage && offerType !== 'OPEN_MARKET'
          ? 'Meeting Pending (Trigger: Tender Offer)'
          : offerType === 'TENDER'
            ? 'Tender Offer'
            : 'Open Market',
      passed: offerType === 'TENDER',
      rejectionTag: 'Open Market Buyback',
    });

    // 2. Offer Premium Filter: Buyback Offer Price MUST be >= 20% higher than CMP
    //    (Held until Board Meeting Outcome during INTIMATION_ONLY stage)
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
        ? `Offer Premium < ${BUYBACK_MIN_PREMIUM_PCT}%`
        : 'Buyback Offer Price Missing',
    });

    // 3. Ticket Price Filter: Current stock price MUST be <= ₹1,500
    rules.push({
      id: 'bb_ticket_price',
      factor: 'Price Action',
      label: '3 · Ticket Price Filter (<= ₹1,500)',
      required: `CMP <= ₹${BUYBACK_MAX_TICKET_PRICE.toLocaleString('en-IN')}`,
      actual: formatPrice(entryPrice),
      passed: entryPrice > 0 && entryPrice <= BUYBACK_MAX_TICKET_PRICE,
      rejectionTag: `Price > ₹${BUYBACK_MAX_TICKET_PRICE.toLocaleString('en-IN')}`,
    });

    // 4. Pre-Rally & Volume Filter: 15D Gain <= +15%, RSI(14) <= 70, Post-Notice Vol >= 1.3x 20D Avg
    //    During INTIMATION_ONLY: enforce 15D Gain <= +15% & RSI <= 70 now (reject already pumped stocks!),
    //    and hold Post-Notice Vol >= 1.3x until after Board Outcome.
    const pre15Ok = ret15 !== null && ret15 <= BUYBACK_MAX_PRE_15D_GAIN_PCT;
    const rsiOk = rsiVal !== null && rsiVal <= BUYBACK_MAX_RSI_14;
    const volOk = hasVol && volMult >= BUYBACK_MIN_VOLUME_MULT;
    const preRallyVolPassed = isIntimationStage ? pre15Ok && rsiOk : pre15Ok && rsiOk && volOk;
    const preRallyVolReasons: string[] = [];
    if (ret15 === null) preRallyVolReasons.push('15D Pre-Gain N/A');
    else if (!pre15Ok) preRallyVolReasons.push(`15D Pre-Gain > +${BUYBACK_MAX_PRE_15D_GAIN_PCT}%`);
    if (rsiVal === null) preRallyVolReasons.push('RSI(14) N/A');
    else if (!rsiOk) preRallyVolReasons.push(`RSI(14) > ${BUYBACK_MAX_RSI_14}`);
    if (!isIntimationStage) {
      if (!hasVol) preRallyVolReasons.push('Post-Notice Vol N/A');
      else if (!volOk) preRallyVolReasons.push(`Volume < ${BUYBACK_MIN_VOLUME_MULT}x 20D Avg`);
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
      rejectionTag: preRallyVolReasons.join(' · ') || 'Pre-Rally / Volume Filter Failed',
    });

    if (isIntimationStage && record.asmGsmFlag === true) {
      rules.push({
        id: 'pre_asm_gsm',
        factor: 'Fundamental',
        label: 'Pre-Check · ASM / GSM Clean',
        required: 'No SEBI ASM Stage 2–4 / GSM surveillance',
        actual: 'ASM / GSM Flagged',
        passed: false,
        rejectionTag: 'ASM / GSM Surveillance Trap',
      });
    }

    const allocatedCapitalCap = Math.min(capital, BUYBACK_MAX_INVESTMENT_CAP, maxInvestCap);
    const rawQuantityBeforeTrim = Math.floor(allocatedCapitalCap / entryPrice);
    const rawValueAtOffer = round2(rawQuantityBeforeTrim * buybackPrice);
    const needsSebiTrim = buybackPrice > 0 && rawValueAtOffer > SEBI_RETAIL_BUYBACK_LIMIT;
    const quantity = needsSebiTrim
      ? Math.max(0, Math.floor(SEBI_RETAIL_BUYBACK_LIMIT / buybackPrice))
      : rawQuantityBeforeTrim;
    const investedAmount = round2(quantity * entryPrice);
    const sebiBuybackValueAtOfferPrice = round2(quantity * buybackPrice);

    const sebiLimitWarning = needsSebiTrim
      ? `SEBI ₹2,00,000 Retail Cap Guard: ${rawQuantityBeforeTrim} qty × ${formatPrice(buybackPrice)} = ${formatInr(rawValueAtOffer)} (> ₹2L). Quantity auto-trimmed to ${quantity} shares (${formatInr(sebiBuybackValueAtOfferPrice)} at Buyback Price) taaki aap 15% Retail Category me safe rahein.`
      : undefined;

    const target95Price = round2(buybackPrice * BUYBACK_TARGET_PCT_OF_OFFER);
    const targetPct = entryPrice > 0 ? round2(((target95Price - entryPrice) / entryPrice) * 100) : 0;
    const stopLossPrice = round2(entryPrice * (1 - BUYBACK_STOP_LOSS_PCT / 100));
    const maxRiskInr = round2(Math.max(0, (entryPrice - stopLossPrice) * quantity));

    const acceptancePct = Math.max(0, Math.min(100, Number(record.acceptanceRatioPct ?? 50)));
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
  // C. STRATEGY 2: STOCK SPLIT (Exact 5-Rule Selection Filter)
  // =========================================================================
  if (record.eventType === 'SPLIT') {
    const splitFactor =
      typeof record.splitFactor === 'number' && record.splitFactor > 0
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
      typeof record.preAnnounce15dReturnPct === 'number' &&
      Number.isFinite(record.preAnnounce15dReturnPct);
    const ret15 = hasRunup ? Number(record.preAnnounce15dReturnPct) : null;
    const hasRsi = typeof record.rsi14 === 'number' && Number.isFinite(record.rsi14) && record.rsi14 > 0;
    const rsiVal = hasRsi ? Number(record.rsi14) : null;
    const volMult = Number(record.announcementVolumeMultiple ?? 0);
    const hasVol = Number.isFinite(volMult) && volMult > 0;
    const hasRoe = typeof record.roePct === 'number' && Number.isFinite(record.roePct);
    const roeVal = hasRoe ? Number(record.roePct) : null;

    // 1. Ratio Filter: Split ratio MUST be >= 5:1 (held until Board Outcome during INTIMATION_ONLY if ratio TBA)
    const hasExplicitSplitRatio = Boolean(record.splitRatioLabel && record.splitRatioLabel.trim()) || (typeof record.splitFactor === 'number' && record.splitFactor > 0);
    const holdSplitRatioForMeeting = isIntimationStage && !hasExplicitSplitRatio;
    rules.push({
      id: 'sp_ratio',
      factor: 'Event',
      label: '1 · Ratio Filter (>= 5:1)',
      required: '>= 5:1 (e.g., 5:1, 10:1)',
      actual: holdSplitRatioForMeeting
        ? 'Board Meeting Pending — Trigger: Split >= 5:1'
        : record.splitRatioLabel || `${splitFactor}:1`,
      passed: !holdSplitRatioForMeeting && splitFactor >= SPLIT_MIN_FACTOR,
      unverified: holdSplitRatioForMeeting,
      rejectionTag: 'Split Ratio < 5:1',
    });

    // 2. Price Filter: Stock price at announcement MUST be <= ₹300
    rules.push({
      id: 'sb_price_max_300',
      factor: 'Price Action',
      label: '2 · Announcement Price Filter',
      required: `<= ₹${SPLIT_MAX_ANNOUNCEMENT_PRICE} at announcement`,
      actual: formatPrice(announcementPrice),
      passed: announcementPrice > 0 && announcementPrice <= SPLIT_MAX_ANNOUNCEMENT_PRICE,
      rejectionTag: `Price > ₹${SPLIT_MAX_ANNOUNCEMENT_PRICE} at Announcement`,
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
          ? `15D Gain > +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}% & RSI > ${BONUS_SPLIT_MAX_RSI_14}`
          : ret15 > BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT
            ? `15D Pre-Gain > +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}%`
            : rsiVal === null
              ? 'RSI(14) Data N/A'
              : `RSI(14) > ${BONUS_SPLIT_MAX_RSI_14}`;
    rules.push({
      id: 'sb_pre_rally',
      factor: 'Technical',
      label: '3 · Pre-Rally Filter (15D Gain & RSI)',
      required: `15D Pre-Gain <= +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}% & RSI(14) <= ${BONUS_SPLIT_MAX_RSI_14}`,
      actual: `${ret15 !== null ? `15D ${ret15 >= 0 ? '+' : ''}${ret15.toFixed(1)}%` : '15D N/A'} · ${rsiVal !== null ? `RSI ${rsiVal.toFixed(1)}` : 'RSI N/A'}`,
      passed: preRallyPassed,
      rejectionTag: preRallyRejection,
    });

    // 4. Volume Confirmation Filter: Post-announcement volume spike >= 1.5x vs 20D avg (held until Board Outcome during INTIMATION_ONLY)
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
      unverified: isIntimationStage,
      rejectionTag: hasVol
        ? `Volume Spike < ${BONUS_SPLIT_MIN_VOLUME_MULT}x 20D Avg`
        : 'Volume Data N/A',
    });

    // 5. Quality Filter: Return on Equity (ROE) MUST be > 0%
    rules.push({
      id: 'sb_quality_roe',
      factor: 'Fundamental',
      label: '5 · Quality Filter (ROE > 0%)',
      required: 'ROE > 0%',
      actual: roeVal !== null ? `ROE ${roeVal.toFixed(1)}%` : 'ROE N/A',
      passed: roeVal !== null && roeVal > BONUS_MIN_ROE_PCT,
      unverified: isIntimationStage && roeVal === null,
      rejectionTag: roeVal !== null ? 'ROE <= 0%' : 'ROE Data N/A',
    });

    if (isIntimationStage && record.asmGsmFlag === true) {
      rules.push({
        id: 'pre_asm_gsm',
        factor: 'Fundamental',
        label: 'Pre-Check · ASM / GSM Clean',
        required: 'No SEBI ASM Stage 2–4 / GSM surveillance',
        actual: 'ASM / GSM Flagged',
        passed: false,
        rejectionTag: 'ASM / GSM Surveillance Trap',
      });
    }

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
  // D. STRATEGY 3: BONUS ISSUE (Exact 5-Rule Selection Filter)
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
    typeof record.preAnnounce15dReturnPct === 'number' &&
    Number.isFinite(record.preAnnounce15dReturnPct);
  const ret15 = hasRunup ? Number(record.preAnnounce15dReturnPct) : null;
  const hasRsi = typeof record.rsi14 === 'number' && Number.isFinite(record.rsi14) && record.rsi14 > 0;
  const rsiVal = hasRsi ? Number(record.rsi14) : null;
  const volMult = Number(record.announcementVolumeMultiple ?? 0);
  const hasVol = Number.isFinite(volMult) && volMult > 0;
  const hasRoe = typeof record.roePct === 'number' && Number.isFinite(record.roePct);
  const roeVal = hasRoe ? Number(record.roePct) : null;

  // 1. Ratio Filter: Bonus ratio MUST be >= 5:1 (held until Board Outcome during INTIMATION_ONLY if ratio TBA)
  const hasExplicitBonusRatio = Boolean(record.bonusRatioLabel && record.bonusRatioLabel.trim()) || (typeof record.bonusRatioValue === 'number' && record.bonusRatioValue > 0);
  const holdBonusRatioForMeeting = isIntimationStage && !hasExplicitBonusRatio;
  rules.push({
    id: 'bn_ratio',
    factor: 'Event',
    label: '1 · Ratio Filter (>= 5:1)',
    required: '>= 5:1 (e.g., 5:1, 10:1)',
    actual: holdBonusRatioForMeeting
      ? 'Board Meeting Pending — Trigger: Bonus >= 5:1'
      : record.bonusRatioLabel || `${bonusVal}:1`,
    passed: !holdBonusRatioForMeeting && bonusVal >= BONUS_MIN_RATIO_VALUE,
    unverified: holdBonusRatioForMeeting,
    rejectionTag: 'Bonus Ratio < 5:1',
  });

  // 2. Price Filter: Stock price at announcement MUST be <= ₹300
  rules.push({
    id: 'sb_price_max_300',
    factor: 'Price Action',
    label: '2 · Announcement Price Filter',
    required: `<= ₹${BONUS_MAX_ANNOUNCEMENT_PRICE} at announcement`,
    actual: formatPrice(announcementPrice),
    passed: announcementPrice > 0 && announcementPrice <= BONUS_MAX_ANNOUNCEMENT_PRICE,
    rejectionTag: `Price > ₹${BONUS_MAX_ANNOUNCEMENT_PRICE} at Announcement`,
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
        ? `15D Gain > +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}% & RSI > ${BONUS_SPLIT_MAX_RSI_14}`
        : ret15 > BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT
          ? `15D Pre-Gain > +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}%`
          : rsiVal === null
            ? 'RSI(14) Data N/A'
            : `RSI(14) > ${BONUS_SPLIT_MAX_RSI_14}`;
  rules.push({
    id: 'sb_pre_rally',
    factor: 'Technical',
    label: '3 · Pre-Rally Filter (15D Gain & RSI)',
    required: `15D Pre-Gain <= +${BONUS_SPLIT_MAX_PRE_15D_GAIN_PCT}% & RSI(14) <= ${BONUS_SPLIT_MAX_RSI_14}`,
    actual: `${ret15 !== null ? `15D ${ret15 >= 0 ? '+' : ''}${ret15.toFixed(1)}%` : '15D N/A'} · ${rsiVal !== null ? `RSI ${rsiVal.toFixed(1)}` : 'RSI N/A'}`,
    passed: preRallyPassed,
    rejectionTag: preRallyRejection,
  });

  // 4. Volume Confirmation Filter: Post-announcement volume spike >= 1.5x vs 20D avg (held until Board Outcome during INTIMATION_ONLY)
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
    unverified: isIntimationStage,
    rejectionTag: hasVol
      ? `Volume Spike < ${BONUS_SPLIT_MIN_VOLUME_MULT}x 20D Avg`
      : 'Volume Data N/A',
  });

  // 5. Quality Filter: Return on Equity (ROE) MUST be > 0%
  rules.push({
    id: 'sb_quality_roe',
    factor: 'Fundamental',
    label: '5 · Quality Filter (ROE > 0%)',
    required: 'ROE > 0%',
    actual: roeVal !== null ? `ROE ${roeVal.toFixed(1)}%` : 'ROE N/A',
    passed: roeVal !== null && roeVal > BONUS_MIN_ROE_PCT,
    unverified: isIntimationStage && roeVal === null,
    rejectionTag: roeVal !== null ? 'ROE <= 0%' : 'ROE Data N/A',
  });

  if (isIntimationStage && record.asmGsmFlag === true) {
    rules.push({
      id: 'pre_asm_gsm',
      factor: 'Fundamental',
      label: 'Pre-Check · ASM / GSM Clean',
      required: 'No SEBI ASM Stage 2–4 / GSM surveillance',
      actual: 'ASM / GSM Flagged',
      passed: false,
      rejectionTag: 'ASM / GSM Surveillance Trap',
    });
  }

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
    'sb_price_max_300',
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
      ? `95% Open-Market Target (${formatPrice(evaluated.targetPrice)}) ya Record Date par 100% Tender (SEBI ₹2L limit guard)`
      : record.eventType === 'SPLIT'
        ? `50% book @ +10%–12% (${formatPrice(evaluated.targetPrice)}), baki 50% ko 10-EMA / Prev Day Low (Cost floor) par T-1 3:15 PM tak trail karein`
        : `+14% (${formatPrice(evaluated.targetPrice)}) full exit ya T-1 @ 3:15 PM IST compulsory Golden Exit`;

  const summaryHinglish =
    bucket === 'WATCHLIST_BUY_READY'
      ? `${record.symbol} ne saare V2 All-India filters pass kar liye hain (Score ${evaluated.aiConvictionScore}/100). 9:45–10:15 AM IST par VWAP ke upar ${evaluated.quantity} qty (${formatInr(evaluated.investedAmount)}) plan karein with strict ${formatPrice(evaluated.stopLossPrice)} SL.`
      : bucket === 'PRE_WATCHLIST'
        ? `${record.symbol} abhi sirf Board Meeting Intimation stage par hai — abhi fresh BUY block hai. Board Approval aane ke baad hi entry trigger hogi.`
        : bucket === 'PENDING_VERIFICATION'
          ? `${record.symbol} me kuch All-India metrics unverified hain (${evaluated.missingUnverifiedFields.join(', ')}). Bina verify kiye BUY block hai — AI Audit ya Edit se confirm karein.`
          : `${record.symbol} V2 risk gate se SKIP hua hai (${evaluated.rejectionTags.slice(0, 3).join(', ') || 'Filter fail'}). Capital bachayein aur trap avoid karein.`;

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
            : 'TENDER_OFFER'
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
    universal_7_filters_audit: {
      f1_circuit_and_gap_pass:
        record.eventType === 'BUYBACK'
          ? rulePass('bb_ticket_price', false)
          : rulePass('sb_price_max_300', false),
      f2_liquidity_5cr_pass:
        record.eventType === 'BUYBACK'
          ? rulePass('bb_pre_rally_vol', false)
          : rulePass('sb_volume_spike', false),
      f3_ema_and_rsi_55_78_pass:
        record.eventType === 'BUYBACK'
          ? rulePass('bb_pre_rally_vol', false)
          : rulePass('sb_pre_rally', false),
      f4_pledge_profit_asm_pass:
        record.eventType === 'BUYBACK'
          ? rulePass('bb_route', false)
          : rulePass('sb_quality_roe', false),
      f5_timing_t_minus_2_pass: opts?.timingPass ?? rulePass('timing_entry_window_closed', true),
      f6_mcap_500cr_and_delivery_40pct_pass:
        record.eventType === 'BUYBACK'
          ? rulePass('bb_spread', false)
          : record.eventType === 'SPLIT'
            ? rulePass('sp_ratio', false)
            : rulePass('bn_ratio', false),
      f7_pre_15d_runup_under_25pct_pass:
        record.eventType === 'BUYBACK'
          ? rulePass('bb_pre_rally_vol', false)
          : rulePass('sb_pre_rally', false),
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
    'Statutory Cost, STT & Slippage 0.35% (INR)',
    'STCG Tax 20% (INR)',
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
      t.record.announceDate,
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
