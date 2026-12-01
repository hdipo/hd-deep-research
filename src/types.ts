export type TradingSection = 'swing' | 'short_term' | 'long_term' | 'mtf';

export type LockedCallSection = 'swing' | 'long_term';

export type NavTab =
  | 'deep_research'
  | 'swing'
  | 'long_term'
  | 'portfolio'
  | 'news_desk';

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
  currency: '₹' | '$';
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

export interface HorizonAnalysis {
  horizon: 'short_term' | 'long_term';
  label: string;
  timeframe: string;
  rating: number;
  recommendation: 'BUY' | 'WAIT' | 'AVOID';
  actionLabel: string;
  summary: string;
  entryMin: number;
  entryMax: number;
  entryMid: number;
  stopLoss: number;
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

export interface StockDeepReport {
  id: string;
  query: string;
  symbol: string;
  companyName: string;
  exchange: string;
  sector: string;
  currency: '₹' | '$';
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
  bestFitSection: TradingSection | 'avoid';
  mtfEligible: boolean;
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
  mtfLeverage?: string;
  sectionPlans?: Record<TradingSection, SectionRiskSnapshot>;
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
  | 'EXPIRED';

export interface LockedSystemCall {
  id: string;
  section: LockedCallSection;
  market: SwingMarket;
  symbol: string;
  companyName: string;
  exchange: string;
  sector: string;
  currency: '₹' | '$';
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
  maxLiveSlots: number;
  cadenceLabel: string;
  retentionDays: number;
}

export interface LockedDeskResponse {
  section: LockedCallSection;
  market: SwingMarket;
  language: ResearchLanguage;
  syncedAt: string;
  marketRegime: 'BULLISH' | 'NEUTRAL' | 'WEAK';
  marketNote: string;
  newCallIssuedMessage?: string;
  summary: LockedDeskSummary;
  liveCalls: LockedSystemCall[];
  closedCalls: LockedSystemCall[];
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
  currency: '₹' | '$';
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

export interface NewsCatalystSetup {
  id: string;
  symbol: string;
  companyName: string;
  exchange: string;
  sector: string;
  currency: '₹' | '$';
  currentPrice: number;
  prevClose: number;
  dayChangePct: number;
  asOfDate: string;
  hdRating: number;
  accuracyScore?: number;
  rank?: number;
  passCount: number;
  totalChecks: number;
  impactStatus: NewsImpactStatus;
  noEntryReason: string;
  newsHeadline: string;
  newsSource: string;
  newsUrl: string;
  newsPublishedAt: string;
  newsAgeHours: number;
  catalystType: NewsCatalystType;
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
}

export interface NewsCallsRecordSummary {
  liveCount: number;
  closedCount: number;
  winsCount: number;
  lossesCount: number;
  t2HitCount: number;
  t1BookedCount: number;
  slHitCount: number;
  winRatePct: number | null;
  avgClosedReturnPct: number | null;
  retentionDays: number;
}

export interface NewsDeskScanResponse {
  scannedAt: string;
  market: SwingMarket;
  language: ResearchLanguage;
  totalHeadlinesScanned: number;
  matchedStocksEvaluated: number;
  activeStrongBuyCount: number;
  expiredNoEntryCount: number;
  marketNote: string;
  setups: NewsCatalystSetup[];
  liveCalls?: NewsCatalystSetup[];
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
  checkedAt: string;
}
