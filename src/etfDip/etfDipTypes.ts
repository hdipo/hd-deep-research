export type EtfDipStatus =
  | 'WAIT'
  | 'WAIT 9:30 AM'
  | 'BUY READY'
  | 'CAP REACHED'
  | '+5% BREAKOUT'
  | 'RETEST BOOK 50%';

export type EtfEntryAnchorMode = 'last_entry' | 'ath_fixed';

export type EtfMarketWindowState = 'PRE_930' | 'OPEN_POST_930' | 'CLOSED';

export interface EtfMarketWindowInfo {
  state: EtfMarketWindowState;
  label: string;
  detail: string;
  istTimeLabel: string;
  canEnterNow: boolean;
}

export type EtfTradeSide = 'BUY' | 'SELL';

export interface EtfDipConfig {
  baseAmount: number;
  dipIntervalPct: number;
  breakoutPct: number;
  /** 'last_entry' = Fresh Step 1 start + next dip measured from actual last entry price. 'ath_fixed' = fixed ATH ladder. */
  entryAnchorMode: EtfEntryAnchorMode;
  /** Safety cap on max steps per ETF cycle (default 6). */
  maxStepsPerEtf: number;
  /** Safety cap on max deployed capital per ETF cycle in INR (default 125000). */
  maxCapitalPerEtf: number;
  /** Optional partial profit-booking alert when price runs far past ATH without retest (default 15%). */
  trailingRunProfitPct: number;
  /**
   * Compounding tapering multiplier sequence:
   * - Step 1: baseAmount * multipliers[0]
   * - Step k (k >= 2): stepAmount(k-1) * multipliers[min(k-1, len-1)]
   * Default [1.0, 2.0, 1.75, 1.5, 1.25, 1.0] => 5000, 10000, 17500, 26250, 32813, 32813
   */
  multipliers: number[];
}

export interface EtfWatchlistItem {
  ticker: string;
  name: string;
  theme: string;
  /** User-overridden ATH. Null means auto-use real historical high fetched from Yahoo Finance. */
  ath: number | null;
  /** Optional manual fallback price used only when live Yahoo quote fails or user enters override. */
  manualPrice: number | null;
  /** Tracks whether a +5% breakout occurred above this ATH for detecting RETEST BOOK 50%. */
  breakoutSeenAth: number | null;
}

export interface EtfTradeEntry {
  id: string;
  date: string; // YYYY-MM-DD
  ticker: string;
  side: EtfTradeSide;
  step: number | null; // 1..20 for BUY steps, null for SELL/booking
  price: number;
  qty: number;
  notes: string;
  createdAt: string;
}

export interface EtfDipLedgerState {
  version: number;
  config: EtfDipConfig;
  watchlist: EtfWatchlistItem[];
  trades: EtfTradeEntry[];
  updatedAt: string;
}

export interface EtfLiveQuote {
  ticker: string;
  price: number | null;
  previousClose: number | null;
  dayChangePct: number | null;
  fetchedAth: number | null;
  recentHigh30d: number | null;
  currency: string;
  source: 'yahoo' | 'unavailable';
  fetchedAt: string;
  error: string | null;
}

export interface EtfDipApiResponse {
  config: EtfDipConfig;
  watchlist: EtfWatchlistItem[];
  trades: EtfTradeEntry[];
  quotes: Record<string, EtfLiveQuote>;
  updatedAt: string;
  quotesFetchedAt: string;
}

export interface EtfPositionSummary {
  ticker: string;
  unitsHeld: number;
  avgBuyPrice: number;
  deployedCapital: number;
  realizedPnl: number;
  totalBoughtQty: number;
  totalSoldQty: number;
  completedSteps: number;
  completedStepNumbers: number[];
  firstActiveBuyDate: string | null;
  lastActiveBuyDate: string | null;
  lastBuyPrice: number | null;
  daysHeld: number;
  activeCycleTrades: EtfTradeEntry[];
}

export interface EtfSignalRow {
  item: EtfWatchlistItem;
  quote: EtfLiveQuote | null;
  effectivePrice: number | null;
  priceSource: 'live' | 'manual' | 'none';
  effectiveAth: number | null;
  athSource: 'custom' | 'auto' | 'none';
  dropFromAthPct: number | null;
  dropFromAnchorPct: number | null;
  anchorPrice: number | null;
  anchorSource: 'last_entry' | 'ath' | 'none';
  breakoutTargetPrice: number | null;
  distanceToNextStepPct: number | null;
  distanceToBreakoutPct: number | null;
  completedSteps: number;
  completedStepNumbers: number[];
  nextStep: number;
  nextTargetPrice: number | null;
  nextAmount: number;
  suggestedQty: number;
  isCapped: boolean;
  capReason: string | null;
  status: EtfDipStatus;
  rawTriggerHit: boolean;
  position: EtfPositionSummary;
  currentValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  hasBreakoutSeen: boolean;
  trailingRunAlert: boolean;
}

export interface EtfGttLadderRow {
  step: number;
  dropPct: number;
  targetPrice: number;
  multiplier: number;
  buyAmount: number;
  cumulativeCapital: number;
  qty: number;
  newAvgPrice: number;
  status: 'DONE' | 'HIT' | 'PENDING';
}

export interface EtfBasketSummary {
  totalDeployedCapital: number;
  totalCurrentValue: number;
  totalUnrealizedPnl: number;
  totalUnrealizedPnlPct: number;
  totalRealizedPnl: number;
  cashNeededForNextTrigger: number;
}

export const DEFAULT_ETF_DIP_CONFIG: EtfDipConfig = {
  baseAmount: 5000,
  dipIntervalPct: 5,
  breakoutPct: 5,
  entryAnchorMode: 'last_entry',
  maxStepsPerEtf: 6,
  maxCapitalPerEtf: 125000,
  trailingRunProfitPct: 15,
  multipliers: [1.0, 2.0, 1.75, 1.5, 1.25, 1.0],
};

export const DEFAULT_ETF_WATCHLIST: EtfWatchlistItem[] = [
  {
    ticker: 'SELECTIPO.NS',
    name: 'Select IPO ETF',
    theme: 'New-Age IPOs',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
  {
    ticker: 'MODEFENCE.NS',
    name: 'India Defence ETF',
    theme: 'India Defence',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
  {
    ticker: 'PSUBNKBEES.NS',
    name: 'PSU Bank BeES',
    theme: 'PSU Banking',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
  {
    ticker: 'MAFANG.NS',
    name: 'NYSE FANG+ ETF',
    theme: 'US Big Tech / Global Hedge',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
  {
    ticker: 'FINIETF.NS',
    name: 'Financial Services ETF',
    theme: 'Financial Services',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
  {
    ticker: 'SML100CASE.NS',
    name: 'Zerodha Nifty Smallcap 100 ETF',
    theme: 'Nifty Smallcap 100',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
  {
    ticker: 'JUNIORBEES.NS',
    name: 'Nifty Next 50 BeES',
    theme: 'Nifty Next 50',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
  {
    ticker: 'ITBEES.NS',
    name: 'IT BeES',
    theme: 'Information Technology',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
  {
    ticker: 'AUTOBEES.NS',
    name: 'Auto BeES',
    theme: 'Auto Sector',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
  {
    ticker: 'CPSEETF.NS',
    name: 'CPSE ETF',
    theme: 'CPSE / PSU Basket',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
  {
    ticker: 'METALIETF.NS',
    name: 'ICICI Prudential Nifty Metal ETF',
    theme: 'Metal Sector',
    ath: null,
    manualPrice: null,
    breakoutSeenAth: null,
  },
];

export const DEFAULT_ETF_DIP_STATE: EtfDipLedgerState = {
  version: 1,
  config: DEFAULT_ETF_DIP_CONFIG,
  watchlist: DEFAULT_ETF_WATCHLIST,
  trades: [],
  updatedAt: new Date(0).toISOString(),
};
