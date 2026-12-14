export type CorporateEventType = 'BUYBACK' | 'SPLIT' | 'BONUS';

export type FilterVerdict = 'PASS' | 'SKIP' | 'PENDING_VERIFICATION' | 'PRE_WATCHLIST';

export type CorporateEventStage = 'INTIMATION_ONLY' | 'BOARD_APPROVED' | 'RECORD_DATE_DECLARED';

export type BuybackOfferType = 'TENDER' | 'OPEN_MARKET' | 'UNKNOWN';

export type BuybackDualExitMode = 'BOOK_PROFIT_T_MINUS_1' | 'HOLD_FOR_FULL_TENDER';

export type RuleFactorGroup = 'Fundamental' | 'Technical' | 'Price Action' | 'Event';

export type ExitTriggerType =
  | 'TARGET_95_OPEN_MARKET'
  | 'RECORD_DATE_TENDER'
  | 'PARTIAL_TARGET_AND_T_MINUS_1'
  | 'TARGET_14_HIT'
  | 'GOLDEN_EXIT_T_MINUS_1'
  | 'STOP_LOSS_HIT'
  | 'SKIPPED';

export interface RuleCheckItem {
  id: string;
  factor: RuleFactorGroup;
  label: string;
  required: string;
  actual: string;
  passed: boolean;
  /** True when live data for this All-India metric is missing/unverified (triggers PENDING_VERIFICATION) */
  unverified?: boolean;
  rejectionTag?: string;
}

export interface CorporateEventRecord {
  id: string;
  stockName: string;
  symbol: string;
  bseScripCode?: string;
  isin?: string;
  exchange: 'NSE' | 'BSE';
  eventType: CorporateEventType;
  eventStage?: CorporateEventStage;
  /** True when Split/Bonus is announced alongside QIP, Rights Issue, or Preferential Warrants within ±60 days */
  combinedDilutionRedFlag?: boolean;
  combinedDilutionDetail?: string | null;
  /** True for All-India live/V2 records where missing fundamentals must never be guessed as true */
  strictAllIndiaV2?: boolean;
  sourceFilingUrl?: string;
  announceDate: string | null; // YYYY-MM-DD (null when historical notice date is unresolved — never faked to today)
  /** Board Meeting / First Announcement Date (Intimation Date, YYYY-MM-DD) */
  boardMeetingDate?: string | null;
  /** Final Board Approval / Outcome Date when Bonus / Split / Buyback was finalized (YYYY-MM-DD) */
  finalApprovalDate?: string | null;
  /** Closing price on Board Meeting / Announcement Date (INR) */
  boardMeetingPrice?: number | null;
  /** Closing price on Final Approval Date (INR) */
  finalApprovalPrice?: number | null;
  /** % Move from Board Meeting / Announcement Date to Final Approval Date */
  announceToFinalPct?: number | null;
  /** % Move from Final Approval Date to Live CMP Today */
  finalToTodayPct?: number | null;
  /** % Move from Board Meeting / Announcement Date to Live CMP Today */
  announceToTodayPct?: number | null;
  buyDate: string; // YYYY-MM-DD (T+1 / Cum-event entry date)
  recordOrExDate: string; // YYYY-MM-DD (Record / Ex-Date)
  tMinus1ExitDate: string; // YYYY-MM-DD (T-1 trading day @ 3:15 PM IST)
  entryPrice: number; // Entry / CMP (INR)
  isCustom?: boolean;
  notes?: string;

  // === Universal Safety Gate & All-Market Inputs (FY 2026-27) ===
  upperCircuitLocked: boolean;
  /** Daily circuit band % (e.g. 2, 5, 10, 20). Stocks with band < 10% are hard-rejected. */
  priceBandPct?: number | null;
  /** NSE trading series (e.g. EQ, BE, BZ, Z). BE/BZ/Z = Trade-to-Trade hard reject. */
  tradingSeries?: string | null;
  /** BSE equity group (e.g. A, B, T, XT, Z). T/XT/Z/MT/ST = Trade-to-Trade hard reject. */
  bseGroup?: string | null;
  isTradeToTrade?: boolean | null;
  entryDayGapUpPct: number; // Hard-blocked if > +5% on T+1 entry day
  avgDailyValueCr: number; // 20-Day Median Daily Turnover in ₹ Cr (>= 5 Cr Split/Bonus, >= 3 Cr Buyback)
  aboveEma50: boolean;
  aboveEma200: boolean;
  rsi14: number; // Pre-notice RSI(14) <= 70
  promoterPledgePct: number | null; // < 10% (null = unverified on All-India live feed)
  netProfitPositive: boolean | null; // Operating Net Profit > 0 (null = unverified)
  operatingCashflowPositive?: boolean | null; // Positive Operating Cash Flow (Bonus quality check)
  operatingCashflowCr?: number | null;
  asmGsmFlag?: boolean | null; // True if stock is in ANY ASM stage, ANY GSM stage, IRP, or T2T
  asmGsmDetail?: string | null;
  asmStageLabel?: string | null;
  gsmStageLabel?: string | null;
  irpFlag?: boolean | null;
  marketCapCr?: number | null; // Hard blocker: >= ₹1,000 Cr
  avgDelivery5dPct?: number | null; // Informational 5-Day Average Delivery Volume %
  preAnnounce15dReturnPct?: number | null; // <= +15% prior 15-trading-day return before announcement

  // === Strategy 1: Buyback Inputs ===
  offerType?: BuybackOfferType;
  buybackPrice?: number;
  promoterParticipating?: boolean | null; // false = opted out; null = unverified in V2
  sebiRetailQuotaApplicable?: boolean; // 15% Small Shareholder reservation
  preRecordPeakPrice?: number;
  lowestPreRecordPrice?: number; // Used to test -7% pre-record hard SL
  acceptanceRatioPct?: number;
  /** Optional alias for estimated retail acceptance ratio % (defaults conservatively to 30%) */
  estAcceptanceRatio?: number;
  postRecordExitPrice?: number;

  // === Strategy 2: Stock Split Inputs ===
  splitRatioLabel?: string; // e.g., "1:2", "1:5", "1:10"
  splitFactor?: number;
  announcementVolumeMultiple?: number; // >= 1.5x of 20D avg
  closeInTop30PctRange?: boolean; // Strong bullish close in top 30% of candle
  yoyGrowthPositive?: boolean | null; // YoY Revenue & Operating PAT growth positive

  // === Strategy 3: Bonus Issue Inputs ===
  bonusRatioLabel?: string; // e.g., "1:1", "2:1", "3:1"
  bonusRatioValue?: number;
  roePct?: number | null; // > 15%
  healthyFreeReserves?: boolean | null;
  high52W?: number; // 52-Week High price (optional; used with distanceFrom52WHighPct)
  distanceFrom52WHighPct?: number; // <= 10% below 52W High
  aboveEma20?: boolean;

  // === Shared Split & Bonus Execution Prices ===
  peakPriceBeforeExit?: number; // Checks +12% Split trailing target or +14% Bonus target
  lowestPriceBeforeExit?: number; // Checks -5% Split SL or -6% Bonus SL
  tMinus1ExitPrice?: number; // T-1 3:15 PM IST exit price
}

export interface StrategyConfig {
  tradingCapital: number; // ₹50,000 to ₹1,00,00,000
  splitBonusAllocationPct: number; // 20% to 25% (default 25% in V2)
  maxInvestPerTrade?: number; // Hard max investment per trade (default ₹50,000)
  /** V2 Bearish Regime Guard: if Nifty 50 OR Nifty Smallcap 250 < 50-EMA, cuts Split & Bonus sizing by 50% */
  marketRegimeBearish?: boolean;
}

export interface EvaluatedEventTrade {
  record: CorporateEventRecord;
  year: number;
  status: FilterVerdict;
  rules: RuleCheckItem[];
  failedReasons: string[];
  rejectionTags: string[];
  missingUnverifiedFields: string[];
  aiConvictionScore: number;
  bearishRegimeHalved?: boolean;

  // Action Plan / Execution Blueprint fields
  buyDateTimeLabel: string;
  entryPriceZoneLabel: string;
  sellDateTimeLabel: string;
  holdingCalendarDays: number;
  holdingTimelineNote: string;

  // Position Sizing
  allocatedCapitalCap: number;
  rawQuantityBeforeTrim: number;
  quantity: number;
  investedAmount: number;
  sebiBuybackValueAtOfferPrice?: number;
  sebiAutoTrimmed?: boolean;
  sebiLimitWarning?: string;

  // Risk, Target & Breakeven Levels
  stopLossPrice: number;
  stopLossPct: number;
  maxRiskInr: number;
  targetPrice: number;
  targetPct: number;
  buybackTarget95Price?: number;
  unacceptedBreakevenPrice?: number;
  acceptedShares?: number;
  unacceptedShares?: number;
  buybackDualExitMode?: BuybackDualExitMode;
  buybackDualExitBadge?: string;
  buybackRemainingPremiumPct?: number;
  buybackEstAcceptanceRatioPct?: number;
  buybackDualExitAdvice?: string;

  // Execution Outcome
  exitType: ExitTriggerType;
  exitLabel: string;
  effectiveExitPrice: number;

  // Gross-to-Net Waterfall (INR) — FY 2026-27 (0.45% Cost + 20.8% STCG incl. 4% cess)
  grossProceeds: number;
  grossPnl: number;
  grossRoiPct: number;
  brokerageAndSlippage: number; // 0.45%
  profitAfterCost: number;
  stcgTax: number; // 20.8% STCG on positive profitAfterCost
  netPnl: number;
  netRoiPct: number;
}

/** Exact FY 2026-27 Strict JSON Decision Schema */
export interface EventV2DecisionJson {
  stock_info: {
    company_name: string;
    nse_symbol: string | null;
    bse_scrip_code: string;
    isin: string | null;
    market_cap_cr: number;
    event_type: 'BUYBACK' | 'STOCK_SPLIT' | 'BONUS_ISSUE' | 'IGNORED';
    event_stage: CorporateEventStage;
  };
  extracted_event_details: {
    ratio_or_offer_price: string;
    buyback_route: 'TENDER_OFFER' | 'OPEN_MARKET' | 'UNKNOWN' | 'NA';
    promoter_participating: boolean | 'UNKNOWN' | 'NA';
    record_date: string;
    ex_date: string;
    t_minus_1_golden_exit_date: string;
    combined_dilution_red_flag: boolean;
  };
  safety_gate_audit: {
    circuit_pass: boolean;
    liquidity_pass: boolean;
    asm_gsm_pass: boolean;
    dilution_pass: boolean;
    market_cap_pass: boolean;
    gap_up_pass: boolean;
    timing_t_minus_2_pass: boolean;
    pre_rally_and_rsi_pass: boolean;
    missing_unverified_fields: string[];
  };
  /** Optional backward-compatible mirror for cached localStorage AI audits */
  universal_7_filters_audit?: {
    f1_circuit_and_gap_pass: boolean;
    f2_liquidity_5cr_pass: boolean;
    f3_ema_and_rsi_55_78_pass: boolean;
    f4_pledge_profit_asm_pass: boolean;
    f5_timing_t_minus_2_pass: boolean;
    f6_mcap_500cr_and_delivery_40pct_pass: boolean;
    f7_pre_15d_runup_under_25pct_pass: boolean;
    missing_unverified_fields: string[];
  };
  strategy_specific_filters_pass: boolean;
  final_decision: {
    bucket: 'WATCHLIST_BUY_READY' | 'PRE_WATCHLIST' | 'PENDING_VERIFICATION' | 'SKIPPED_TRAP';
    ai_conviction_score: number;
    skip_or_warning_reasons: string[];
    summary_hinglish: string;
  };
  trade_plan: {
    recommended_capital_inr: number;
    quantity: number;
    entry_window_ist: string;
    ideal_entry_price_range: string;
    hard_stop_loss_price: number;
    target_1_price: number;
    trailing_or_tender_rule: string;
    compulsory_exit_deadline: string;
    projected_net_profit_at_target_inr: number;
    projected_net_loss_at_sl_inr: number;
  };
}

export interface EquityCurvePoint {
  index: number;
  tradeId: string;
  date: string;
  symbol: string;
  stockName: string;
  eventType: CorporateEventType;
  tradeNetPnl: number;
  cumulativeNetPnl: number;
  equity: number;
  drawdownPct: number;
}

export interface StrategySummaryMetrics {
  eventType: CorporateEventType | 'ALL';
  label: string;
  totalScanned: number;
  passedCount: number;
  skippedCount: number;
  wins: number;
  losses: number;
  winRatePct: number;
  avgNetRoiPct: number;
  avgHoldingDays: number;
  grossProfit: number;
  grossLoss: number;
  grossPnl: number;
  totalBrokerageSlippage: number;
  totalStcgTax: number;
  cumulativeNetPnl: number;
  maxDrawdownPct: number;
  benchmarkPassed: boolean;
}

export interface YearPerformanceRow {
  year: number;
  totalScanned: number;
  passedCount: number;
  skippedCount: number;
  wins: number;
  losses: number;
  winRatePct: number;
  avgNetRoiPct: number;
  avgHoldingDays: number;
  brokerageAndSlippage: number;
  stcgTax: number;
  netPnl: number;
}

export interface RejectionAttributionRow {
  tag: string;
  factor: RuleFactorGroup;
  count: number;
  sharePct: number;
}
