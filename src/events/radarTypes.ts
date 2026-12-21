import type {
  CorporateEventRecord,
  EvaluatedEventTrade,
  EventV2DecisionJson,
  StrategyConfig,
} from './types';

export type RadarLifecycleStatus = 'WATCHLIST' | 'BOUGHT' | 'EXITED';

export type RadarBucket =
  | 'UPCOMING_BUY'
  | 'PRE_WATCHLIST'
  | 'PENDING_VERIFICATION'
  | 'ACTIVE_HOLDING'
  | 'EXIT_ALERT'
  | 'SKIPPED_TRAP'
  | 'EXITED';

export interface FutureRadarItem {
  id: string;
  record: CorporateEventRecord;
  lifecycle: RadarLifecycleStatus;
  /** False when Board Approved/Intimated but Ex/Record Date is not yet officially declared */
  recordDateConfirmed: boolean;
  /** Filled when user clicks "Mark as Bought" */
  actualBuyPrice?: number;
  actualBuyDate?: string;
  actualQuantity?: number;
  /** Filled when user clicks "Mark as Exited" or auto-archived after Ex/Record Date passes (90-day retention) */
  actualExitPrice?: number;
  actualExitDate?: string;
  autoClosedPastEvent?: boolean;
  realizedNetPnl?: number;
  realizedNetRoiPct?: number;
  realizedCost?: number;
  realizedStcgTax?: number;
  /** Latest synced live NSE/BSE exchange price & intraday daily % movement */
  liveCmp?: number;
  livePrevClose?: number;
  liveDayChangePct?: number;
  liveCmpUpdatedAt?: string;
  /** First IST/ISO timestamp when live CMP hit Target or Stop Loss while BOUGHT */
  targetHitAt?: string;
  slHitAt?: string;
  /** Optional V2 AI Audit JSON result attached after running AI PDF/Filing Audit */
  aiAuditResult?: EventV2DecisionJson;
  aiAuditedAt?: string;
  isSample?: boolean;
  /** Exact ISO date (YYYY-MM-DD) when the stock first passed the filter into BUY / Upcoming list */
  passedDate?: string;
  /** Locked by user clicking "Save to History" on an actionable BUY card */
  savedToHistory?: boolean;
  savedAt?: string;
  savedDate?: string;
  savedEntryPrice?: number;
  savedTargetPrice?: number;
  savedStopLossPrice?: number;
  savedQuantity?: number;
  /** Optional explicit exit reason displayed in Closed / Saved ledger */
  exitReason?: string;
  createdAt: string;
}

export interface ClosedSavedEventLedgerEntry {
  id: string;
  symbol: string;
  stockName: string;
  exchange: 'NSE' | 'BSE';
  eventType: CorporateEventRecord['eventType'];
  recordOrExDate: string;
  tMinus1ExitDate: string;
  status: 'SAVED_ACTIVE' | 'EXITED';
  entryPrice: number;
  entryDate: string;
  quantity: number;
  targetPrice: number;
  stopLossPrice: number;
  exitPrice: number | null;
  exitDate: string | null;
  exitReason: string;
  netPnlInr: number;
  netPnlPct: number;
  latestCmp?: number;
  latestCmpUpdatedAt?: string;
  savedAt: string;
  updatedAt: string;
  /** Embedded radar item snapshot so Details/Rules modal stays permanently inspectable */
  itemSnapshot: FutureRadarItem;
}

export interface EvaluatedRadarItem {
  item: FutureRadarItem;
  evaluated: EvaluatedEventTrade;
  /** Effective buy date (actualBuyDate if bought, else record.buyDate) */
  effectiveBuyDate: string;
  /** Effective T-1 exit date (record.tMinus1ExitDate) */
  effectiveSellDate: string;
  /** Effective entry price (actualBuyPrice if bought, else record.entryPrice) */
  effectiveEntryPrice: number;
  /** Effective qty (actualQuantity if bought, else evaluated.quantity) */
  effectiveQuantity: number;
  /** Effective capital deployed */
  effectiveInvestedAmount: number;
  /** Ideal Buy Price Zone: CMP to CMP * 1.03 (max +3% buffer) */
  idealBuyMinPrice: number;
  idealBuyMaxPrice: number;
  gapUpWarning?: string;
  /** Calendar & Trading days from Buy Date to T-1 Sell Date */
  totalHoldingCalendarDays: number;
  totalHoldingTradingDays: number;
  /** Signed days from today to Buy Date (0 = today, >0 = future, <0 = past) */
  daysUntilBuy: number;
  /** Signed calendar days from today to T-1 Sell Date */
  daysUntilSell: number;
  /** Signed trading days (Mon-Fri) from today to T-1 Sell Date */
  tradingDaysUntilSell: number;
  /** Progress percentage (0-100) for Active Holding countdown bar */
  holdingProgressPct: number;
  /** Countdown labels */
  buyCountdownLabel: string;
  buyCountdownTone: 'today' | 'soon' | 'wait' | 'active' | 'past';
  sellCountdownLabel: string;
  sellCountdownTone: 'alert' | 'soon' | 'normal' | 'overdue';
  isExitAlert: boolean;
  /** Trailing SL hint for active holdings */
  trailingSlNote: string;
  /** Primary bucket classification */
  primaryBucket: RadarBucket;
  /** Expected Net Profit & Net ROI based on target/t-1 plan after 0.45% cost + 20.8% STCG */
  expectedNetPnl: number;
  expectedNetRoiPct: number;
  expectedCostInr: number;
  expectedStcgTaxInr: number;
  /** Deterministic V2 JSON decision matching Section 6 schema */
  v2DecisionJson: EventV2DecisionJson;
}

export interface PersistedFutureRadarStateV3 {
  config: StrategyConfig;
  radarItems: FutureRadarItem[];
  customBacktestRecords: CorporateEventRecord[];
  initializedDefaults: boolean;
}

export interface ParsedBulkImportResult {
  items: FutureRadarItem[];
  skippedLines: number;
  totalLines: number;
}
