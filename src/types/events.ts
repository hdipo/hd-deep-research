export type MarketEventCategory =
  | 'DIVIDEND'
  | 'BONUS_SPLIT'
  | 'BUYBACK_RIGHTS'
  | 'BOARD_MEETING'
  | 'RESULTS'
  | 'AGM_OTHER';

export type MarketEventTiming = 'TODAY' | 'UPCOMING' | 'RECENT';

export interface MarketEventItem {
  id: string;
  symbol: string;
  companyName: string;
  scripCode?: string;
  isin?: string;
  series?: string;
  isNifty500: boolean;
  category: MarketEventCategory;
  categoryLabel: string;
  timing: MarketEventTiming;
  eventDateIso: string; // YYYY-MM-DD in IST
  eventDateLabel: string; // e.g. "09 Dec 2026"
  recordDateLabel?: string;
  title: string;
  detail?: string;
  source: string;
  sourceUrl: string;
}

export interface MarketEventsResponse {
  asOfIstDate: string;
  fetchedAtIso: string;
  totalCount: number;
  counts: {
    all: number;
    today: number;
    upcoming: number;
    recent: number;
    nifty500: number;
    dividend: number;
    bonusSplit: number;
    buybackRights: number;
    boardMeeting: number;
    results: number;
    agmOther: number;
  };
  events: MarketEventItem[];
  sourceNote: string;
}
