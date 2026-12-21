export type TradingSection = 'swing' | 'short_term' | 'long_term' | 'mtf';

export type LockedCallSection = 'swing' | 'long_term';

export type NavTab =
  | 'deep_research'
  | 'swing'
  | 'long_term'
  | 'multibagger'
  | 'portfolio'
  | 'events'
  | 'etf_dip';

export type ResearchLanguage = 'auto' | 'en' | 'hi' | 'hinglish';

export type SwingMarket = 'NSE' | 'BSE';

export type UniverseMode = 'nifty500' | 'nifty1000';

export type TradeStatus = 'watching' | 'entered' | 'target_hit' | 'sl_hit' | 'closed';

export type LiveExitSignal =
  | 'WAIT_ENTRY'
  | 'HOLD'
  | 'TRAIL_SL'
  | 'BOOK_PARTIAL'
  | 'EXIT_NOW';

export interface GroundingSource {
  index: number;
  title: string;
  uri: string;
  domain: string;
}

export type ParameterStatus = 'pass' | 'caution' | 'fail';

export type ParameterCategory =
  | 'Technical'
  | 'Price Action'
  | 'Fundamental'
  | 'News'
  | 'Safety';

export interface ParameterCheck {
  category: ParameterCategory;
  name: string;
  value: string;
  status: ParameterStatus;
  note: string;
}

export interface AngleScores {
  technical: number;
  priceAction: number;
  fundamentals: number;
  news?: number;
  safety: number;
}

export interface LiveRecheckUpdate {
  latestPrice: number;
  prevClose: number;
  actionSignal: LiveExitSignal;
  suggestedTrailingSl?: number;
  exitReason: string;
  newsAlert: string;
  checkedAt: string;
}

export interface TradeSetup {
  id: string;
  section: TradingSection;
  universe?: UniverseMode;
  symbol: string;
  companyName: string;
  exchange: string;
  sector: string;
  currency: '₹';
  direction: 'Long' | 'Short';
  currentPrice: number;
  prevClose?: number;
  dayChangePct?: number;
  asOfDate?: string;
  callDate?: string;
  callExpiryDate?: string;
  hdRating: number; // Out of 10
  angleScores?: AngleScores;
  parameters?: ParameterCheck[];
  entryMin: number;
  entryMax: number;
  stopLoss: number;
  target1: number;
  target2: number;
  riskReward: string;
  holdingWindow: string;
  expiryDays?: number;
  slLogic?: string;
  targetLogic?: string;
  expiryLogic?: string;
  setupType: string;
  entryRule: string;
  exitRule: string;
  rationale: string;
  strengths?: string[];
  weaknesses?: string[];
  trapWarning?: string;
  newsSummary?: string;
  mtfLeverage?: string;
  status: TradeStatus;
  liveCheck?: LiveRecheckUpdate;
  userNotes?: string;
  actualEntry?: string;
  actualExit?: string;
  actualQty?: string;
  enteredAt?: string;
  exitedAt?: string;
  sources: GroundingSource[];
  createdAt: string;
  updatedAt?: string;
}

export interface SectionPlan {
  id: string;
  section: TradingSection;
  monthKey: string;
  monthLabel: string;
  market: SwingMarket;
  universe?: UniverseMode;
  language: ResearchLanguage;
  asOfDate?: string;
  marketNote?: string;
  setups: TradeSetup[];
  generatedAt: string;
}

export interface DeepAngleDetail {
  score: number; // 0 to 10
  summary: string;
  highlights: string[];
}

export interface KeyIndicatorItem {
  label: string;
  value: string;
}

export interface MomentumMetric {
  period: string;
  returnPct: string;
}

export interface StockNewsItem {
  title: string;
  date: string;
  summary: string;
  importance: number; // 1 to 10
  sentiment: 'Positive' | 'Neutral' | 'Negative';
}

export type RsiEntryStatus =
  | 'CMP_ENTRY_ALLOWED'
  | 'WAIT_PULLBACK_EMA20'
  | 'WAIT_RSI_65_68'
  | 'NO_FRESH_BUY_LOW_RSI'
  | 'INVALID_LEVELS';

export type SuitabilityTag =
  | 'Suitable for Short-Term Only'
  | 'Suitable for Long-Term Only'
  | 'Suitable for Both Short-Term & Long-Term'
  | 'Avoid Both (Weak / Risky)';

export type DeepResearchPurpose = 'short_term' | 'long_term';

export interface HorizonAnalysis {
  horizon: DeepResearchPurpose;
  label: string;
  timeframe: string;
  holdingWindow?: string;
  rating: number;
  recommendation: 'BUY' | 'WAIT' | 'AVOID';
  actionLabel: string;
  summary: string;
  entryMin: number;
  entryMax: number;
  entryMid: number;
  stopLoss: number;
  trailedSlAfterT1?: number;
  target1: number;
  target2: number;
  riskReward: string;
  levelsValid: boolean;
}

export interface TrendBreakdown {
  shortTermTrend: string;
  longTermTrend: string;
  momentumStatus: string;
  volumeConfirmation: string;
}

export interface SectorFundamentalItem {
  label: string;
  value: string;
  status: ParameterStatus;
  note: string;
}

export interface ExchangeDataIntegrity {
  requestedExchange: SwingMarket;
  resolvedExchange: string;
  yahooSymbol: string;
  asOfDate: string;
  isStale: boolean;
  staleWarning?: string;
  marketCapCrossCheckNote?: string;
}

export interface SectionRiskSnapshot {
  entryMin: number;
  entryMax: number;
  entryMid?: number;
  stopLoss: number;
  target1: number;
  target2: number;
  riskReward: string;
  holdingWindow: string;
  expiryDays: number;
  slLogic: string;
  targetLogic: string;
  expiryLogic: string;
  actionLabel?: string;
  rsiEntryStatus?: RsiEntryStatus;
  buySignalAllowed?: boolean;
  levelsValid?: boolean;
  atrRs?: number;
  trailedSlAfterT1?: number;
}

export type DeepResearchMode = 'FRESH_RESEARCH' | 'EXISTING_HOLDING';

export type PositionActionCode =
  | 'EXIT_SL_OR_WEAK'
  | 'BOOK_PROFIT'
  | 'AVERAGE_SUPPORT'
  | 'HOLD_NO_AVERAGE'
  | 'HOLD_TREND';

export interface ExistingHoldingInput {
  buyPrice: number;
  quantity: number;
  buyDate: string; // YYYY-MM-DD
  wantToAverage: boolean;
}

export interface PositionAveragePlan {
  averageBuyZoneMin: number;
  averageBuyZoneMax: number;
  suggestedAddQty: number;
  projectedNewAvgPrice: number;
  commonStopLoss: number;
}

export interface PositionAuditSummary {
  mode: 'EXISTING_HOLDING';
  purpose: DeepResearchPurpose;
  buyPrice: number;
  quantity: number;
  buyDate: string;
  wantToAverage: boolean;
  investedValue: number;
  currentValue: number;
  pnlRs: number;
  pnlPct: number;
  holdingDays: number;
  taxStatus: string;
  isLtcg: boolean;
  actionCode: PositionActionCode;
  actionTitle: string;
  actionDetail: string;
  canAverage: boolean;
  averageBlockedReasons: string[];
  averagePlan?: PositionAveragePlan;
  activeStopLoss: number;
  trailedStopLoss: number;
  target1: number;
  target2: number;
}

export interface StockDeepReport {
  id: string;
  query: string;
  symbol: string;
  companyName: string;
  exchange: string;
  sector: string;
  currency: '₹';
  currentPrice: number;
  prevClose: number;
  dayChangePct?: number;
  asOfDate: string;
  hdRating: number; // 0 to 10
  fairValue?: number;
  fairValueUpsidePct?: number;
  verdict: string;
  actionLabel?: string;
  rsiEntryStatus?: RsiEntryStatus;
  buySignalAllowed?: boolean;
  levelsValid?: boolean;
  suitabilityTag?: SuitabilityTag;
  shortTermAnalysis?: HorizonAnalysis;
  longTermAnalysis?: HorizonAnalysis;
  trendBreakdown?: TrendBreakdown;
  sectorFundamentals?: {
    mode: 'banking' | 'non_banking';
    items: SectorFundamentalItem[];
  };
  dataIntegrity?: ExchangeDataIntegrity;
  bestFitSection: DeepResearchPurpose | 'avoid';
  selectedPurpose?: DeepResearchPurpose;
  mode?: DeepResearchMode;
  plannedCapital?: number;
  isCircuitLocked?: boolean;
  circuitLockCount15d?: number;
  positionAudit?: PositionAuditSummary;
  simpleSummary: string;
  keyIndicators?: KeyIndicatorItem[];
  technicalSummary?: {
    overall: string;
    movingAverages: string;
    indicators: string;
  };
  momentum?: MomentumMetric[];
  strengths: string[];
  weaknesses: string[];
  bullCase?: string[];
  bearCase?: string[];
  swot?: {
    strengths: string[];
    weaknesses: string[];
    opportunities: string[];
    threats: string[];
  };
  recentNews?: StockNewsItem[];
  trapAlert: string;
  entryMin: number;
  entryMax: number;
  entryMid?: number;
  stopLoss: number;
  trailedSlAfterT1?: number;
  target1: number;
  target2: number;
  riskReward: string;
  holdingWindow: string;
  expiryDays?: number;
  slLogic?: string;
  targetLogic?: string;
  expiryLogic?: string;
  sectionPlans?: Record<DeepResearchPurpose, SectionRiskSnapshot>;
  entryRule: string;
  exitRule: string;
  angles: {
    technical: DeepAngleDetail;
    priceAction: DeepAngleDetail;
    fundamentals: DeepAngleDetail;
    news?: DeepAngleDetail;
    safety: DeepAngleDetail;
  };
  parameters?: ParameterCheck[];
  sources: GroundingSource[];
  language: ResearchLanguage;
  market: SwingMarket;
  createdAt: string;
}

export interface GitHubSyncStatus {
  latestCommitSha: string;
  latestCommitMessage: string;
  latestCommitDate: string;
  hasWorkflow: boolean;
  hasCapacitorConfig: boolean;
  hasSharedData?: boolean;
  latestReleaseTag: string;
  latestReleaseUrl: string;
  releaseNotes?: string;
  apkDownloadUrl: string;
  apkFileName: string;
  apkSize: number;
  remoteReportsCount: number;
  syncedAt: string;
}

// ============================================================================
// LOCKED HIGH-CONVICTION SYSTEM CALLS (SWING 1W–2M & LONG TERM 1Y+)
// ============================================================================
export type LockedCallStatus =
  | 'ACTIVE'
  | 'TARGET_1_HIT'
  | 'TARGET_2_HIT'
  | 'T1_CLOSED_PROFIT'
  | 'SL_HIT'
  | 'EXPIRED'
  | 'MANUAL_EXIT';

export interface LockedSystemCall {
  id: string;
  section: LockedCallSection;
  market: SwingMarket;
  symbol: string;
  companyName: string;
  exchange: string;
  sector: string;
  currency: '₹';
  calledAt: string; // ISO date when system locked this call
  callDateLabel: string; // e.g. "28 NOV 2026"
  expiryAt: string; // ISO date when call window ends
  callExpiryLabel: string; // e.g. "25 JAN 2027"
  expiryDays: number;
  holdingWindow: string;
  entryPriceRef: number; // Locked midpoint entry at call issuance
  entryMin: number;
  entryMax: number;
  stopLoss: number;
  target1: number;
  target2: number;
  riskReward: string;
  slLogic: string;
  targetLogic: string;
  expiryLogic?: string;
  hdRating: number;
  accuracyScore?: number;
  rank?: number;
  passCount: number;
  totalChecks: number;
  setupType: string;
  entryRule: string;
  exitRule: string;
  rationale: string;
  parameters: ParameterCheck[];
  sources: GroundingSource[];
  // Live tracked status (static call levels never change!)
  status: LockedCallStatus;
  isClosed: boolean;
  outcome?: 'WIN' | 'LOSS' | 'NEUTRAL';
  currentPrice: number;
  dayChangePct: number;
  liveReturnPct: number;
  highestPriceSinceCall: number;
  lowestPriceSinceCall: number;
  t1HitAt?: string;
  t1HitDateLabel?: string;
  closedAt?: string;
  closedDateLabel?: string;
  closedPrice?: number;
  closedReason?: string;
  daysHeld: number;
  lastCheckedAt: string;
  // 90-day never-disappear retention + live parameter deterioration warning
  retentionUntil?: string;
  healthStatus?: CallHealthStatus;
  parameterWarning?: string;
  parameterWarningReasons?: string[];
  parameterWarningAt?: string;
  // Feature-flagged 2-day health persistence tracking (additive, backward-compatible)
  healthWeakStreakDays?: number;
  healthWeakLastDate?: string;
  rawHealthStatus?: CallHealthStatus;
  // PART 4: Optional sticky lifecycle state (additive, backward-compatible)
  stickyState?: 'OPEN' | 'TARGET_HIT' | 'SL_HIT' | 'EXPIRED';
  // PART 6: Optional Health Label V2 state & daily history (flag HEALTH_LABEL_ENABLED, warning-only)
  healthLabelV2?: HealthLabelV2;
  healthLabelReasonV2?: string;
  healthLabelFlagsV2?: HealthFlagCodeV2[];
  healthLabelPendingV2?: HealthLabelV2;
  healthLabelPendingDaysV2?: number;
  healthLabelLastEvalDateV2?: string;
  healthLabelHistoryV2?: HealthLabelHistoryEntryV2[];
  // PART 7: Optional real data snapshot for Long Report/Card Display (flag REPORT_V2_ENABLED)
  reportMetaV2?: LongReportMetaV2;
  // User Manual Close shadow rule lock: keeps symbol blocked from re-entry until original SL, Target, or Expiry completes
  manualCloseRuleLockActive?: boolean;
  manualCloseRuleResolvedAt?: string;
  manualCloseRuleOutcome?: 'SL_HIT' | 'TARGET_1_HIT' | 'TARGET_2_HIT' | 'EXPIRED';
  // Long Term P0/P1 Production Upgrades (all optional & backward-compatible for pre-update OPEN calls)
  longTermPolicyVersion?: 'v2';
  /** Active trailing SL (never mutates original locked stopLoss; tightened on T1 hit or NEW-call fundamental break). */
  activeTrailingSl?: number;
  /** 90-day periodic fundamental re-audit status (warning-only for pre-update OPEN calls). */
  thesisStatus?: 'INTACT' | 'FUNDAMENTAL_BREAK';
  lastFundamentalAuditAt?: string;
  fundamentalBreakReasons?: string[];
  /** Cash-flow quality telemetry (Non-Financials: CFO / PAT >= 0.70). */
  cfoToPatRatio?: number | null;
  cfoMissingFlag?: boolean;
  /** True if technical T2 exceeded 1.25x Fair Value and could not be capped below 1.20x FV while preserving R:R >= 2.0. */
  valuationStretchedFlag?: boolean;
  /** Delivery cost & net performance metrics (flat 0.45% round-trip cost deducted on closed Long Term calls). */
  grossReturnPct?: number;
  deliveryCostPct?: number;
  netReturnPct?: number;
  netR?: number;
  /** SEBI Retail Research Compliance educational disclaimer attached to Swing & Long Term calls. */
  complianceDisclaimer?: string;
  // Swing (1W–2M) P0/P1 Production Upgrades (all optional & backward-compatible for pre-update OPEN calls)
  swingPolicyVersion?: 'v2';
  /** Upcoming earnings date (YYYY-MM-DD IST) parsed from Yahoo calendarEvents when available. */
  nextEarningsDateIso?: string | null;
  /** True when Yahoo calendarEvents did not return a valid upcoming earnings date. */
  earningsDateMissingFlag?: boolean;
}

export interface LongReportFundamentalsV2 {
  roePct?: number | null;
  trailingPe?: number | null;
  debtToEquityRatio?: number | null;
  revenueGrowthPct?: number | null;
  profitMarginPct?: number | null;
  marketCapCr?: number | null;
  operatingCashflowCr?: number | null;
  netIncomeToCommonCr?: number | null;
  cfoToPatRatio?: number | null;
}

export interface LongReportMetaV2 {
  fairValue?: number | null;
  ema200?: number | null;
  ema200SlopePct?: number | null;
  ret3Y?: number | null;
  ret1Y?: number | null;
  ret3M?: number | null;
  fundamentals?: LongReportFundamentalsV2;
}

export type CallHealthStatus = 'INTACT' | 'CAUTION_WATCH' | 'DETERIORATED_WARN';

export type HealthLabelV2 = 'HOLD' | 'WATCH' | 'WARNING' | 'EXIT_SUGGESTED';

export type HealthFlagCodeV2 =
  | 'BELOW_20EMA'
  | 'BELOW_50EMA'
  | 'RSI_MACD_BEARISH'
  | 'VERIFIED_NEGATIVE_NEWS'
  | 'NEAR_SL_RISK_GAP'
  | 'NIFTY_VIX_GUARD_BAD';

export interface HealthLabelHistoryEntryV2 {
  dateIso: string;
  label: HealthLabelV2;
  rawLabel: HealthLabelV2;
  flags: HealthFlagCodeV2[];
  reason: string;
  recordedAt: string;
}

export interface LockedMarketSession {
  isOpen: boolean;
  statusLabel: string;
  sessionWord: 'Aaj' | 'Last session';
  lastTradingDate: string;
}

export interface LockedDeskSummary {
  liveCount: number;
  closedCount: number;
  winsCount: number;
  lossesCount: number;
  t2HitCount: number;
  t1BookedCount: number;
  slHitCount: number;
  winRatePct: number | null;
  avgClosedReturnPct: number | null;
  avgNetReturnPct?: number | null;
  expectancyR?: number | null;
  deliveryCostPct?: number;
  maxLiveSlots: number;
  cadenceLabel: string;
  retentionDays: number;
  deterioratedCount?: number;
}

export interface LockedDeskResponse {
  section: LockedCallSection;
  market: SwingMarket;
  language: ResearchLanguage;
  syncedAt: string;
  lastAutoScanAt?: string;
  nextAutoScanAt?: string;
  autoScanIntervalMinutes?: number;
  marketRegime: 'BULLISH' | 'NEUTRAL' | 'WEAK' | 'REGIME_UNKNOWN';
  marketNote: string;
  marketSession?: LockedMarketSession;
  newCallIssuedMessage?: string;
  summary: LockedDeskSummary;
  liveCalls: LockedSystemCall[];
  closedCalls: LockedSystemCall[];
  // PART 4: Indicates whether STICKY_LIVE_CALLS_ENABLED was active on server
  stickyModeEnabled?: boolean;
  // PART 5: Optional Strict Picks funnel telemetry (present only when STRICT_PICKS_ENABLED is ON)
  strictPicksFunnel?: StrictPicksFunnelSummary;
  // PART 7: Optional real Nifty 1M return & display flag status (flag REPORT_V2_ENABLED)
  benchRet1M?: number | null;
  reportV2Enabled?: boolean;
  // SEBI Retail Research Compliance metadata
  complianceDisclaimer?: string;
  dataSourceNote?: string;
}

export interface StrictPicksSkipLogEntry {
  symbol: string;
  stage: 'LIQUIDITY' | 'QUALITY' | 'PORTFOLIO_LIMIT';
  reasonCode: string;
  detail: string;
}

export interface StrictPicksFunnelSummary {
  universeCount: number;
  liquidityPassedCount: number;
  qualityPassedCount: number;
  selectedCount: number;
  dailyNewCap: number;
  dailyIssuedSoFar: number;
  niftyBelow50Ema: boolean;
  totalOpenCombined: number;
  maxTotalOpenCombined: number;
  maxOpenPerSector: number;
  skipReasonCounts: Record<string, number>;
  skipLogs: StrictPicksSkipLogEntry[];
  evaluatedAt: string;
}

// ============================================================================
// PERSONAL PORTFOLIO ADVISOR (PURPOSE-BASED: SWING VS LONG TERM)
// ============================================================================
export type PortfolioPurpose = 'swing' | 'long_term';

export type PortfolioAction =
  | 'HOLD'
  | 'DIP_BUY'
  | 'TRIM_QTY'
  | 'TRAIL_SL'
  | 'SELL_EXIT';

export interface UserAppSettings {
  defaultMarket: SwingMarket;
  language: ResearchLanguage;
  compactCards: boolean;
}

export interface PortfolioHolding {
  id: string;
  symbol: string;
  companyName?: string;
  market: SwingMarket;
  entryPrice: number;
  quantity: number;
  purpose: PortfolioPurpose;
  buyDate?: string; // Optional YYYY-MM-DD for bonus/split/dividend calc
  addedAt: string;
  notes?: string;
}

export interface PortfolioHoldingAdvice {
  id: string;
  symbol: string;
  companyName: string;
  exchange: string;
  sector: string;
  market: SwingMarket;
  currency: '₹';
  purpose: PortfolioPurpose;
  buyDate?: string;
  matchedBuyDate?: string;
  buyDateSource: 'user' | 'price_match' | 'none';
  entryPrice: number;
  quantity: number;
  effectiveEntryPrice: number;
  effectiveQuantity: number;
  splitBonusMultiplier: number;
  splitBonusNote?: string;
  dividendsPerShare: number;
  dividendsEarned: number;
  dividendCount: number;
  currentPrice: number;
  dayChangePct: number;
  asOfDate: string;
  investedValue: number;
  currentValue: number;
  pnlValue: number;
  pnlPct: number;
  totalReturnWithDivValue: number;
  totalReturnWithDivPct: number;
  action: PortfolioAction;
  actionLabel: string;
  shortReason: string;
  qtyAdvice: string;
  supportSl: number;
  targetOrFairValue: number;
  targetLabel: string;
  dipBuyZone?: string;
  hdRating: number;
  rsi14: number;
  ema50: number;
  ema200: number;
  roePct: number | null;
  peRatio: number | null;
  fairValue: number | null;
  fairValueUpsidePct: number | null;
  checkedAt: string;
}

export interface PortfolioAnalyzeResponse {
  checkedAt: string;
  language: ResearchLanguage;
  items: PortfolioHoldingAdvice[];
}

// ============================================================================
// DEDICATED 1-DAY (<= 24H) BREAKING NEWS DESK
// ============================================================================
export type NewsImpactStatus = 'STRONG_BUY_ACTIVE' | 'NO_ENTRY_EFFECT_OVER';

export type NewsCallStatus =
  | 'ACTIVE'
  | 'UPCOMING_OPEN'
  | 'WAITING'
  | 'TARGET_1_HIT'
  | 'TARGET_2_HIT'
  | 'T1_CLOSED_PROFIT'
  | 'SL_HIT'
  | 'CLOSED';

export type NewsCatalystType =
  | 'Order Win'
  | 'Strong Results'
  | 'Approval / Expansion'
  | 'Breakout / Upgrade'
  | 'Corporate Action'
  | 'Market Catalyst';

export type NewsEventType =
  | 'RESULTS'
  | 'ORDER_WIN'
  | 'APPROVAL'
  | 'CORPORATE_ACTION'
  | 'BROKERAGE_UPGRADE'
  | 'MGMT_CHANGE'
  | 'BOARD_MEETING_INTIMATION'
  | 'OTHER';

export type NewsSourceTier = 'EXCHANGE_FILING' | 'TIER1_MEDIA' | 'AGGREGATOR';

export type PricedInVerdict = 'FRESH' | 'PARTIAL' | 'PRICED_IN' | 'NEWS_IGNORED';

export type EntryConfirmationStatus =
  | 'WAITING'
  | 'CONFIRMED'
  | 'SKIPPED'
  | 'DATA_NOT_AVAILABLE'
  | 'DISABLED';

export type NewsCallHorizonType = 'INTRADAY' | 'BTST' | 'SHORT_TERM_2_5D' | 'SWING';

export type NewsBatchType = 'MORNING_BATCH' | 'LIVE_MARKET';

export type LiveEntryAvailability =
  | 'ENTRY_OPEN'
  | 'PULLBACK_ONLY'
  | 'ENTRY_MISSED_MOVE_DONE'
  | 'WAITING_OPEN'
  | 'CLOSED';

export interface MarketFilterSnapshot {
  enabled: boolean;
  statusLabel: string;
  niftyGapPct: number | null;
  indiaVix: number | null;
  blocked: boolean;
  blockReason?: string;
  checkedAt: string;
}

export interface NewsCatalystSetup {
  id: string;
  symbol: string;
  companyName: string;
  exchange: string;
  sector: string;
  currency: '₹';
  currentPrice: number;
  prevClose: number;
  dayChangePct: number;
  asOfDate: string;
  hdRating: number;
  accuracyScore?: number;
  checksLabel?: string; // Honest "Checks 6/8" instead of fake "% Acc"
  rank?: number;
  passCount: number;
  totalChecks: number;
  impactStatus: NewsImpactStatus;
  noEntryReason: string;
  newsHeadline: string;
  newsSource: string;
  newsSourceTier?: NewsSourceTier;
  newsUrl: string;
  newsPublishedAt: string; // Earliest publish timestamp across sources
  newsAgeHours: number;
  catalystType: NewsCatalystType;
  eventType?: NewsEventType;
  yoyPatGrowthPct?: number | null;
  qoqPatGrowthPct?: number | null;
  yoyRevenueGrowthPct?: number | null;
  // Separate Morning Batch (frozen 09:00) vs Live Market News (09:15–15:30)
  batchType?: NewsBatchType;
  lockedAt?: string; // Exact timestamp when Entry/SL/T1/T2 were locked
  atr14Ref?: number; // Locked ATR14 at qualification time for deterministic move checks
  // Live Move-Remaining vs Entry-Missed Guard (e.g. 10 AM news viewed at 12 PM)
  entryAvailability?: LiveEntryAvailability;
  entryAvailabilityReason?: string;
  t1ProgressPct?: number | null; // % of (Entry_Mid -> T1) already consumed by live CMP
  // Change 2: Priced-In Guard v2 fields
  priceAtNewsP0?: number | null;
  moveSinceNewsPct?: number | null;
  gapPct?: number | null;
  pricedInVerdict?: PricedInVerdict;
  pullbackEntryOnly?: boolean;
  // Change 3: Real Pre-Open Guard v2 & 15-min VWAP confirmation
  preOpenPrice?: number | null;
  preOpenStatus?: 'LIVE_PRE_OPEN' | 'DATA_NOT_AVAILABLE' | 'NOT_PRE_OPEN_WINDOW';
  entryConfirmationStatus?: EntryConfirmationStatus;
  first15mClose?: number | null;
  first15mVwap?: number | null;
  confirmEntryNote?: string;
  // Change 4 + BTST / Short Swing Classification
  callHorizonType?: NewsCallHorizonType;
  retaggedFromIntraday?: boolean;
  intradayGateNote?: string;
  horizonReason?: string;
  btstOvernightNote?: string;
  // Change 6: Market & Safety Filter
  marketFilterStatusLabel?: string;
  asmGsmStatus?: 'CLEAR' | 'RESTRICTED' | 'DATA NOT AVAILABLE';
  dailyTurnoverCr?: number;
  // Nightly closer audit
  closeResolutionSource?: '1M_OHLC' | 'DAILY_OHLC' | 'LIVE_POLL';
  impactWindowLabel: string;
  tradingSessionDate?: string;
  entryWindowLabel?: string;
  entryWindowStartAt?: string;
  entryWindowEndAt?: string;
  autoCloseAt?: string;
  marketSessionStatus?: 'LIVE_MARKET_ENTRY' | 'NEXT_MARKET_OPEN' | 'SESSION_CLOSED';
  calledAt?: string;
  callDateLabel?: string;
  entryPriceRef?: number;
  callStatus?: NewsCallStatus;
  isClosed?: boolean;
  outcome?: 'WIN' | 'LOSS' | 'NEUTRAL';
  liveReturnPct?: number;
  highestPriceSinceCall?: number;
  lowestPriceSinceCall?: number;
  t1HitAt?: string;
  t1HitDateLabel?: string;
  closedAt?: string;
  closedDateLabel?: string;
  closedPrice?: number;
  closedReason?: string;
  entryMin: number;
  entryMax: number;
  stopLoss: number;
  trailedSl?: number;
  target1: number;
  target2: number;
  riskReward: string;
  holdingWindow: string;
  expiryDays: number;
  slLogic: string;
  targetLogic: string;
  entryRule: string;
  exitRule: string;
  actionLabel?: string;
  levelsValid?: boolean;
  rationale: string;
  parameters: ParameterCheck[];
  angleScores: AngleScores;
  mtfLeverage?: string;
  sources: GroundingSource[];
  liveCheckedAt?: string;
  // 90-day never-disappear retention + live parameter deterioration warning
  retentionUntil?: string;
  healthStatus?: CallHealthStatus;
  parameterWarning?: string;
  parameterWarningReasons?: string[];
  parameterWarningAt?: string;
}

export interface NewsCallsRecordSummary {
  liveCount: number;
  morningBatchCount?: number;
  liveMarketCount?: number;
  newsSwingCount?: number;
  deterioratedCount?: number;
  closedCount: number;
  winsCount: number;
  lossesCount: number;
  decidedCount?: number;
  t2HitCount: number;
  t1BookedCount: number;
  slHitCount: number;
  winRatePct: number | null;
  winRateLabel?: string; // "Win-rate 62% (n=34)" or "Insufficient data" when n < 20
  hasSufficientWinRateData?: boolean;
  avgClosedReturnPct: number | null;
  retentionDays: number;
}

export interface NewsDeskScanResponse {
  scannedAt: string;
  lastAutoScanAt?: string;
  nextAutoScanAt?: string;
  autoScanIntervalMinutes?: number;
  market: SwingMarket;
  language: ResearchLanguage;
  totalHeadlinesScanned: number;
  matchedStocksEvaluated: number;
  activeStrongBuyCount: number;
  expiredNoEntryCount: number;
  marketNote: string;
  marketFilter?: MarketFilterSnapshot;
  confirmEntryEnabled?: boolean;
  isMarketOpenNow?: boolean;
  isMorningBatchFrozen?: boolean;
  setups: NewsCatalystSetup[];
  liveCalls?: NewsCatalystSetup[];
  morningBatchCalls?: NewsCatalystSetup[];
  liveMarketCalls?: NewsCatalystSetup[];
  newsSwingCalls?: NewsCatalystSetup[];
  closedCalls?: NewsCatalystSetup[];
  recordSummary?: NewsCallsRecordSummary;
}

export interface NewsRecheckUpdate {
  id: string;
  latestPrice: number;
  prevClose: number;
  dayChangePct: number;
  newsAgeHours: number;
  impactStatus: NewsImpactStatus;
  noEntryReason: string;
  impactWindowLabel: string;
  entryWindowLabel?: string;
  callStatus?: NewsCallStatus;
  isClosed?: boolean;
  closedReason?: string;
  liveReturnPct?: number;
  preOpenPrice?: number | null;
  pricedInVerdict?: PricedInVerdict;
  entryConfirmationStatus?: EntryConfirmationStatus;
  entryAvailability?: LiveEntryAvailability;
  entryAvailabilityReason?: string;
  t1ProgressPct?: number | null;
  checkedAt: string;
}

// ============================================================================
// MASTER SPEC v3.1.1 — STRICT 1-SESSION INTRADAY NEWS DESK TYPES
// ============================================================================
export type NewsIntradayStatus =
  | 'WATCHLIST'
  | 'DRAFT'
  | 'PENDING'
  | 'TRIGGERED'
  | 'TARGET_HIT'
  | 'SL_HIT'
  | 'NOT_TRIGGERED'
  | 'MISSED_MOVE'
  | 'MISSED_GAP_PAST_LIMIT'
  | 'OUT_OF_RANGE'
  | 'SL_TOUCHED_PRE_ENTRY'
  | 'TARGET_TOUCHED_PRE_ENTRY'
  | 'CIRCUIT_AT_ENTRY'
  | 'SKIPPED_CAP'
  | 'SKIPPED_KILL_SWITCH'
  | 'RR_FAILED_AT_ENTRY'
  | 'DATA_MISSING_AT_ENTRY'
  | 'CLOSED_1515';

export type NewsIntradaySide = 'BUY' | 'SELL';

export type NewsIntradaySource = 'MORNING' | 'LIVE';

export type NewsVerifiedCategory =
  | 'RESULTS'
  | 'ORDER_WIN'
  | 'MA_DEMERGER'
  | 'BULK_BLOCK_DEAL'
  | 'REGULATORY'
  | 'BROKERAGE_GUIDANCE'
  | 'CORPORATE_ACTION';

export type NewsImpactTag = 'IMPACT_LEFT' | 'PARTLY_PRICED' | 'PENDING_CHECK';

export type NewsLiquidityTag = 'LIQUID' | 'LOW LIQUIDITY';

export interface NewsScoreBreakdown {
  freshness: number; // 0 - 2.5
  surprise: number; // 0 - 2.5
  earningsImpact: number; // 0 - 3.0
  sectorTailwind: number; // -0.5 - 1.5 (live NSE sector index delta; 0.0 default)
  total: number; // 0 - 10.0
}

export interface NewsIntradayCall {
  id: string; // {tradeDate}_{SYMBOL} or {tradeDate}_{SYMBOL}_LIVE
  tradeDate: string; // YYYY-MM-DD (IST next trading day)
  symbol: string;
  companyName: string;
  sector?: string; // Official Nifty 500 sector for max-2-per-sector cap
  exchange: 'NSE' | 'BSE';
  side: NewsIntradaySide;
  category: NewsVerifiedCategory;
  newsTitle: string;
  newsSource: string;
  newsUrl?: string;
  aiSummaryHinglish?: string;
  aiVerified?: boolean;
  // Smart News Reaction Intelligence (multi-source + AI reaction + real Yahoo trend alignment)
  sourceConfirmCount?: number;
  confirmedSources?: string[];
  aiReactionLabel?: 'STRONG_FOLLOW_THROUGH' | 'MODERATE_MOVE' | 'LIKELY_PRICED_IN' | 'FADE_RISK';
  aiConvictionScore?: number; // 1-10 AI conviction that stock reacts strongly on NSE open
  aiReactionNote?: string; // Crisp 1-line Hinglish why market should react
  trendAligned?: boolean; // Real Yahoo EMA20/EMA50 daily trend aligns with BUY/SELL direction
  ret5dPct?: number | null; // Real 5-day return % from Yahoo Finance daily candles
  newsTime: string; // ISO timestamp when source published news
  filterTime: string; // ISO timestamp when app processed news
  score: number; // 0-10
  scoreBreakdown: NewsScoreBreakdown;
  impactTag: NewsImpactTag;
  // Static levels locked at 09:20-09:23 IST from completed 09:15-09:20 5m candle (immutable for 90-day ledger; null while WATCHLIST/DRAFT)
  entry: number | null; // SL-Limit Trigger Price
  entryMin?: number | null; // BUY: Trigger Price | SELL: Limit Price
  entryMax?: number | null; // BUY: Limit Price | SELL: Trigger Price
  sl: number | null;
  target: number | null;
  risk: number | null;
  rr: number | null; // Real R:R from triggerPrice after prev-day High/Low path-clear check
  limitRr?: number | null; // Worst-case R:R from limitPrice (>= 1.40 required)
  costR?: number | null; // Per-call brokerage/slippage R cost (0.12R liquid >=75Cr, 0.20R 25-75Cr)
  surveillanceStale?: boolean; // True when NSE ASM/GSM fetch failed and stale cache + 0.5x qty cap applied
  first5mVolume?: number | null; // 09:15-09:20 5m candle volume
  tag: NewsLiquidityTag;
  qtyMultiplier: number; // 1.0 normal, 0.5 for LOW LIQUIDITY / PARTLY_PRICED / SURVEILLANCE_STALE / SELL gap-up
  status: NewsIntradayStatus;
  statusReason?: string;
  rank: number; // 999 for WATCHLIST/DRAFT, overwritten to 1..4 at 09:20 final lock
  rankScore: number;
  source: NewsIntradaySource; // MORNING | LIVE
  storyHash?: string;
  // Quantitative audit snapshots (never fake/default)
  atr14?: number | null;
  prevClose?: number | null;
  preOpenPrice?: number | null;
  prevDayHigh?: number | null;
  prevDayLow?: number | null;
  volumeSurgeRatio?: number | null;
  gapPct?: number | null;
  tenDayMoveAtr?: number | null;
  dailyTurnoverCr?: number | null;
  // Execution & exit fields
  triggeredAt?: string | null;
  triggerPrice?: number | null;
  liveLtp?: number | null;
  exitTime?: string | null;
  exitPrice?: number | null;
  grossR?: number | null;
  netR?: number | null;
  outcome?: 'WIN' | 'LOSS' | 'NEUTRAL' | null;
  createdAt: string; // ISO timestamp
  expiresAt: string; // createdAt + 90 days (Firestore TTL field)
  updatedAt: string;
}

export interface NewsRejectRecord {
  id: string;
  tradeDate: string;
  symbol: string;
  source: NewsIntradaySource;
  stage: 'NIGHT' | 'STAGE1' | 'STAGE2' | 'FALLBACK_0916' | 'LIVE';
  newsTitle: string;
  newsSource: string;
  newsTime: string;
  filterTime: string;
  reason: string;
  createdAt: string;
  expiresAt: string; // createdAt + 90 days (Firestore TTL)
}

export interface NewsLedgerSkipCounts {
  totalSkipped: number;
  outOfRange: number;
  missedGapPastLimit?: number;
  skippedCap: number;
  skippedKillSwitch?: number;
  slTouchedPreEntry: number;
  targetTouchedPreEntry: number;
  circuitAtEntry: number;
  rrFailedAtEntry: number;
  dataMissingAtEntry: number;
}

export interface NewsLedgerMetrics {
  decidedCount: number; // TARGET_HIT + SL_HIT + CLOSED_1515 ONLY
  winsCount: number;
  lossesCount: number;
  targetHitCount: number;
  slHitCount: number;
  closed1515Count: number;
  accuracyLabel: string; // "Insufficient data" when decidedCount < 20
  winRate: number | null; // 0..100 when decidedCount >= 20, else null
  avgRR: number | null; // Average locked R:R across decided calls
  avgR: number | null; // Average net R across decided calls
  netR: number; // Sum of net R across decided calls
  breakEvenWinRate: number | null; // (1 + COST_R) / (1 + avgRR) * 100
  costR: number;
  skipCounts?: NewsLedgerSkipCounts; // Separate v3.2 skip diagnostics (never counted in win rate)
  triggeredCount?: number; // Entry-only ledger triggered count (Part 2)
  rawAccuracyPct?: number | null; // TARGET_HIT / triggered * 100 (Part 2)
}

export interface NewsDayRiskState {
  todayDecidedCount?: number;
  todaySlHits: number;
  todayNetR: number;
  todayNetPnlInr?: number;
  todayNetCapitalPct?: number;
  stopForToday: boolean;
  stopReason?: string;
  triggeredConditions?: Array<'SL_LIMIT' | 'NET_R_LIMIT' | 'CAPITAL_PCT_LIMIT'>;
}

export interface NewsMarketRegimeSnapshot {
  niftyGapPct: number | null;
  indiaVix: number | null;
  buyBlocked: boolean;
  sellHalfQty: boolean;
  note: string;
  checkedAt: string;
}

export interface NewsPipelineFunnel {
  fetched: number | null;
  verified: number | null;
  scorePassed: number | null;
  pricedInPassed: number | null;
  liquidityPassed: number | null;
  watchlist: number;
}

export interface NewsPipelineTopReject {
  reason: string;
  count: number;
}

export interface NewsPipelineStatusSnapshot {
  lastIngestAt: string | null;
  lastIngestAtIst: string | null;
  minutesSinceLastIngest: number | null;
  schedulerStatus: 'OK' | 'NOT RUNNING';
  schedulerStaleThresholdMin: number;
  newsFetchedCount: number | null;
  funnel: NewsPipelineFunnel;
  topRejectReasons: NewsPipelineTopReject[];
  cronSecretConfigured: boolean;
}

export type NewsWaitReasonCode =
  | 'OUTSIDE_WINDOW'
  | 'UNVERIFIED_OR_NOISE'
  | 'SELL_NON_FNO'
  | 'LOW_SCORE'
  | 'DUPLICATE_STORY'
  | 'STAGE1_CAP'
  | 'MORNING_CAP'
  | 'MARKET_REGIME_GUARD'
  | 'SAFETY_SURVEILLANCE'
  | 'LOW_LIQUIDITY'
  | 'PRICED_IN'
  | 'NEWS_IGNORED'
  | 'LEVELS_OR_RR_FAILED'
  | 'DATA_MISSING'
  | 'FALLBACK_NOT_LOCKED'
  | 'MISSED_MOVE'
  | 'NOT_TRIGGERED'
  | 'CROSS_TAB_DUPLICATE'
  | 'OTHER';

export type NewsWaitStage = 'NIGHT' | 'STAGE1' | 'STAGE2' | 'FALLBACK_0916' | 'ENTRY_WINDOW' | 'LIVE';

export interface NewsWaitItem {
  id: string; // {tradeDate}_{SYMBOL}
  tradeDate: string;
  symbol: string;
  companyName?: string;
  side: NewsIntradaySide | 'NEUTRAL';
  news: string;
  newsSource?: string;
  newsTime: string;
  filterTime: string;
  removedAt: string;
  reasonCode: NewsWaitReasonCode;
  reasonText: string; // Easy Hinglish + actual numbers
  stage: NewsWaitStage;
  score?: number | null;
  expiresAt: string; // IST 09:15 (same tradeDate for night filter, next trading day for pre-open/entry-window/post-09:16)
  removalNotice?: string;
}

export interface NewsDebugCounterRecord {
  tradeDate: string;
  newsAayi: number;
  callBani: number;
  entryHui: number;
  kaaranWiseGinti: Record<string, number>;
  updatedAt: string;
  expiresAt: string; // 7-day TTL (strictly no stock symbols/names)
}

export interface NewsIntradayDeskResponse {
  tradeDate: string;
  serverTimeIst: string;
  serverMinutesIst?: number;
  isTradingDay: boolean;
  stage: 'NIGHT' | 'STAGE1_DRAFT' | 'STAGE2_LOCK' | 'FALLBACK_0916' | 'MARKET_LIVE' | 'POST_CLOSE';
  today: NewsIntradayCall[]; // Morning WATCHLIST + PENDING+ (DRAFT hidden), rank ASC, score DESC
  live: NewsIntradayCall[]; // Live News (09:30-14:30), max 2/day
  closed: NewsIntradayCall[]; // 90-day closed ledger, tradeDate DESC
  accuracyLabel: string;
  winRate: number | null;
  avgR: number | null;
  netR: number;
  breakEvenWinRate: number | null;
  metrics: NewsLedgerMetrics;
  dayRisk: NewsDayRiskState;
  marketRegime: NewsMarketRegimeSnapshot;
  pipelineStatus?: NewsPipelineStatusSnapshot;
  waitList?: NewsWaitItem[];
}

export interface SqglpFilterParams {
  minMarketCapCr: number;
  maxMarketCapCr: number;
  minAvgRoce3Yr: number;
  minAvgRoe3Yr: number;
  maxDebtToEquity: number;
  minPromoterHoldingPct: number;
  maxPledgedPct: number;
  minSalesCagr3Yr: number;
  minPatCagr3Yr: number;
  minCumCfoToPat3Yr: number;
  minProfitableYears5Yr: number;
  maxPegRatio: number;
}

export type SqglpBacktestStatus =
  | 'Active Multibagger 2x+'
  | 'Outperformer'
  | 'Underperformer';

export interface SqglpBacktestResultRow {
  symbol: string;
  companyName: string;
  exchange: 'NSE' | 'BSE';
  sector: string;
  passedDate: string;
  filingDate: string;
  fiscalPeriod: string;
  entryPrice: number;
  entryMarketCapCr: number;
  entryRoce3YrPct: number;
  entryRoe3YrPct: number;
  entryDebtToEquity: number;
  entryPromoterHoldingPct: number;
  entryPledgedPct: number;
  entrySalesCagr3YrPct: number;
  entryPatCagr3YrPct: number;
  entryCumCfoToPat3Yr: number;
  entryProfitableYears5Yr: number;
  entryPeRatio: number;
  entryPegRatio: number;
  currentPrice: number;
  totalReturnPct: number;
  cagrPct: number;
  holdingYears: number;
  multipleX: number;
  status: SqglpBacktestStatus;
}

export interface SqglpBacktestSummary {
  totalStocksPassed: number;
  universeScanned: number;
  activeMultibaggersCount: number;
  activeMultibaggersPct: number;
  overallWinRatePct: number;
  averageCagrPct: number;
  averageTotalReturnPct: number;
  medianCagrPct: number;
  lookbackStartDate: string;
  asOfDate: string;
  liveQuotesRefreshed: number;
}

export interface SqglpBacktestResponse {
  appliedFilters: SqglpFilterParams;
  summary: SqglpBacktestSummary;
  results: SqglpBacktestResultRow[];
  methodologyNote: string;
  generatedAt: string;
}

export type SqglpFutureCheckKey =
  | 'size'
  | 'roce'
  | 'roe'
  | 'debtToEquity'
  | 'promoter'
  | 'pledge'
  | 'salesCagr'
  | 'patCagr'
  | 'cfoToPat'
  | 'profitableYears'
  | 'peg';

export interface SqglpFutureCheckItem {
  key: SqglpFutureCheckKey;
  label: string;
  actualText: string;
  targetText: string;
  passed: boolean;
}

export type SqglpFutureGuardTag =
  | 'WAIT / LATE ENTRY (Already Run 3x+)'
  | 'CASH FLOW RISK'
  | 'HIGH P/E (Wait for Dip)';

export type SqglpFutureTier =
  | 'Strong Future Pick (11/11)'
  | 'Watchlist (9-10/11)'
  | 'Watchlist (Guard)';

export type SqglpFuturePassDateSource = 'historical' | 'live' | 'previous' | 'not_passed';

export interface SqglpFutureCandidateRow {
  symbol: string;
  companyName: string;
  exchange: 'NSE' | 'BSE';
  sector: string;
  latestPeriod: string;
  latestFilingDate: string;
  passedDate: string | null; // YYYY-MM-DD when the stock first satisfied all SQGLP filters
  passedDateSource: SqglpFuturePassDateSource;
  passedEntryPrice: number | null; // Split/bonus-adjusted price on passedDate (if available)
  moveSinceFirstPassPct: number | null; // Price move (%) from passedEntryPrice to currentPrice
  currentPrice: number;
  liveMarketCapCr: number;
  latestSalesCr: number;
  latestPatCr: number;
  avgRoce3YrPct: number;
  avgRoe3YrPct: number;
  debtToEquity: number;
  promoterHoldingPct: number;
  pledgedPct: number;
  salesCagr3YrPct: number | null;
  patCagr3YrPct: number | null;
  cumCfoToPat3Yr: number | null;
  profitableYears5Yr: number;
  livePeRatio: number | null;
  livePegRatio: number | null;
  checksPassedCount: number;
  totalChecks: number;
  checks: SqglpFutureCheckItem[];
  failedCheckLabels: string[];
  guardTags: SqglpFutureGuardTag[];
  isStrongPick: boolean;
  tier: SqglpFutureTier;
  convictionScore: number;
  targetHorizonLabel: string;
}

export interface SqglpFutureScanSummary {
  universeScanned: number;
  freshFinancialsCount: number;
  strongPicksCount: number;
  watchlistCount: number;
  avgRoceStrongPct: number;
  avgPatCagrStrongPct: number;
  avgPegStrong: number;
  asOfDate: string;
  liveQuotesRefreshed: number;
}

export interface SqglpFutureScanResponse {
  appliedFilters: SqglpFilterParams;
  summary: SqglpFutureScanSummary;
  strongPicks: SqglpFutureCandidateRow[];
  watchlist: SqglpFutureCandidateRow[];
  methodologyNote: string;
  generatedAt: string;
}

export type IpoIssueType = 'Pure OFS' | 'Fresh Issue' | 'Fresh + OFS';

export type IpoStabilizationBadge =
  | 'IPO STABILIZED (PASS)'
  | 'WAIT 90 DAYS'
  | 'BIG FAILURE RISK'
  | 'BELOW -5% BASE';

export interface IpoSqglpGateCheck {
  label: string;
  actualText: string;
  targetText: string;
  passed: boolean | null;
}

export interface IpoMultibaggerCandidate {
  symbol: string;
  companyName: string;
  exchange: 'NSE' | 'BSE';
  listingDate: string; // YYYY-MM-DD
  daysListed: number;
  tradingDaysListed: number;
  issueType: IpoIssueType;
  issuePrice: number;
  freshPct: number;
  ofsPct: number;
  d1ClosePrice: number | null;
  d1GainPct: number | null;
  day90ClosePrice: number | null;
  return90dVsD1ClosePct: number | null;
  currentPrice: number | null;
  cmpVsD1ClosePct: number | null;
  cmpVs90dClosePct: number | null;
  marketCapCr: number | null;
  cfoToPat: number | null;
  peRatio: number | null;
  rocePct: number | null;
  roePct: number | null;
  debtToEquity: number | null;
  ipoBadge: IpoStabilizationBadge;
  badgeHint: string;
  hypeTrapRisk: boolean;
  hypeTrapReason: string | null;
  alreadyRunFlag: boolean;
  alreadyRunReason: string | null;
  sqglpStatus: string;
  sqglpPassedCount: number;
  sqglpTotalChecks: number;
  sqglpChecks: IpoSqglpGateCheck[];
  isCandidate: boolean;
}

export interface IpoMultibaggerScanSummary {
  universeScanned: number;
  candidatesCount: number;
  stabilizedCount: number;
  wait90DaysCount: number;
  bigFailureRiskCount: number;
  hypeTrapCount: number;
  asOfDate: string;
}

export interface IpoMultibaggerScanResponse {
  summary: IpoMultibaggerScanSummary;
  candidates: IpoMultibaggerCandidate[];
  executionNote: string;
  generatedAt: string;
}

export interface MultibaggerLongTermGateVerdict {
  symbol: string;
  exchange: 'NSE' | 'BSE';
  recommendation: 'BUY' | 'WAIT' | 'AVOID';
  /** Option A rule: true when recommendation is BUY or WAIT; false when AVOID */
  passed: boolean;
  rating: number;
  actionLabel: string;
  summary: string;
  holdingWindow: string;
  timeframe: string;
  entryMin: number;
  entryMax: number;
  entryMid: number;
  stopLoss: number;
  trailedSlAfterT1: number;
  target1: number;
  target2: number;
  riskReward: string;
  levelsValid: boolean;
  currentPrice: number;
  hardSl25Price: number;
  hardSl30Price: number;
  suitabilityTag: string;
  asOfDate: string;
  error?: string;
}

export interface MultibaggerLongTermGateResponse {
  results: Record<string, MultibaggerLongTermGateVerdict>;
  checkedCount: number;
  passedCount: number;
  generatedAt: string;
}

