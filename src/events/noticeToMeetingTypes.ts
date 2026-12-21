export type NoticeToMeetingEventType = 'BONUS_ISSUE' | 'BUYBACK' | 'STOCK_SPLIT';

export type NoticeToMeetingStatus =
  | 'BUY_READY'
  | 'WATCH_ONLY'
  | 'ACTIVE'
  | 'EXIT_TODAY_1515'
  | 'EXITED';

export type NoticePriceSource = 'INTRADAY_TIME' | 'PREV_CLOSE' | 'NOTICE_CLOSE';

export type NoticeToMeetingExitTag =
  | 'SL_HIT_5PCT'
  | 'MEETING_DAY_EXIT_1515'
  | 'WATCH_ONLY_GAP_8PCT'
  | 'SKIP_GAP_EXHAUSTION'
  | null;

export interface NoticeToMeetingItem {
  id: string;
  symbol: string;
  companyName: string;
  exchange: 'NSE' | 'BSE';
  scripCode?: string;
  eventType: NoticeToMeetingEventType;
  eventShortLabel: 'Bonus' | 'Buyback' | 'Split';
  noticeDate: string; // YYYY-MM-DD (IST)
  noticeTimeLabel?: string | null; // Exact exchange notice arrival time in IST (e.g., "01:40 PM IST")
  meetingDate: string; // YYYY-MM-DD (IST)
  effectiveExitDate?: string; // Trading day for 03:15 PM compulsory exit (shifts to prev trading day if meetingDate is weekend/holiday)
  tradingDaysNoticeToMeeting: number; // Strictly >= 2 trading days
  entryDate: string; // Next trading day after noticeDate (09:15 AM IST)
  entryTimeLabel: string; // "09:15 AM IST"
  exitTimeLabel: string; // "03:15 PM IST"
  noticePrice?: number | null; // Exact stock price at notice arrival time (intraday running price / prev close / close)
  noticePriceSource?: NoticePriceSource | null;
  noticeClose: number | null; // Official Session Closing Price (null if market hours today before 3:30 PM close)
  maxEntryLimitPrice: number | null; // Closing Price * 1.08 (+8.0% Max Entry, NSE tick-aligned)
  entryPrice: number | null; // Official 09:15 AM Open on entryDate (Practical Entry Price)
  entryGapPct: number | null; // ((09:15 Open - Closing Price) / Closing Price) * 100
  slPrice: number | null; // 09:15 AM Open * 0.95 (-5.0% hard SL; null when WATCH_ONLY)
  liveLtp: number | null;
  exitPrice: number | null;
  exitDate: string | null;
  exitReasonTag: NoticeToMeetingExitTag;
  status: NoticeToMeetingStatus;
  returnPct: number | null;
  source: 'NSE' | 'BSE' | 'NSE + BSE';
  sourceUrl: string;
  headline: string;
  safetyPassed: boolean;
  safetyBlockReason?: string | null;
  priceBandPct?: number | null;
  closedAtIso?: string | null; // Persisted for 90 calendar days after close/watch-end
  checkedAtIso: string;
}

export interface NoticeToMeetingResponse {
  asOfIstDate: string;
  serverTimeIst: string;
  istMinutesOfDay: number;
  fetchedAtIso: string;
  totalScanned: number;
  excludedTimingCount: number;
  excludedSafetyCount: number;
  retentionDays: number;
  archivedClosedCount: number;
  items: NoticeToMeetingItem[];
  safetyBlockedItems: NoticeToMeetingItem[];
  sourceNote: string;
}
