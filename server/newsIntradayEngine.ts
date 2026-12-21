import crypto from 'crypto';
import type {
  NewsDayRiskState,
  NewsImpactTag,
  NewsIntradayCall,
  NewsIntradaySide,
  NewsIntradayStatus,
  NewsLedgerMetrics,
  NewsLiquidityTag,
  NewsScoreBreakdown,
  NewsVerifiedCategory,
} from '../src/types.ts';
import {
  getIstClock,
  getMorningNewsWindowUtc,
  getNseTickSize,
  isFnoEligibleSymbol,
  isNseTradingDay,
  NEWS_DESK_CONFIG,
  type NewsDeskQuantConfig,
  resolveNewsTradeDate,
} from './newsDeskConfig.ts';

// ============================================================================
// MASTER SPEC v3.3 — PURE DETERMINISTIC INTRADAY NEWS ENGINE
// Strict 1-session Intraday: 09:20 IST SL-Limit Entry + 1 SL + 1 Target.
// Zero defaults / zero fake values: any missing required data => SKIP.
// ============================================================================

export function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function normalizeNewsSymbol(symbol: string): string {
  return String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '');
}

export function roundTickUp(price: number, tick?: number): number {
  const step = typeof tick === 'number' && Number.isFinite(tick) && tick > 0 ? tick : getNseTickSize(price);
  return r2(Math.ceil(price / step - 1e-9) * step);
}

export function roundTickDown(price: number, tick?: number): number {
  const step = typeof tick === 'number' && Number.isFinite(tick) && tick > 0 ? tick : getNseTickSize(price);
  return r2(Math.floor(price / step + 1e-9) * step);
}

export function buildMorningDocId(tradeDate: string, symbol: string): string {
  return `${tradeDate}_${normalizeNewsSymbol(symbol)}`;
}

export function buildLiveDocId(tradeDate: string, symbol: string): string {
  return `${tradeDate}_${normalizeNewsSymbol(symbol)}_LIVE`;
}

export function buildStoryHash(symbol: string, title: string, category: string): string {
  const normalized = `${normalizeNewsSymbol(symbol)}|${category}|${String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)}`;
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 20);
}

export function computeExpiresAtIso(createdAtIso: string, retentionDays = NEWS_DESK_CONFIG.RETENTION_DAYS): string {
  const ms = Date.parse(createdAtIso);
  const base = Number.isNaN(ms) ? Date.now() : ms;
  return new Date(base + retentionDays * 24 * 60 * 60 * 1000).toISOString();
}

// ============================================================================
// SECTION 2 & 3: PIPELINE STAGE & NEWS WINDOW RESOLUTION (IST)
// ============================================================================

export type PipelineStageV3 =
  | 'NIGHT'
  | 'STAGE1_DRAFT'
  | 'STAGE2_LOCK'
  | 'FALLBACK_0916'
  | 'MARKET_LIVE'
  | 'POST_CLOSE';

export function getPipelineStageAtUtcMs(
  utcMs: number = Date.now(),
  cfg: NewsDeskQuantConfig = NEWS_DESK_CONFIG,
  customHolidays?: ReadonlySet<string>
): {
  stage: PipelineStageV3;
  tradeDate: string;
  isTradingDay: boolean;
  istTimeLabel: string;
  istDateIso: string;
  minutesOfDay: number;
} {
  const ist = getIstClock(utcMs);
  const isTrading = isNseTradingDay(ist.dateIso, customHolidays);
  const tradeDate = resolveNewsTradeDate(utcMs, customHolidays);

  if (!isTrading) {
    return {
      stage: 'NIGHT',
      tradeDate,
      isTradingDay: false,
      istTimeLabel: ist.timeLabel,
      istDateIso: ist.dateIso,
      minutesOfDay: ist.minutesOfDay,
    };
  }

  let stage: PipelineStageV3 = 'NIGHT';
  if (ist.minutesOfDay < cfg.MORNING_NEWS_CUTOFF_MIN) {
    stage = 'NIGHT';
  } else if (ist.minutesOfDay >= cfg.STAGE1_DRAFT_START_MIN && ist.minutesOfDay < cfg.STAGE2_LOCK_START_MIN) {
    // 08:45–09:10 Stage-1 draft shortlist + 09:11–09:19 wait for completed 09:15–09:20 5m candle
    stage = 'STAGE1_DRAFT';
  } else if (ist.minutesOfDay >= cfg.STAGE2_LOCK_START_MIN && ist.minutesOfDay <= cfg.STAGE2_LOCK_END_MIN) {
    // 09:20–09:23 Stage-2 precision SL-Limit static lock
    stage = 'STAGE2_LOCK';
  } else if (ist.minutesOfDay > cfg.STAGE2_LOCK_END_MIN && ist.minutesOfDay <= cfg.CALL_EXPIRE_MIN) {
    stage = 'MARKET_LIVE';
  } else if (ist.minutesOfDay > cfg.CALL_EXPIRE_MIN) {
    stage = 'POST_CLOSE';
  } else {
    stage = 'STAGE1_DRAFT';
  }

  return {
    stage,
    tradeDate,
    isTradingDay: true,
    istTimeLabel: ist.timeLabel,
    istDateIso: ist.dateIso,
    minutesOfDay: ist.minutesOfDay,
  };
}

export function isInsideMorningNewsWindow(
  newsTimeIso: string,
  tradeDate: string,
  customHolidays?: ReadonlySet<string>
): boolean {
  const newsMs = Date.parse(newsTimeIso);
  if (Number.isNaN(newsMs)) return false;
  const win = getMorningNewsWindowUtc(tradeDate, customHolidays);
  return newsMs >= win.startUtcMs && newsMs <= win.endUtcMs;
}

// ============================================================================
// SECTION 4: VERIFIED NEWS CATEGORIES & AUTO-REJECT ENGINE
// ============================================================================

const UNVERIFIED_SOCIAL_RUMOR_RX =
  /\b(whatsapp|telegram|twitter|x\.com|reddit|instagram|rumou?r|unconfirmed|sources say|people familiar|reportedly mulling|buzz suggests|afwah|market chatter|social media|speculation)\b/i;

const AUTO_REJECT_ROUTINE_RX =
  /\b(board meeting|board\s+to\s+meet|meeting date|results date|earnings date|to consider(?:\s+and\s+approve)?\s+(?:the\s+)?(?:unaudited|audited|financial|quarterly|q[1-4]|fy\d+)?\s*results?|trading window|closure of trading window|window closure|agm notice|egm notice|annual general meeting|postal ballot|record date reminder|ex-date reminder|record date intimation|ex-dividend reminder|book closure|routine ncd|working capital loan|working-capital loan|ncd issue|non-convertible debenture|debentures? issue|commercial paper|market wrap|closing bell|opening bell|midday wrap|ahead of market|things that will decide|stocks to watch|stocks in focus|buzzing stocks|top gainers|top losers|analyst meet|investor meet|earnings call|conference call|results preview|incorporation of (?:a )?(?:wholly owned )?subsidiary|draft letter of offer|allotment of esop|grant of esop|newspaper publication|newspaper notices)\b/i;

const VERIFIED_SOURCE_RX =
  /\b(nse|bse|nseindia|bseindia|exchange filing|corporate filing|regulatory filing|official pr|press release|sebi|rbi|usfda|reuters|bloomberg|economic\s*times|economictimes|et\s*(?:pharma|auto|energy\w*|telecom|realty|bfsi|retail|manufacturing|infra|health|legal\w*|now|markets|brandequity|tech|cfo|cio)?\b|business standard|business\s*today|financial express|(?:the\s*hindu\s*)?business\s*line|thehindubusinessline|mint|livemint|money\s*control|cnbc(?:\s*tv\s*18)?|ndtv\s*profit|pti)\b/i;

const RESULTS_RX =
  /\b(q[1-4]|fy\d{2}|quarterly results|financial results|net profit|pat\b|ebitda|revenue|earnings)\b/i;
const ORDER_WIN_RX =
  /\b(order win|(?:wins?|bags?|secures?|awarded|clinches?)[\s\w₹$,.+-]{0,60}(?:order|contract|project|tender|deal|mandate|bid)|contract worth|order worth|order book|letter of award|loa\b|work order|epc order|tender win|project win|mou worth|signed mou|supply agreement|l1 bidder|order cancell?ed|contract terminated|approves?[\s\w₹$,.+-]{0,55}(?:projects?|capex|plant|expansion|investment)|(?:to\s+invest|plans?\s+to\s+invest|invests?|infuses?|pumps?\s+in|commits?|earmarks?)[\s\w₹$,.+-]{0,45}(?:crore|cr\b|billion|million|mn\b|bn\b)|sets?\s+up[\s\w₹$,.+-]{0,45}(?:plant|facility|hospital|factory|unit|capacity)|commissions?[\s\w₹$,.+-]{0,45}(?:plant|project|capacity|mw|gw)|(?:greenfield|brownfield)\s+(?:plant|facility)|joint venture|signs?[\s\w₹$,.+-]{0,45}(?:agreement|deal|mou|pact|contract)|partner(?:s|ed)?\s+(?:with|to)|tie-?up)\b/i;
const MA_DEMERGER_RX =
  /\b(acquires?|acquisition|completes?[\s\w₹$,.+-]{0,30}acquisition|open\s+offer|nclt\s+(?:nod|approval)|merger|demerger|amalgamation|scheme of arrangement|spin-off|buyout|divestment|divests?|hive-off|stake acquisition|stake\s+(?:buy|purchase|sale)|buys?[\s\w₹$,.+-]{0,25}stake|sells?[\s\w₹$,.+-]{0,25}stake|raises?\s+stake|ups?\s+stake|hikes?\s+stake|picks?\s+up[\s\w₹$,.+-]{0,25}stake|pares?\s+stake|trims?\s+stake|exits?\s+stake|offloads?[\s\w₹$,.+-]{0,40}(?:shares?|stake)|qip\b|preferential\s+(?:issue|allotment)|rights\s+issue|fund\s*rais(?:e|ing))\b/i;
const BULK_BLOCK_RX =
  /\b(bulk deal|block deal|(?:gqg|fii|dii|promoter|pe\s+fund|blackrock|vanguard|lic|mutual\s+fund|large\s+holder|institutional)[\s\w,.'-]{0,35}(?:likely\s+)?(?:offloads?|dumps?|pares?|trims?|exits?|sells?|sold|buys?|bought|picks?\s+up)[\s\w₹$,.+-]{0,45}(?:shares?|stake))\b/i;
const REGULATORY_RX =
  /\b(us\s*fda|fda\b|sebi\b|rbi\b|dcgi\b|dgca\b|nclt\b|cci\s+(?:approval|penalty|fine)|govt\b|government|ministry|subsidy|pli\s+scheme|regulatory approval|licence|license|eir received|form 483|import alert|warning letter|oai\b|penalty|tax demand|gst demand|ban\b|inspection clearance|inspection|plant\s+(?:fire|shutdown|closure|halt)|factory\s+fire|raids?\b)\b/i;
const BROKERAGE_GUIDANCE_RX =
  /\b(upgrade[ds]?|downgrade[ds]?|target price raised|target price cut|hikes? target|slashes? target|raises? guidance|cuts? guidance|lowers? guidance|management guidance|fy\d{2} guidance|outlook raised|outlook cut|initiates? coverage)\b/i;
const BUYBACK_RX = /\b(buyback|share buyback)\b/i;
const BONUS_SPLIT_RX = /\b(bonus issue|bonus shares|stock split|sub-division of shares|share split)\b/i;
const DIVIDEND_RX = /\b(dividend)\b/i;

const NEGATIVE_NEWS_RX =
  /\b(miss(?:es|ed)? estimates|below estimates|net loss|posts loss|swings to loss|profit falls|profit drops|profit declines|profit slips|profit slumps|profit plunges|profit tumbles|pat falls|pat drops|pat down|revenue falls|revenue drops|revenue declines|revenue slips|revenue slumps|downgrade[ds]?|cuts? target|slashes? target|cuts? guidance|lowers? guidance|outlook cut|order cancell?ed|contract terminated|usfda warning|warning letter|import alert|form 483|oai\b|sebi ban|sebi penalty|rbi penalty|rbi curb|rbi restriction|cci\s+(?:penalty|fine)|receives?\s+penalty|imposes?\s+penalty|slaps?\s+fine|tax demand|gst demand|plant\s+(?:fire|shutdown|closure|halt)|factory\s+fire|explosion\s+at|ed\s+(?:raid|search|probe)|it\s+raid|cbi\s+probe|suspends?\s+(?:operations|production)|fraud|default|insolvency|promoter sells|promoter sold|fii sells|mf sells|large holder sells|block deal sell|bulk deal sell|offloads?[\s\w₹$,.+-]{0,40}(?:shares?|stake)|dumps?[\s\w₹$,.+-]{0,40}(?:shares?|stake)|pares?\s+stake|trims?\s+stake|cuts?\s+stake|exits?\s+stake|stake\s+sale)\b/i;

const POSITIVE_NEWS_RX =
  /\b(beats? estimates|above estimates|profit jumps|profit rises|profit surges|profit grows|profit soars|profit climbs|profit doubles|profit triples|pat jumps|pat up|pat rises|revenue jumps|revenue rises|revenue surges|revenue grows|order win|(?:wins?|bags?|secures?|awarded|clinches?)[\s\w₹$,.+-]{0,60}(?:order|contract|project|tender|deal|mandate|bid)|letter of award|us\s*fda\s+(?:approval|nod|clearance|eir)|final approval|clears?[\s\w-]{0,25}inspection|(?:nil|zero|no)\s+observations|eir received|gets?[\s\w₹$,.-]{0,35}(?:nod|approval|clearance|subsidy|grant|order|contract|loa|award|nclt)|receives?[\s\w₹$,.-]{0,35}(?:nod|approval|clearance|eir|order|contract|loa|subsidy|grant|award)|approves?[\s\w₹$,.+-]{0,55}(?:projects?|capex|plant|expansion|investment)|(?:to\s+invest|plans?\s+to\s+invest|invests?|infuses?|pumps?\s+in|commits?|earmarks?)[\s\w₹$,.+-]{0,45}(?:crore|cr\b|billion|million|mn\b|bn\b)|sets?\s+up[\s\w₹$,.+-]{0,45}(?:plant|facility|hospital|factory|unit|capacity)|commissions?[\s\w₹$,.+-]{0,45}(?:plant|project|capacity|mw|gw)|signs?[\s\w₹$,.+-]{0,45}(?:agreement|deal|mou|pact|contract)|partner(?:s|ed)?\s+(?:with|to)|tie-?up|joint venture|completes?[\s\w₹$,.+-]{0,30}acquisition|open\s+offer|nclt\s+(?:nod|approval)|upgrade[ds]?|raises? target|hikes? target|raises? guidance|hikes? guidance|buyback|bonus|split|special dividend|bumper dividend|promoter buys|promoter bought|fii buys|mf buys|mutual fund buys|bulk deal buy|block deal buy|raises?\s+stake|ups?\s+stake|hikes?\s+stake|picks?\s+up[\s\w₹$,.+-]{0,25}stake|acquires?|demerger)\b/i;

export interface VerifiedNewsInputV3 {
  symbol: string;
  headline: string;
  summary?: string;
  newsSource: string;
  newsUrl?: string;
  newsTime: string; // ISO string (REQUIRED — never defaulted)
  // Optional structured flags for corporate actions & bulk/block deals
  isDuplicate?: boolean;
  buybackType?: 'TENDER' | 'OPEN_MARKET' | 'UNKNOWN';
  buybackBoardApproved?: boolean;
  buybackPremiumPct?: number | null;
  isBoardApprovalDay?: boolean;
  isSpecialDividend?: boolean;
  dividendYieldPct?: number | null;
  bulkDealRole?: 'PROMOTER_FII_MF_BUY' | 'PROMOTER_LARGE_SELL' | 'MIXED_UNCLEAR' | null;
}

export interface VerifiedNewsClassificationV3 {
  passed: boolean;
  category?: NewsVerifiedCategory;
  side?: NewsIntradaySide;
  rejectReason?: string;
}

export function classifyVerifiedNewsV3(
  input: VerifiedNewsInputV3,
  cfg: NewsDeskQuantConfig = NEWS_DESK_CONFIG
): VerifiedNewsClassificationV3 {
  if (!input.newsTime || Number.isNaN(Date.parse(input.newsTime))) {
    return { passed: false, rejectReason: 'SKIP: Missing or invalid newsTime' };
  }
  if (input.isDuplicate) {
    return { passed: false, rejectReason: 'AUTO-REJECT: Duplicate news already seen earlier' };
  }

  const combined = `${input.headline || ''} ${input.summary || ''}`.trim();
  const sourceText = `${input.newsSource || ''} ${input.newsUrl || ''}`.trim();

  if (!combined) {
    return { passed: false, rejectReason: 'AUTO-REJECT: Empty news headline' };
  }
  if (UNVERIFIED_SOCIAL_RUMOR_RX.test(combined) || UNVERIFIED_SOCIAL_RUMOR_RX.test(sourceText)) {
    return { passed: false, rejectReason: 'AUTO-REJECT: Social media / rumor / unconfirmed source' };
  }
  if (!VERIFIED_SOURCE_RX.test(sourceText)) {
    return {
      passed: false,
      rejectReason: `AUTO-REJECT: Unverified news source (${input.newsSource || 'UNKNOWN'}) — exchange filing / official PR only`,
    };
  }
  if (AUTO_REJECT_ROUTINE_RX.test(combined)) {
    return {
      passed: false,
      rejectReason: 'AUTO-REJECT: Routine intimation / board meeting / trading window / record-date / routine NCD / wrap',
    };
  }

  // Category 4: Bulk / Block deals & major institutional stake sales/buys
  if (BULK_BLOCK_RX.test(combined) || input.bulkDealRole) {
    const role =
      input.bulkDealRole ??
      (/\b(mixed|unclear|both buy and sell|cross deal)\b/i.test(combined)
        ? 'MIXED_UNCLEAR'
        : /\b(promoter|fii|mutual fund|mf\b|dii|gqg|blackrock|vanguard|lic)\b.*\b(buys?|bought|acquires?|picks? up|raises?\s+stake|ups?\s+stake)\b|\b(buys?|bought)\b.*\b(promoter|fii|mutual fund|mf\b)\b/i.test(
              combined
            )
          ? 'PROMOTER_FII_MF_BUY'
          : /\b(promoter|large holder|fii|dii|mutual fund|pe fund|stakeholder|gqg|blackrock|vanguard|institutional)\b.*\b(sells?|sold|offloads?|dumps?|exits?|pares?|trims?)\b/i.test(
                combined
              )
            ? 'PROMOTER_LARGE_SELL'
            : 'MIXED_UNCLEAR');

    if (role === 'PROMOTER_FII_MF_BUY') {
      return { passed: true, category: 'BULK_BLOCK_DEAL', side: 'BUY' };
    }
    if (role === 'PROMOTER_LARGE_SELL') {
      return { passed: true, category: 'BULK_BLOCK_DEAL', side: 'SELL' };
    }
    return {
      passed: false,
      rejectReason: 'AUTO-REJECT: Bulk/Block deal is mixed or unclear buyer/seller',
    };
  }

  // Category 7: Corporate Actions (strict gates!)
  if (BUYBACK_RX.test(combined)) {
    const isTender =
      input.buybackType === 'TENDER' ||
      (/\btender offer\b/i.test(combined) && !/\bopen market\b/i.test(combined));
    const isBoardApproved =
      input.buybackBoardApproved ??
      /\b(board approves?|board approved|approves? buyback|approved buyback)\b/i.test(combined);
    const extractedPrem = (() => {
      const m = combined.match(/(\d+(?:\.\d+)?)\s*%\s*premium/i);
      return m ? Number(m[1]) : null;
    })();
    const premiumPct = input.buybackPremiumPct ?? extractedPrem;

    if (!isTender || !isBoardApproved) {
      return {
        passed: false,
        rejectReason: 'AUTO-REJECT: Buyback must be Board-approved Tender Offer',
      };
    }
    if (typeof premiumPct !== 'number' || !Number.isFinite(premiumPct) || premiumPct < cfg.BUYBACK_MIN_PREMIUM_PCT) {
      return {
        passed: false,
        rejectReason: `AUTO-REJECT: Buyback premium (${premiumPct ?? 'UNKNOWN'}%) < ${cfg.BUYBACK_MIN_PREMIUM_PCT}% minimum`,
      };
    }
    return { passed: true, category: 'CORPORATE_ACTION', side: 'BUY' };
  }

  if (BONUS_SPLIT_RX.test(combined)) {
    if (/\b(record date|ex-date|ex date|reminder|turns ex)\b/i.test(combined)) {
      return { passed: false, rejectReason: 'AUTO-REJECT: Bonus/Split record/ex-date reminder' };
    }
    const approvedToday =
      input.isBoardApprovalDay ??
      /\b(board approves?|board approved|approves? bonus|approves? stock split|approves? split)\b/i.test(
        combined
      );
    if (!approvedToday) {
      return { passed: false, rejectReason: 'AUTO-REJECT: Bonus/Split passes only on Board Approval day' };
    }
    return { passed: true, category: 'CORPORATE_ACTION', side: 'BUY' };
  }

  if (DIVIDEND_RX.test(combined)) {
    const isSpecial =
      input.isSpecialDividend ?? /\b(special dividend|bumper dividend|jumbo dividend)\b/i.test(combined);
    const extractedYield = (() => {
      const m = combined.match(/(\d+(?:\.\d+)?)\s*%\s*(?:dividend\s+)?yield/i);
      return m ? Number(m[1]) : null;
    })();
    const yieldPct = input.dividendYieldPct ?? extractedYield;
    if (!isSpecial) {
      return { passed: false, rejectReason: 'AUTO-REJECT: Routine dividend (Special/Bumper >= 3% yield only)' };
    }
    if (typeof yieldPct !== 'number' || !Number.isFinite(yieldPct) || yieldPct < cfg.SPECIAL_DIVIDEND_MIN_YIELD_PCT) {
      return {
        passed: false,
        rejectReason: `AUTO-REJECT: Special dividend yield (${yieldPct ?? 'UNKNOWN'}%) < ${cfg.SPECIAL_DIVIDEND_MIN_YIELD_PCT}% minimum`,
      };
    }
    return { passed: true, category: 'CORPORATE_ACTION', side: 'BUY' };
  }

  // Determine direction for Categories 1, 2, 3, 5, 6
  const isRegulatoryReliefPos =
    /\b(lifts?\s+(?:sebi\s+|rbi\s+|trading\s+)?ban|revokes?\s+ban|quashes?\s+(?:penalty|fine|demand)|sets?\s+aside\s+(?:penalty|fine|order)|drops?\s+(?:penalty|charges)|withdraws?\s+warning|clears?\s+(?:charges|allegations)|swings?\s+to\s+(?:net\s+)?profit)\b/i.test(
      combined
    );
  const hasNeg = !isRegulatoryReliefPos && NEGATIVE_NEWS_RX.test(combined);
  const hasPos = isRegulatoryReliefPos || POSITIVE_NEWS_RX.test(combined);
  if (hasNeg && hasPos) {
    return { passed: false, rejectReason: 'AUTO-REJECT: Mixed/unclear sentiment' };
  }
  const side: NewsIntradaySide | null = hasNeg ? 'SELL' : hasPos ? 'BUY' : null;
  if (!side) {
    return { passed: false, rejectReason: 'AUTO-REJECT: Unclear directional bias (no clear beat/miss/catalyst)' };
  }

  if (REGULATORY_RX.test(combined)) {
    return { passed: true, category: 'REGULATORY', side };
  }
  if (ORDER_WIN_RX.test(combined)) {
    return { passed: true, category: 'ORDER_WIN', side };
  }
  if (MA_DEMERGER_RX.test(combined)) {
    return { passed: true, category: 'MA_DEMERGER', side };
  }
  if (RESULTS_RX.test(combined)) {
    return { passed: true, category: 'RESULTS', side };
  }
  if (BROKERAGE_GUIDANCE_RX.test(combined)) {
    return { passed: true, category: 'BROKERAGE_GUIDANCE', side };
  }

  return { passed: false, rejectReason: 'AUTO-REJECT: Does not match any of the 7 verified categories' };
}

// ============================================================================
// SECTION 5: 0–10 SCORING & SIDE ELIGIBILITY (SELL = STRICTLY F&O ONLY)
// ============================================================================

export function scoreVerifiedNewsV3(params: {
  freshness: number; // 0 - 2.5
  surprise: number; // 0 - 2.5
  earningsImpact: number; // 0 - 3.0
  sectorTailwind: number; // -0.5 to +1.5 (0.0 neutral default)
  config?: NewsDeskQuantConfig;
}): { passed: boolean; breakdown: NewsScoreBreakdown; rejectReason?: string } {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const freshness = r2(Math.max(0, Math.min(cfg.SCORE_MAX_FRESHNESS, params.freshness)));
  const surprise = r2(Math.max(0, Math.min(cfg.SCORE_MAX_SURPRISE, params.surprise)));
  const earningsImpact = r2(Math.max(0, Math.min(cfg.SCORE_MAX_EARNINGS_IMPACT, params.earningsImpact)));
  const sectorTailwind = r2(
    Math.max(cfg.SCORE_MIN_SECTOR_TAILWIND, Math.min(cfg.SCORE_MAX_SECTOR_TAILWIND, params.sectorTailwind))
  );
  const total = r2(Math.max(0, Math.min(10, freshness + surprise + earningsImpact + sectorTailwind)));

  const breakdown: NewsScoreBreakdown = {
    freshness,
    surprise,
    earningsImpact,
    sectorTailwind,
    total,
  };

  if (total < cfg.MIN_NEWS_SCORE) {
    return {
      passed: false,
      breakdown,
      rejectReason: `SKIP: News score ${total.toFixed(1)} < ${cfg.MIN_NEWS_SCORE.toFixed(1)} minimum`,
    };
  }
  return { passed: true, breakdown };
}

export function validateSideEligibilityV3(
  symbol: string,
  side: NewsIntradaySide
): { passed: boolean; rejectReason?: string } {
  if (side === 'BUY') return { passed: true };
  if (!isFnoEligibleSymbol(symbol)) {
    return {
      passed: false,
      rejectReason: `SKIP: SELL blocked on cash-only stock ${normalizeNewsSymbol(symbol)} (strictly F&O stocks only)`,
    };
  }
  return { passed: true };
}

// ============================================================================
// SECTION 6: SAFETY & PRICED-IN GUARDS (STRICT NO-DEFAULT DATA RULE)
// ============================================================================

export interface GuardCheckInputV3 {
  symbol: string;
  side: NewsIntradaySide;
  score: number;
  newsTime: string | null | undefined;
  atr14: number | null | undefined;
  preOpenPrice: number | null | undefined; // or 09:15 open / confirmed reference price
  prevClose: number | null | undefined;
  tenDayAgoClose: number | null | undefined;
  preNewsClose?: number | null;
  dailyTurnoverCr: number | null | undefined;
  niftyGapPct: number | null | undefined;
  indiaVix: number | null | undefined;
  isAsmGsm?: boolean;
  isT2t?: boolean;
  isCircuitLocked?: boolean;
  priceBandPct?: number | null; // NSE daily circuit band % (5, 10, 20)
  surveillanceStale?: boolean; // True when NSE ASM/GSM endpoint failed and cache is missing/stale
  dayHigh?: number | null;
  dayLow?: number | null;
  first5mOpen?: number | null;
  first5mHigh?: number | null;
  first5mLow?: number | null;
  first5mClose?: number | null;
  config?: NewsDeskQuantConfig;
}

export interface GuardCheckResultV3 {
  passed: boolean;
  rejectReason?: string;
  impactTag?: NewsImpactTag;
  liquidityTag?: NewsLiquidityTag;
  qtyMultiplier: number;
  costR?: number;
  surveillanceStale?: boolean;
  atrPct?: number;
  preOpenGapPct?: number;
  tenDayMoveAtr?: number;
}

function isPositiveFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function evaluateSafetyAndPricedInGuardsV3(input: GuardCheckInputV3): GuardCheckResultV3 {
  const cfg = input.config ?? NEWS_DESK_CONFIG;

  // GLOBAL RULE: Any required data missing => SKIP (zero defaults / zero fake values)
  if (!input.newsTime || Number.isNaN(Date.parse(input.newsTime))) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Missing required newsTime' };
  }
  if (!isPositiveFinite(input.atr14)) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Missing required ATR14' };
  }
  if (!isPositiveFinite(input.preOpenPrice)) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Missing required pre-open price' };
  }
  if (!isPositiveFinite(input.prevClose)) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Missing required prevClose' };
  }
  if (!isPositiveFinite(input.dailyTurnoverCr)) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Missing required daily turnover' };
  }
  if (!isFiniteNum(input.niftyGapPct)) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Missing required Nifty gap %' };
  }
  if (!isPositiveFinite(input.indiaVix)) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Missing required India VIX' };
  }
  if (!isPositiveFinite(input.tenDayAgoClose)) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Missing required 10-day reference close' };
  }

  // Side eligibility (SELL strictly F&O only)
  const sideCheck = validateSideEligibilityV3(input.symbol, input.side);
  if (!sideCheck.passed) {
    return { passed: false, qtyMultiplier: 0, rejectReason: sideCheck.rejectReason };
  }

  // Score minimum check
  if (input.score < cfg.MIN_NEWS_SCORE) {
    return {
      passed: false,
      qtyMultiplier: 0,
      rejectReason: `SKIP: Score ${input.score.toFixed(1)} < ${cfg.MIN_NEWS_SCORE}`,
    };
  }

  // Market Regime Guard
  let qtyMultiplier = 1.0;
  if (input.side === 'BUY') {
    if (input.niftyGapPct < cfg.MARKET_FILTER_MIN_NIFTY_GAP_PCT) {
      return {
        passed: false,
        qtyMultiplier: 0,
        rejectReason: `SKIP: Market Regime Guard — Nifty gap ${r2(input.niftyGapPct)}% < ${cfg.MARKET_FILTER_MIN_NIFTY_GAP_PCT}% (BUY blocked)`,
      };
    }
    if (input.indiaVix > cfg.MARKET_FILTER_MAX_INDIA_VIX) {
      return {
        passed: false,
        qtyMultiplier: 0,
        rejectReason: `SKIP: Market Regime Guard — India VIX ${r2(input.indiaVix)} > ${cfg.MARKET_FILTER_MAX_INDIA_VIX} (BUY blocked)`,
      };
    }
  } else if (input.niftyGapPct > cfg.MARKET_FILTER_NIFTY_GAP_UP_PCT) {
    qtyMultiplier *= 0.5;
  }

  // ASM/GSM, T2T, Circuit-locked (including 5% / 10% band & flat-OHLC detection)
  if (input.isAsmGsm) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Stock under ASM/GSM surveillance' };
  }
  if (input.isT2t) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Stock in T2T segment' };
  }

  const moveCandidates = [
    input.preOpenPrice,
    input.first5mHigh,
    input.first5mLow,
    input.first5mClose,
    input.dayHigh,
    input.dayLow,
  ].filter(isPositiveFinite);
  const maxAbsMovePct = moveCandidates.reduce((mx, px) => {
    const pct = Math.abs(((px - input.prevClose!) / input.prevClose!) * 100);
    return Math.max(mx, pct);
  }, 0);

  const flatDayOhlcCircuit =
    isPositiveFinite(input.dayHigh) &&
    isPositiveFinite(input.dayLow) &&
    Math.abs(input.dayHigh - input.dayLow) <= 0.01 &&
    maxAbsMovePct >= cfg.CIRCUIT_LOCK_MIN_MOVE_PCT;
  const flat5mOhlcCircuit =
    isPositiveFinite(input.first5mHigh) &&
    isPositiveFinite(input.first5mLow) &&
    Math.abs(input.first5mHigh - input.first5mLow) <= 0.01 &&
    maxAbsMovePct >= cfg.CIRCUIT_LOCK_MIN_MOVE_PCT;
  const bandCircuitHit =
    isPositiveFinite(input.priceBandPct) &&
    ((input.priceBandPct <= 5 && maxAbsMovePct >= cfg.CIRCUIT_LOCK_MIN_MOVE_PCT) ||
      (input.priceBandPct <= 10 && maxAbsMovePct >= cfg.CIRCUIT_LOCK_10PCT_BAND_MIN_MOVE_PCT) ||
      (input.priceBandPct <= 20 && maxAbsMovePct >= 19.8));

  if (input.isCircuitLocked || flatDayOhlcCircuit || flat5mOhlcCircuit || bandCircuitHit) {
    return {
      passed: false,
      qtyMultiplier: 0,
      rejectReason: `SKIP: Stock is circuit-locked (move ${r2(maxAbsMovePct)}%${isPositiveFinite(input.priceBandPct) ? `, ${input.priceBandPct}% band` : ''})`,
    };
  }

  // Liquidity check (v3.3): < 25 Cr SKIP, 25–75 Cr LOW LIQUIDITY (0.5x qty, 0.20R cost), >= 75 Cr LIQUID (0.12R cost)
  if (input.dailyTurnoverCr < cfg.MIN_TURNOVER_SKIP_CR) {
    return {
      passed: false,
      qtyMultiplier: 0,
      rejectReason: `SKIP: Daily turnover ₹${r2(input.dailyTurnoverCr)} Cr < ₹${cfg.MIN_TURNOVER_SKIP_CR} Cr minimum`,
    };
  }
  const liquidityTag: NewsLiquidityTag =
    input.dailyTurnoverCr < cfg.MIN_DAILY_TURNOVER_CR ? 'LOW LIQUIDITY' : 'LIQUID';
  const costR =
    liquidityTag === 'LOW LIQUIDITY' ? cfg.COST_R_LOW_LIQUIDITY : cfg.COST_R_LIQUID;
  if (liquidityTag === 'LOW LIQUIDITY') {
    qtyMultiplier *= 0.5;
  }

  // Surveillance endpoint stale fallback: cap position size at 0.5x and flag SURVEILLANCE_STALE
  const surveillanceStale = Boolean(input.surveillanceStale);
  if (surveillanceStale) {
    qtyMultiplier = Math.min(qtyMultiplier, 0.5);
  }

  // ATR% & PreOpenGap%
  const atrPct = r2((input.atr14 / input.prevClose) * 100);
  const preOpenGapPct = r2(((input.preOpenPrice - input.prevClose) / input.prevClose) * 100);

  // PRICED_IN if abs(PreOpenGap%) >= 1.2 x ATR%
  if (Math.abs(preOpenGapPct) >= cfg.PRICED_IN_GAP_ATR_MULT * atrPct) {
    return {
      passed: false,
      qtyMultiplier: 0,
      atrPct,
      preOpenGapPct,
      rejectReason: `PRICED_IN: |PreOpenGap ${preOpenGapPct}%| >= ${cfg.PRICED_IN_GAP_ATR_MULT}×ATR% (${r2(cfg.PRICED_IN_GAP_ATR_MULT * atrPct)}%)`,
    };
  }

  // NEWS_IGNORED: BUY gap <= -1.0% or SELL gap >= +1.0%
  if (input.side === 'BUY' && preOpenGapPct <= cfg.NEWS_IGNORED_DROP_PCT) {
    return {
      passed: false,
      qtyMultiplier: 0,
      atrPct,
      preOpenGapPct,
      rejectReason: `NEWS_IGNORED: BUY news but PreOpenGap ${preOpenGapPct}% <= ${cfg.NEWS_IGNORED_DROP_PCT}%`,
    };
  }
  if (input.side === 'SELL' && preOpenGapPct >= Math.abs(cfg.NEWS_IGNORED_DROP_PCT)) {
    return {
      passed: false,
      qtyMultiplier: 0,
      atrPct,
      preOpenGapPct,
      rejectReason: `NEWS_IGNORED: SELL news but PreOpenGap +${preOpenGapPct}% >= +${Math.abs(cfg.NEWS_IGNORED_DROP_PCT)}%`,
    };
  }

  // 10-DAY IMPACT GUARD (in news direction)
  const tenDayDirMove =
    input.side === 'BUY'
      ? input.prevClose - input.tenDayAgoClose
      : input.tenDayAgoClose - input.prevClose;
  const tenDayMoveAtr = r2(tenDayDirMove / input.atr14);

  // SELL bounce risk: already dropped >= 2x ATR
  if (input.side === 'SELL' && tenDayMoveAtr >= cfg.SELL_ALREADY_DROPPED_MAX_ATR) {
    return {
      passed: false,
      qtyMultiplier: 0,
      atrPct,
      preOpenGapPct,
      tenDayMoveAtr,
      rejectReason: `SKIP: SELL bounce risk — stock already dropped ${tenDayMoveAtr}×ATR (>= ${cfg.SELL_ALREADY_DROPPED_MAX_ATR}×ATR)`,
    };
  }

  let impactTag: NewsImpactTag = 'IMPACT_LEFT';
  if (tenDayMoveAtr > cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR) {
    return {
      passed: false,
      qtyMultiplier: 0,
      atrPct,
      preOpenGapPct,
      tenDayMoveAtr,
      rejectReason: `PRICED_IN: 10-day move ${tenDayMoveAtr}×ATR > ${cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR}×ATR`,
    };
  }
  if (tenDayMoveAtr >= cfg.TEN_DAY_IMPACT_LEFT_MAX_ATR) {
    if (input.score < cfg.PARTLY_PRICED_MIN_SCORE) {
      return {
        passed: false,
        qtyMultiplier: 0,
        atrPct,
        preOpenGapPct,
        tenDayMoveAtr,
        rejectReason: `PRICED_IN: PARTLY_PRICED (${tenDayMoveAtr}×ATR) requires score >= ${cfg.PARTLY_PRICED_MIN_SCORE} (got ${input.score.toFixed(1)})`,
      };
    }
    impactTag = 'PARTLY_PRICED';
    qtyMultiplier *= 0.5;
  }

  // Post-news move: prevClose vs preNewsClose > 0.6x ATR in news direction => PRICED_IN skip
  if (isPositiveFinite(input.preNewsClose)) {
    const postNewsDirMove =
      input.side === 'BUY'
        ? input.prevClose - input.preNewsClose
        : input.preNewsClose - input.prevClose;
    if (postNewsDirMove > cfg.POST_NEWS_MOVE_MAX_ATR * input.atr14) {
      return {
        passed: false,
        qtyMultiplier: 0,
        atrPct,
        preOpenGapPct,
        tenDayMoveAtr,
        rejectReason: `PRICED_IN: Post-news move ${r2(postNewsDirMove / input.atr14)}×ATR > ${cfg.POST_NEWS_MOVE_MAX_ATR}×ATR`,
      };
    }
  }

  return {
    passed: true,
    impactTag,
    liquidityTag,
    qtyMultiplier: r2(qtyMultiplier),
    costR,
    surveillanceStale,
    atrPct,
    preOpenGapPct,
    tenDayMoveAtr,
  };
}

// ============================================================================
// SECTION 7 (v3.3): 09:20 IST SL-LIMIT LEVELS & MATH
// 1 SL-Limit Trigger + Limit + 1 SL + 1 Target (100% exit), NSE Tiered Ticks,
// 5m Exhaustion Guard, Path-Clear Cap, Dual R:R Gate (>=1.50 trigger & >=1.40 limit)
// ============================================================================

export interface MorningLevelsResultV3 {
  passed: boolean;
  entry?: number; // SL-Limit triggerPrice
  entryMin?: number; // BUY: triggerPrice | SELL: limitPrice
  entryMax?: number; // BUY: limitPrice   | SELL: triggerPrice
  sl?: number;
  target?: number;
  risk?: number;
  rr?: number; // R:R from triggerPrice (>= 1.50)
  limitRr?: number; // Realized R:R from worst-case limitPrice (>= 1.40)
  pathClearAdjusted?: boolean;
  rejectReason?: string;
}

export function computeMorningIntradayLevelsV3(params: {
  side: NewsIntradaySide;
  preOpenPrice: number | null | undefined;
  atr14: number | null | undefined;
  first5mOpen?: number | null;
  first5mHigh?: number | null;
  first5mLow?: number | null;
  first5mClose?: number | null;
  prevDayHigh?: number | null;
  prevDayLow?: number | null;
  config?: NewsDeskQuantConfig;
}): MorningLevelsResultV3 {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const has5mCandle =
    isPositiveFinite(params.first5mHigh) &&
    isPositiveFinite(params.first5mLow) &&
    params.first5mHigh >= params.first5mLow;

  if (!isPositiveFinite(params.atr14) || (!has5mCandle && !isPositiveFinite(params.preOpenPrice))) {
    return {
      passed: false,
      rejectReason: 'SKIP: Missing completed 09:15–09:20 5m candle / reference price or ATR14',
    };
  }

  const atr = params.atr14;

  // 1) 09:15–09:20 5m Exhaustion Guard (v3.3)
  if (has5mCandle) {
    const candleRange = r2(params.first5mHigh! - params.first5mLow!);
    if (candleRange > cfg.FIRST_5M_EXHAUSTION_MAX_ATR_MULT * atr + 1e-9) {
      return {
        passed: false,
        rejectReason: `SKIP: 5m Exhaustion — 09:15–09:20 range ₹${candleRange} > ${cfg.FIRST_5M_EXHAUSTION_MAX_ATR_MULT}×ATR14 (₹${r2(cfg.FIRST_5M_EXHAUSTION_MAX_ATR_MULT * atr)})`,
      };
    }
    if (isPositiveFinite(params.first5mOpen) && isPositiveFinite(params.first5mClose)) {
      const oppThreshold = cfg.FIRST_5M_OPPOSITE_CLOSE_ATR_MULT * atr;
      if (params.side === 'BUY' && params.first5mClose < params.first5mOpen - oppThreshold) {
        return {
          passed: false,
          rejectReason: `SKIP: 5m Exhaustion — BUY 5m candle closed strongly opposite (close ₹${params.first5mClose} < open ₹${params.first5mOpen} - ${cfg.FIRST_5M_OPPOSITE_CLOSE_ATR_MULT}×ATR14)`,
        };
      }
      if (params.side === 'SELL' && params.first5mClose > params.first5mOpen + oppThreshold) {
        return {
          passed: false,
          rejectReason: `SKIP: 5m Exhaustion — SELL 5m candle closed strongly opposite (close ₹${params.first5mClose} > open ₹${params.first5mOpen} + ${cfg.FIRST_5M_OPPOSITE_CLOSE_ATR_MULT}×ATR14)`,
        };
      }
    }
  }

  // 2) SL-Limit Trigger & Limit Price (using NSE Cash Tiered Tick Size)
  let triggerPrice: number;
  let limitPrice: number;
  if (has5mCandle) {
    if (params.side === 'BUY') {
      const highTick = getNseTickSize(params.first5mHigh!);
      triggerPrice = roundTickUp(params.first5mHigh! + highTick);
      limitPrice = roundTickUp(triggerPrice + cfg.SL_LIMIT_BUFFER_ATR_MULT * atr);
    } else {
      const lowTick = getNseTickSize(params.first5mLow!);
      triggerPrice = roundTickDown(params.first5mLow! - lowTick);
      limitPrice = roundTickDown(triggerPrice - cfg.SL_LIMIT_BUFFER_ATR_MULT * atr);
    }
  } else {
    const ref = params.preOpenPrice!;
    if (params.side === 'BUY') {
      triggerPrice = roundTickUp(ref + cfg.ENTRY_ATR_OFFSET_MULT * atr);
      limitPrice = roundTickUp(triggerPrice + cfg.SL_LIMIT_BUFFER_ATR_MULT * atr);
    } else {
      triggerPrice = roundTickDown(ref - cfg.ENTRY_ATR_OFFSET_MULT * atr);
      limitPrice = roundTickDown(triggerPrice - cfg.SL_LIMIT_BUFFER_ATR_MULT * atr);
    }
  }

  const entry = triggerPrice;
  const entryMin = params.side === 'BUY' ? triggerPrice : limitPrice;
  const entryMax = params.side === 'BUY' ? limitPrice : triggerPrice;

  // 3) Risk & Stop Loss: risk = clamp(0.5 * atr14, triggerPrice * 0.01, triggerPrice * 0.025)
  const clampedRiskRaw = Math.max(
    triggerPrice * cfg.RISK_MIN_PRICE_PCT,
    Math.min(triggerPrice * cfg.RISK_MAX_PRICE_PCT, cfg.RISK_BASE_ATR_MULT * atr)
  );

  const sl =
    params.side === 'BUY'
      ? roundTickDown(triggerPrice - clampedRiskRaw)
      : roundTickUp(triggerPrice + clampedRiskRaw);

  const risk = r2(Math.abs(triggerPrice - sl));
  if (risk <= 0) {
    return { passed: false, rejectReason: 'SKIP: Computed risk <= 0' };
  }

  // 4) Target (100% single exit = 1.6 × risk from triggerPrice)
  let target =
    params.side === 'BUY'
      ? roundTickDown(triggerPrice + cfg.TARGET_RISK_MULT * risk)
      : roundTickUp(triggerPrice - cfg.TARGET_RISK_MULT * risk);

  // 5) PATH-CLEAR CHECK: Prev-day High (BUY) or Prev-day Low (SELL) strictly between Entry and Target
  let pathClearAdjusted = false;
  if (
    params.side === 'BUY' &&
    isPositiveFinite(params.prevDayHigh) &&
    params.prevDayHigh > triggerPrice &&
    params.prevDayHigh < target
  ) {
    const pdhTick = getNseTickSize(params.prevDayHigh);
    target = roundTickDown(params.prevDayHigh - pdhTick);
    pathClearAdjusted = true;
  } else if (
    params.side === 'SELL' &&
    isPositiveFinite(params.prevDayLow) &&
    params.prevDayLow < triggerPrice &&
    params.prevDayLow > target
  ) {
    const pdlTick = getNseTickSize(params.prevDayLow);
    target = roundTickUp(params.prevDayLow + pdlTick);
    pathClearAdjusted = true;
  }

  // Strict price hierarchy check
  const hierarchyValid =
    params.side === 'BUY'
      ? sl > 0 && sl < triggerPrice && triggerPrice <= limitPrice && limitPrice < target
      : target > 0 && target < limitPrice && limitPrice <= triggerPrice && triggerPrice < sl;
  if (!hierarchyValid) {
    return {
      passed: false,
      rejectReason: `SKIP: Invalid price hierarchy (SL=${sl}, Trigger=${triggerPrice}, Limit=${limitPrice}, Target=${target})`,
    };
  }

  // 6) Dual Real R:R Gate: >= 1.50 from triggerPrice AND >= 1.40 from worst-case limitPrice (in R units)
  const rr = r2(Math.abs(target - triggerPrice) / risk);
  const limitReward = r2(params.side === 'BUY' ? target - limitPrice : limitPrice - target);
  const limitRr = risk > 0 ? r2(limitReward / risk) : 0;

  if (rr < cfg.MIN_REAL_RR) {
    return {
      passed: false,
      entry,
      entryMin,
      entryMax,
      sl,
      target,
      risk,
      rr,
      limitRr,
      pathClearAdjusted,
      rejectReason: `SKIP: Real R:R ${rr.toFixed(2)} < ${cfg.MIN_REAL_RR.toFixed(2)} minimum${pathClearAdjusted ? ' after prev-day path-clear cap' : ''}`,
    };
  }
  if (limitRr < cfg.MIN_LIMIT_REAL_RR) {
    return {
      passed: false,
      entry,
      entryMin,
      entryMax,
      sl,
      target,
      risk,
      rr,
      limitRr,
      pathClearAdjusted,
      rejectReason: `SKIP: Worst-case Limit fill R:R ${limitRr.toFixed(2)} < ${cfg.MIN_LIMIT_REAL_RR.toFixed(2)} minimum${pathClearAdjusted ? ' after prev-day path-clear cap' : ''}`,
    };
  }

  return { passed: true, entry, entryMin, entryMax, sl, target, risk, rr, limitRr, pathClearAdjusted };
}

export function computeQtyGuideV3(params: {
  capital: number;
  riskPct?: number;
  riskPerShare: number;
  qtyMultiplier?: number;
  config?: NewsDeskQuantConfig;
}): number {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  if (!isPositiveFinite(params.capital) || !isPositiveFinite(params.riskPerShare)) return 0;
  const rawPct = typeof params.riskPct === 'number' && Number.isFinite(params.riskPct)
    ? params.riskPct
    : cfg.DEFAULT_RISK_PCT;
  const safePct = Math.max(0.05, Math.min(cfg.MAX_RISK_PCT, rawPct));
  const mult = typeof params.qtyMultiplier === 'number' && Number.isFinite(params.qtyMultiplier)
    ? Math.max(0, Math.min(1, params.qtyMultiplier))
    : 1;
  return Math.max(0, Math.floor(((params.capital * (safePct / 100)) / params.riskPerShare) * mult));
}

// ============================================================================
// SECTION 9: RANKING SCORE
// ============================================================================

export function computeRankScoreV3(params: {
  newsScore: number;
  volumeSurgeRatio: number | null | undefined;
  side: NewsIntradaySide;
  preOpenGapPct: number;
  realRR: number;
  // Optional Smart News Reaction signals (backward compatible)
  sourceConfirmCount?: number;
  aiConvictionScore?: number;
  aiReactionLabel?: 'STRONG_FOLLOW_THROUGH' | 'MODERATE_MOVE' | 'LIKELY_PRICED_IN' | 'FADE_RISK';
  trendAligned?: boolean;
  ret5dPct?: number | null;
}): number {
  const volPart =
    typeof params.volumeSurgeRatio === 'number' && Number.isFinite(params.volumeSurgeRatio)
      ? Math.min(Math.max(params.volumeSurgeRatio, 0), 3)
      : 0;
  const gapAlignmentBonus =
    (params.side === 'BUY' && params.preOpenGapPct > 0) ||
    (params.side === 'SELL' && params.preOpenGapPct < 0)
      ? 1
      : 0;

  // Multi-source confirmation bonus: +0.6 per extra trusted outlet reporting the same stock (cap +1.8)
  const sourceConfirmBonus =
    typeof params.sourceConfirmCount === 'number' && params.sourceConfirmCount > 1
      ? Math.min(1.8, (params.sourceConfirmCount - 1) * 0.6)
      : 0;

  // AI reaction prediction & conviction bonus
  const aiReactionBonus =
    params.aiReactionLabel === 'STRONG_FOLLOW_THROUGH'
      ? 1.2
      : params.aiReactionLabel === 'MODERATE_MOVE'
        ? 0.3
        : params.aiReactionLabel === 'LIKELY_PRICED_IN' || params.aiReactionLabel === 'FADE_RISK'
          ? -2.0
          : 0;
  const aiConvictionBonus =
    typeof params.aiConvictionScore === 'number' && Number.isFinite(params.aiConvictionScore)
      ? (Math.max(1, Math.min(10, params.aiConvictionScore)) - 6) * 0.45
      : 0;

  // Daily trend alignment bonus (EMA20/EMA50 aligned with news side follows through better)
  const trendBonus =
    params.trendAligned === true ? 1.0 : params.trendAligned === false ? -0.6 : 0;

  // Healthy 5-day momentum check (rewards aligned mild build-up, penalizes >8% overextension)
  let momentumBonus = 0;
  if (typeof params.ret5dPct === 'number' && Number.isFinite(params.ret5dPct)) {
    const directional5d = params.side === 'BUY' ? params.ret5dPct : -params.ret5dPct;
    if (directional5d >= 0 && directional5d <= 5) {
      momentumBonus = 0.4;
    } else if (directional5d > 8) {
      momentumBonus = -0.5;
    }
  }

  return r2(
    params.newsScore +
      volPart +
      gapAlignmentBonus +
      params.realRR +
      sourceConfirmBonus +
      aiReactionBonus +
      aiConvictionBonus +
      trendBonus +
      momentumBonus
  );
}

// ============================================================================
// SECTION 11: LIVE NEWS LEVELS & CROSS-TAB DUPLICATE GUARD
// ============================================================================

export function isBlockedByMorningCrossTabGuard(
  symbol: string,
  morningCalls: ReadonlyArray<Pick<NewsIntradayCall, 'symbol' | 'status' | 'source'>>
): boolean {
  const target = normalizeNewsSymbol(symbol);
  return morningCalls.some(
    (c) => c.source === 'MORNING' && normalizeNewsSymbol(c.symbol) === target
  );
}

export interface LiveLevelsResultV3 {
  passed: boolean;
  missedMove?: boolean;
  entry?: number;
  sl?: number;
  target?: number;
  risk?: number;
  rr?: number;
  rejectReason?: string;
}

export function computeLiveNewsLevelsV3(params: {
  side: NewsIntradaySide;
  first5mHigh: number | null | undefined;
  first5mLow: number | null | undefined;
  atr14: number | null | undefined;
  ltp: number | null | undefined;
  prevDayHigh?: number | null;
  prevDayLow?: number | null;
  config?: NewsDeskQuantConfig;
}): LiveLevelsResultV3 {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  if (
    !isPositiveFinite(params.first5mHigh) ||
    !isPositiveFinite(params.first5mLow) ||
    !isPositiveFinite(params.atr14) ||
    !isPositiveFinite(params.ltp)
  ) {
    return { passed: false, rejectReason: 'SKIP: Missing first 5m candle, ATR14, or LTP for Live News levels' };
  }

  const atr = params.atr14;
  const entry =
    params.side === 'BUY'
      ? roundTickUp(params.first5mHigh)
      : roundTickDown(params.first5mLow);

  const rawSlFromCandle =
    params.side === 'BUY'
      ? params.first5mLow - cfg.LIVE_SL_ATR_OFFSET_MULT * atr
      : params.first5mHigh + cfg.LIVE_SL_ATR_OFFSET_MULT * atr;

  const rawRisk = Math.abs(entry - rawSlFromCandle);
  const clampedRisk = Math.max(
    cfg.RISK_MIN_ATR_MULT * atr,
    Math.min(cfg.RISK_MAX_ATR_MULT * atr, rawRisk)
  );

  const sl =
    params.side === 'BUY'
      ? roundTickDown(entry - clampedRisk)
      : roundTickUp(entry + clampedRisk);

  const risk = r2(Math.abs(entry - sl));
  if (risk <= 0) {
    return { passed: false, rejectReason: 'SKIP: Computed Live risk <= 0' };
  }

  let target =
    params.side === 'BUY'
      ? roundTickDown(entry + cfg.TARGET_RISK_MULT * risk)
      : roundTickUp(entry - cfg.TARGET_RISK_MULT * risk);

  // Path-clear check
  if (
    params.side === 'BUY' &&
    isPositiveFinite(params.prevDayHigh) &&
    params.prevDayHigh > entry &&
    params.prevDayHigh < target
  ) {
    target = roundTickDown(params.prevDayHigh - getNseTickSize(params.prevDayHigh));
  } else if (
    params.side === 'SELL' &&
    isPositiveFinite(params.prevDayLow) &&
    params.prevDayLow < entry &&
    params.prevDayLow > target
  ) {
    target = roundTickUp(params.prevDayLow + getNseTickSize(params.prevDayLow));
  }

  const hierarchyValid =
    params.side === 'BUY' ? sl > 0 && sl < entry && entry < target : target > 0 && target < entry && entry < sl;
  if (!hierarchyValid) {
    return { passed: false, rejectReason: 'SKIP: Invalid Live level hierarchy' };
  }

  const rr = r2(Math.abs(target - entry) / risk);
  if (rr < cfg.MIN_REAL_RR) {
    return { passed: false, entry, sl, target, risk, rr, rejectReason: `SKIP: Live R:R ${rr.toFixed(2)} < ${cfg.MIN_REAL_RR}` };
  }

  // Missed move check: post-news price already >= 0.6 x ATR beyond Entry in call direction
  const moveBeyondEntry =
    params.side === 'BUY' ? params.ltp - entry : entry - params.ltp;
  if (moveBeyondEntry >= cfg.LIVE_MISSED_MOVE_ATR_MULT * atr) {
    return {
      passed: false,
      missedMove: true,
      entry,
      sl,
      target,
      risk,
      rr,
      rejectReason: `MISSED_MOVE: Price already moved ${r2(moveBeyondEntry / atr)}×ATR past Entry (>= ${cfg.LIVE_MISSED_MOVE_ATR_MULT}×ATR)`,
    };
  }

  return { passed: true, entry, sl, target, risk, rr };
}

// ============================================================================
// SECTION 8 (v3.2): SINGLE-SHOT 09:20:00 IST ENTRY CHECK & EXECUTION LIFECYCLE
// - Removes 09:20-11:00 trigger window, NOT_TRIGGERED, and 70% MISSED_MOVE
// - Single check at 09:20:00 IST (max 30s grace, no retry)
// - Valid iff |ltp - entry| <= 0.1 ATR14 AND (BUY: ltp >= preOpen, SELL: ltp <= preOpen)
// - Pre-entry 09:15-09:20 SL/Target touch & circuit guards
// - Re-anchors SL/Target at fill price + re-runs Prev-Day High/Low path-clear (R:R >= 1.5)
// - Rank-ordered day risk caps: max 4 trades, <= 2.0% open risk, max 2 per sector
// - Post-fill: same 5m bar SL+Target => SL_HIT, 15:15 hard exit => CLOSED_1515, 0.15R cost
// ============================================================================

export interface Intraday5mIntervalBar {
  startUtcMs: number; // Exact candle start timestamp
  open?: number;
  high: number;
  low: number;
  close: number;
}

export interface ExecutionStepResultV3 {
  status: NewsIntradayStatus;
  statusReason?: string;
  entry?: number | null;
  sl?: number | null;
  target?: number | null;
  risk?: number | null;
  rr?: number | null;
  triggeredAt?: string | null;
  triggerPrice?: number | null;
  exitTime?: string | null;
  exitPrice?: number | null;
  grossR?: number | null;
  netR?: number | null;
  outcome?: 'WIN' | 'LOSS' | 'NEUTRAL' | null;
}

export type FillCheckResult =
  | { status: 'FILLED'; fillPrice: number }
  | { status: 'MISSED_GAP_PAST_LIMIT'; fillPrice: null }
  | { status: 'NOT_TRIGGERED'; fillPrice: null };

export function evaluateSlLimitEntry(params: {
  side: 'BUY' | 'SELL';
  candleOpen: number;
  candleHigh: number;
  candleLow: number;
  triggerPrice: number;
  limitPrice: number;
  slippageTicksPct?: number; // default 0.001 (0.10%)
}): FillCheckResult {
  const { side, candleOpen, candleHigh, candleLow, triggerPrice, limitPrice } = params;
  const slip = params.slippageTicksPct ?? 0.001;

  if (side === 'BUY') {
    if (candleOpen > limitPrice) {
      return { status: 'MISSED_GAP_PAST_LIMIT', fillPrice: null };
    }
    if (candleHigh < triggerPrice) {
      return { status: 'NOT_TRIGGERED', fillPrice: null };
    }
    const rawFill = Math.max(candleOpen, triggerPrice) * (1 + slip);
    const fillPrice = Math.min(limitPrice, rawFill);
    return { status: 'FILLED', fillPrice: Number(fillPrice.toFixed(2)) };
  } else {
    if (candleOpen < limitPrice) {
      return { status: 'MISSED_GAP_PAST_LIMIT', fillPrice: null };
    }
    if (candleLow > triggerPrice) {
      return { status: 'NOT_TRIGGERED', fillPrice: null };
    }
    const rawFill = Math.min(candleOpen, triggerPrice) * (1 - slip);
    const fillPrice = Math.max(limitPrice, rawFill);
    return { status: 'FILLED', fillPrice: Number(fillPrice.toFixed(2)) };
  }
}

export const TERMINAL_NEWS_STATUSES_V32: ReadonlySet<NewsIntradayStatus> = new Set([
  'TARGET_HIT',
  'SL_HIT',
  'CLOSED_1515',
  'NOT_TRIGGERED',
  'MISSED_MOVE',
  'MISSED_GAP_PAST_LIMIT',
  'OUT_OF_RANGE',
  'SL_TOUCHED_PRE_ENTRY',
  'TARGET_TOUCHED_PRE_ENTRY',
  'CIRCUIT_AT_ENTRY',
  'SKIPPED_CAP',
  'SKIPPED_KILL_SWITCH',
  'RR_FAILED_AT_ENTRY',
  'DATA_MISSING_AT_ENTRY',
]);

export const SKIP_NEWS_STATUSES_V32: ReadonlySet<NewsIntradayStatus> = new Set([
  'OUT_OF_RANGE',
  'MISSED_GAP_PAST_LIMIT',
  'SL_TOUCHED_PRE_ENTRY',
  'TARGET_TOUCHED_PRE_ENTRY',
  'CIRCUIT_AT_ENTRY',
  'SKIPPED_CAP',
  'SKIPPED_KILL_SWITCH',
  'RR_FAILED_AT_ENTRY',
  'DATA_MISSING_AT_ENTRY',
  'NOT_TRIGGERED',
  'MISSED_MOVE',
]);

function computeRResult(params: {
  side: NewsIntradaySide;
  entry: number;
  exitPrice: number;
  risk: number;
  costR: number;
}): { grossR: number; netR: number; outcome: 'WIN' | 'LOSS' | 'NEUTRAL' } {
  const rawPnl = params.side === 'BUY' ? params.exitPrice - params.entry : params.entry - params.exitPrice;
  const grossR = r2(rawPnl / params.risk);
  const netR = r2(grossR - params.costR);
  const outcome: 'WIN' | 'LOSS' | 'NEUTRAL' = rawPnl > 0 ? 'WIN' : rawPnl < 0 ? 'LOSS' : 'NEUTRAL';
  return { grossR, netR, outcome };
}

/**
 * v3.3 09:20–11:30 IST Set-&-Forget SL-Limit Entry Execution:
 * - Final 1–4 stocks & their Static SL-Limit Trigger/Limit, SL, Target are locked at 09:20:05 IST
 *   from the completed 09:15–09:20 5m candle and NEVER mutated.
 * - Entry trigger window is strictly 09:20–11:30 IST (09:15 setup bar excluded!).
 * - Conservative fillPrice: if a 5m bar gaps past trigger into limit, fill at limitPrice; else triggerPrice.
 * - Protects against circuit lock (CIRCUIT_AT_ENTRY) and gap-away SL/Target touches that
 *   never filled the SL-Limit order (SL_TOUCHED_PRE_ENTRY / TARGET_TOUCHED_PRE_ENTRY).
 * - Any call still PENDING at/after 11:30 IST is marked OUT_OF_RANGE (no stale afternoon entries).
 */
export function evaluateSingleShotEntry0920V32(params: {
  call: NewsIntradayCall;
  nowUtcMs: number;
  interval5mBars: Intraday5mIntervalBar[];
  ltp: number | null | undefined;
  isCircuitLocked?: boolean;
  dayHigh?: number | null;
  dayLow?: number | null;
  prevClose?: number | null;
  config?: NewsDeskQuantConfig;
}): ExecutionStepResultV3 {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const { call, nowUtcMs, interval5mBars, ltp } = params;

  const ist = getIstClock(nowUtcMs);
  const entryStartMin = cfg.ENTRY_WINDOW_START_MIN; // 09:20 IST
  const entryEndMin = Math.min(cfg.HARD_EXIT_MIN, cfg.ENTRY_WINDOW_END_MIN || 11 * 60 + 30); // 11:30 IST

  // Before 09:20:00 IST -> stay PENDING waiting for 09:20 SL-Limit activation
  if (ist.minutesOfDay < entryStartMin) {
    return {
      status: 'PENDING',
      statusReason: '09:20 IST Static SL-Limit Lock aur Entry Window ka wait.',
    };
  }

  // Validate locked static levels exist
  if (
    !isPositiveFinite(call.entry) ||
    !isPositiveFinite(call.sl) ||
    !isPositiveFinite(call.target) ||
    !isPositiveFinite(call.risk) ||
    !isPositiveFinite(call.atr14)
  ) {
    return {
      status: 'DATA_MISSING_AT_ENTRY',
      statusReason: 'SKIP: Locked SL-Limit / ATR levels missing hain.',
      exitTime: new Date(nowUtcMs).toISOString(),
    };
  }

  const trigger = call.entry;
  const sl = call.sl;
  const target = call.target;
  const atr14 = call.atr14;

  // SL-Limit Trigger & Limit range locked at 09:20 IST
  const limitBuffer = cfg.SL_LIMIT_BUFFER_ATR_MULT * atr14;
  const hasExplicitRange =
    isPositiveFinite(call.entryMin) &&
    isPositiveFinite(call.entryMax) &&
    call.entryMin <= call.entryMax;
  const rangeMin = hasExplicitRange
    ? call.entryMin!
    : call.side === 'BUY'
      ? trigger
      : roundTickDown(trigger - limitBuffer);
  const rangeMax = hasExplicitRange
    ? call.entryMax!
    : call.side === 'BUY'
      ? roundTickUp(trigger + limitBuffer)
      : trigger;
  const limitPrice = call.side === 'BUY' ? rangeMax : rangeMin;
  const rangeLabel = `SL-Limit ₹${trigger}–₹${limitPrice}`;

  // Filter today's 5m bars strictly inside [09:20, 11:30) IST (09:15–09:20 setup bar excluded!)
  const sessionBars = interval5mBars
    .filter((b) => {
      const bIst = getIstClock(b.startUtcMs);
      return (
        bIst.dateIso === call.tradeDate &&
        bIst.minutesOfDay >= entryStartMin &&
        bIst.minutesOfDay < entryEndMin
      );
    })
    .sort((a, b) => a.startUtcMs - b.startUtcMs);

  // If neither LTP nor any 5m bar is available yet:
  if (!isPositiveFinite(ltp) && sessionBars.length === 0) {
    if (ist.minutesOfDay >= entryEndMin) {
      return {
        status: 'DATA_MISSING_AT_ENTRY',
        statusReason: 'SKIP: 09:20–11:30 IST entry window me live price data nahi mila.',
        exitTime: new Date(nowUtcMs).toISOString(),
      };
    }
    return {
      status: 'PENDING',
      statusReason: `Live quote ka wait — ${rangeLabel} active (09:20–11:30 IST).`,
    };
  }

  // Circuit-lock safety guard
  const effectivePrevClose = params.prevClose ?? call.prevClose;
  const refPrice = isPositiveFinite(ltp)
    ? ltp
    : sessionBars.length > 0
      ? sessionBars[sessionBars.length - 1].close
      : trigger;
  const flatOhlcCircuit =
    isPositiveFinite(params.dayHigh) &&
    isPositiveFinite(params.dayLow) &&
    Math.abs(params.dayHigh - params.dayLow) < 0.01 &&
    isPositiveFinite(effectivePrevClose) &&
    (Math.abs(refPrice - effectivePrevClose) / effectivePrevClose) * 100 >= cfg.CIRCUIT_LOCK_MIN_MOVE_PCT;

  if (params.isCircuitLocked || flatOhlcCircuit) {
    return {
      status: 'CIRCUIT_AT_ENTRY',
      statusReason: `CIRCUIT_AT_ENTRY: Stock circuit-locked tha (LTP ₹${r2(refPrice)}).`,
      exitTime: new Date(nowUtcMs).toISOString(),
      exitPrice: r2(refPrice),
    };
  }

  const buildTriggerResult = (fillRaw: number, triggerIso: string): ExecutionStepResultV3 => {
    const fill = r2(fillRaw);
    const hierarchyValid =
      call.side === 'BUY'
        ? sl > 0 && sl < fill && fill < target
        : target > 0 && target < fill && fill < sl;
    const actualRisk = r2(Math.abs(fill - sl));
    const plannedRisk = r2(Math.abs(trigger - sl));
    const actualRr = actualRisk > 0 ? r2(Math.abs(target - fill) / actualRisk) : 0;
    const limitFillPlannedRr = plannedRisk > 0 ? r2(Math.abs(target - fill) / plannedRisk) : 0;
    if (!hierarchyValid || actualRisk <= 0 || limitFillPlannedRr < cfg.MIN_LIMIT_REAL_RR) {
      return {
        status: 'RR_FAILED_AT_ENTRY',
        statusReason: `SKIP: Fill ₹${fill} par real R:R 1:${actualRr.toFixed(2)} < ${cfg.MIN_LIMIT_REAL_RR.toFixed(2)} (SL ₹${sl}, Target ₹${target}).`,
        exitTime: triggerIso,
        exitPrice: fill,
      };
    }
    return {
      status: 'TRIGGERED',
      entry: trigger,
      sl,
      target,
      risk: actualRisk,
      rr: actualRr,
      triggeredAt: triggerIso,
      triggerPrice: fill,
      statusReason: `SL-Limit Filled @ ₹${fill} (${rangeLabel}) | SL ₹${sl} | Target ₹${target} (Real R:R 1:${actualRr.toFixed(2)})`,
    };
  };

  // Scan 09:20–11:30 5-min bars chronologically for SL-Limit execution with gap & slippage guard
  for (const bar of sessionBars) {
    const barIso = new Date(bar.startUtcMs).toISOString();

    if (isPositiveFinite(bar.open)) {
      const fillCheck = evaluateSlLimitEntry({
        side: call.side,
        candleOpen: bar.open,
        candleHigh: bar.high,
        candleLow: bar.low,
        triggerPrice: trigger,
        limitPrice,
      });
      if (fillCheck.status === 'MISSED_GAP_PAST_LIMIT') {
        return {
          status: 'MISSED_GAP_PAST_LIMIT',
          statusReason: `MISSED_GAP_PAST_LIMIT: Candle open ₹${r2(bar.open)} Limit ₹${limitPrice} ke paar gap hui, fake fill skip kiya gaya.`,
          exitTime: barIso,
          exitPrice: r2(bar.open),
        };
      }
      if (fillCheck.status === 'FILLED') {
        return buildTriggerResult(fillCheck.fillPrice, barIso);
      }
    }

    if (call.side === 'BUY') {
      if (!isPositiveFinite(bar.open)) {
        // Synthetic bar fallback when bar.open is omitted: preserve pre-entry SL/Target check first when gapping
        const triggeredAndFilled = bar.high >= trigger - 1e-9 && bar.low <= limitPrice + 1e-9;
        if (triggeredAndFilled) {
          const synthOpen = bar.low > trigger + 1e-9 ? limitPrice : trigger;
          const fillCheck = evaluateSlLimitEntry({
            side: 'BUY',
            candleOpen: synthOpen,
            candleHigh: bar.high,
            candleLow: bar.low,
            triggerPrice: trigger,
            limitPrice,
          });
          if (fillCheck.status === 'FILLED') {
            return buildTriggerResult(fillCheck.fillPrice, barIso);
          }
        }
      }
      if (bar.low <= sl) {
        return {
          status: 'SL_TOUCHED_PRE_ENTRY',
          statusReason: `SL_TOUCHED_PRE_ENTRY: ${rangeLabel} trigger hue bina SL ₹${sl} touch ho gaya.`,
          exitTime: barIso,
          exitPrice: r2(refPrice),
        };
      }
      if (bar.high >= target) {
        return {
          status: 'TARGET_TOUCHED_PRE_ENTRY',
          statusReason: `TARGET_TOUCHED_PRE_ENTRY: ${rangeLabel} fill hue bina Target ₹${target} touch ho gaya.`,
          exitTime: barIso,
          exitPrice: r2(refPrice),
        };
      }
    } else {
      if (!isPositiveFinite(bar.open)) {
        const triggeredAndFilled = bar.low <= trigger + 1e-9 && bar.high >= limitPrice - 1e-9;
        if (triggeredAndFilled) {
          const synthOpen = bar.high < trigger - 1e-9 ? limitPrice : trigger;
          const fillCheck = evaluateSlLimitEntry({
            side: 'SELL',
            candleOpen: synthOpen,
            candleHigh: bar.high,
            candleLow: bar.low,
            triggerPrice: trigger,
            limitPrice,
          });
          if (fillCheck.status === 'FILLED') {
            return buildTriggerResult(fillCheck.fillPrice, barIso);
          }
        }
      }
      if (bar.high >= sl) {
        return {
          status: 'SL_TOUCHED_PRE_ENTRY',
          statusReason: `SL_TOUCHED_PRE_ENTRY: ${rangeLabel} trigger hue bina SL ₹${sl} touch ho gaya.`,
          exitTime: barIso,
          exitPrice: r2(refPrice),
        };
      }
      if (bar.low <= target) {
        return {
          status: 'TARGET_TOUCHED_PRE_ENTRY',
          statusReason: `TARGET_TOUCHED_PRE_ENTRY: ${rangeLabel} fill hue bina Target ₹${target} touch ho gaya.`,
          exitTime: barIso,
          exitPrice: r2(refPrice),
        };
      }
    }
  }

  // Check current live LTP directly ONLY inside [09:20, 11:30) IST
  if (isPositiveFinite(ltp) && ist.minutesOfDay < entryEndMin) {
    const withinRange = ltp >= rangeMin - 1e-9 && ltp <= rangeMax + 1e-9;
    if (withinRange) {
      return buildTriggerResult(ltp, new Date(nowUtcMs).toISOString());
    }
  }

  // At/after 11:30 IST without SL-Limit fill -> mark OUT_OF_RANGE (no stale afternoon entries)
  if (ist.minutesOfDay >= entryEndMin) {
    return {
      status: 'OUT_OF_RANGE',
      statusReason: `OUT_OF_RANGE: ${rangeLabel} 09:20–11:30 IST window me trigger nahi hua (LTP ₹${r2(refPrice)}).`,
      exitTime: new Date(nowUtcMs).toISOString(),
      exitPrice: r2(refPrice),
    };
  }

  // Still inside 09:20–11:29 IST -> stay PENDING
  return {
    status: 'PENDING',
    statusReason: `${rangeLabel} active (09:20–11:30 IST | LTP ₹${r2(refPrice)}).`,
  };
}

export const evaluateStaticRangeEntry0915 = evaluateSingleShotEntry0920V32;

export interface DayCapCandidateInputV32 {
  call: NewsIntradayCall;
  sector?: string | null;
  entryResult: ExecutionStepResultV3;
}

export interface DayCapAppliedOutputV32 {
  call: NewsIntradayCall;
  step: ExecutionStepResultV3;
}

/**
 * Applies Master Spec v3.2 Day Risk Caps at 09:20 in strict rank order:
 * - Max 4 filled trades/day (DAY_MAX_OPEN_TRADES)
 * - Total open risk <= 2.0% capital (DAY_MAX_OPEN_RISK_PCT)
 * - Max 2 trades per sector (DAY_MAX_TRADES_PER_SECTOR)
 * - Excess valid candidates become SKIPPED_CAP
 */
export function apply0920DayRiskCapsV32(params: {
  candidates: ReadonlyArray<DayCapCandidateInputV32>;
  alreadyFilledToday?: ReadonlyArray<{ sector?: string | null; qtyMultiplier?: number }>;
  riskPctPerTrade?: number;
  nowUtcMs: number;
  config?: NewsDeskQuantConfig;
}): DayCapAppliedOutputV32[] {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const baseRiskPct =
    typeof params.riskPctPerTrade === 'number' && Number.isFinite(params.riskPctPerTrade) && params.riskPctPerTrade > 0
      ? Math.max(0.05, Math.min(cfg.MAX_RISK_PCT, params.riskPctPerTrade))
      : cfg.DEFAULT_RISK_PCT;

  const normalizeSector = (raw?: string | null): string => {
    const s = String(raw || '').trim().toUpperCase();
    return s && s !== 'UNKNOWN' && s !== 'N/A' ? s : 'UNKNOWN';
  };

  let filledCount = 0;
  let openRiskPct = 0;
  const sectorCounts = new Map<string, number>();

  for (const prev of params.alreadyFilledToday ?? []) {
    filledCount += 1;
    const mult =
      typeof prev.qtyMultiplier === 'number' && Number.isFinite(prev.qtyMultiplier) && prev.qtyMultiplier > 0
        ? Math.min(1, prev.qtyMultiplier)
        : 1;
    openRiskPct = r2(openRiskPct + baseRiskPct * mult);
    const sec = normalizeSector(prev.sector);
    if (sec !== 'UNKNOWN') {
      sectorCounts.set(sec, (sectorCounts.get(sec) ?? 0) + 1);
    }
  }

  const ordered = [...params.candidates].sort((a, b) => {
    if (a.call.rank !== b.call.rank) return a.call.rank - b.call.rank;
    if (b.call.score !== a.call.score) return b.call.score - a.call.score;
    return a.call.symbol.localeCompare(b.call.symbol);
  });

  const nowIso = new Date(params.nowUtcMs).toISOString();
  const results: DayCapAppliedOutputV32[] = [];

  for (const item of ordered) {
    if (item.entryResult.status !== 'TRIGGERED') {
      results.push({ call: item.call, step: item.entryResult });
      continue;
    }

    const mult =
      typeof item.call.qtyMultiplier === 'number' &&
      Number.isFinite(item.call.qtyMultiplier) &&
      item.call.qtyMultiplier > 0
        ? Math.min(1, item.call.qtyMultiplier)
        : 1;
    const thisRiskPct = r2(baseRiskPct * mult);
    const sectorKey = normalizeSector(item.sector ?? item.call.sector);
    const currentSectorCount = sectorKey !== 'UNKNOWN' ? (sectorCounts.get(sectorKey) ?? 0) : 0;

    if (filledCount >= cfg.DAY_MAX_OPEN_TRADES) {
      results.push({
        call: item.call,
        step: {
          status: 'SKIPPED_CAP',
          statusReason: `SKIPPED_CAP: Max ${cfg.DAY_MAX_OPEN_TRADES} trades/day cap reached (Rank #${item.call.rank}).`,
          exitTime: nowIso,
          exitPrice: item.entryResult.triggerPrice ?? item.call.liveLtp ?? null,
        },
      });
      continue;
    }

    if (openRiskPct + thisRiskPct > cfg.DAY_MAX_OPEN_RISK_PCT + 1e-9) {
      results.push({
        call: item.call,
        step: {
          status: 'SKIPPED_CAP',
          statusReason: `SKIPPED_CAP: Total open risk ${(openRiskPct + thisRiskPct).toFixed(2)}% > ${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% capital cap.`,
          exitTime: nowIso,
          exitPrice: item.entryResult.triggerPrice ?? item.call.liveLtp ?? null,
        },
      });
      continue;
    }

    if (sectorKey !== 'UNKNOWN' && currentSectorCount >= cfg.DAY_MAX_TRADES_PER_SECTOR) {
      results.push({
        call: item.call,
        step: {
          status: 'SKIPPED_CAP',
          statusReason: `SKIPPED_CAP: Sector cap max ${cfg.DAY_MAX_TRADES_PER_SECTOR} trades in ${sectorKey} reached.`,
          exitTime: nowIso,
          exitPrice: item.entryResult.triggerPrice ?? item.call.liveLtp ?? null,
        },
      });
      continue;
    }

    filledCount += 1;
    openRiskPct = r2(openRiskPct + thisRiskPct);
    if (sectorKey !== 'UNKNOWN') {
      sectorCounts.set(sectorKey, currentSectorCount + 1);
    }
    results.push({ call: item.call, step: item.entryResult });
  }

  return results;
}

export function evaluateIntradayExecutionStepV3(params: {
  call: NewsIntradayCall;
  nowUtcMs: number;
  interval5mBars: Intraday5mIntervalBar[];
  ltp: number | null | undefined;
  isCircuitLocked?: boolean;
  dayHigh?: number | null;
  dayLow?: number | null;
  prevClose?: number | null;
  config?: NewsDeskQuantConfig;
}): ExecutionStepResultV3 {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const { call, nowUtcMs, interval5mBars, ltp } = params;

  // Terminal states or non-locked calls do not transition here
  if (
    call.status === 'WATCHLIST' ||
    call.status === 'DRAFT' ||
    TERMINAL_NEWS_STATUSES_V32.has(call.status)
  ) {
    return {
      status: call.status,
      statusReason: call.statusReason,
      entry: call.entry,
      sl: call.sl,
      target: call.target,
      risk: call.risk,
      rr: call.rr,
      triggeredAt: call.triggeredAt,
      triggerPrice: call.triggerPrice,
      exitTime: call.exitTime,
      exitPrice: call.exitPrice,
      grossR: call.grossR,
      netR: call.netR,
      outcome: call.outcome,
    };
  }

  // 1) If PENDING: run v3.2 single-shot 09:20:00 IST entry check (no retry)
  if (call.status === 'PENDING') {
    return evaluateSingleShotEntry0920V32({
      call,
      nowUtcMs,
      interval5mBars,
      ltp,
      isCircuitLocked: params.isCircuitLocked,
      dayHigh: params.dayHigh,
      dayLow: params.dayLow,
      prevClose: params.prevClose,
      config: cfg,
    });
  }

  // 2) If TRIGGERED: check Target / SL on 5m bars at or after fill time (and live LTP)
  if (
    !isPositiveFinite(call.entry) ||
    !isPositiveFinite(call.sl) ||
    !isPositiveFinite(call.target) ||
    !isPositiveFinite(call.risk)
  ) {
    return { status: call.status, statusReason: call.statusReason };
  }

  const ist = getIstClock(nowUtcMs);
  const entryStartMin =
    call.source === 'LIVE' ? cfg.LIVE_ENTRY_START_MIN : cfg.ENTRY_WINDOW_START_MIN;

  const fillPrice = isPositiveFinite(call.triggerPrice) ? call.triggerPrice : call.entry;
  const sl = call.sl;
  const target = call.target;
  const actualRisk = r2(Math.abs(fillPrice - sl));
  const risk = actualRisk > 0 ? actualRisk : call.risk;
  const callCostR = isPositiveFinite(call.costR)
    ? call.costR
    : call.tag === 'LOW LIQUIDITY'
      ? cfg.COST_R_LOW_LIQUIDITY
      : cfg.COST_R_LIQUID;
  const triggeredAt = call.triggeredAt ?? null;
  const triggerPrice = fillPrice;

  const todayBars = interval5mBars
    .filter((b) => getIstClock(b.startUtcMs).dateIso === call.tradeDate)
    .sort((a, b) => a.startUtcMs - b.startUtcMs);

  const triggerMs = triggeredAt ? Date.parse(triggeredAt) : 0;
  // Bars whose window covers or follows fill time (floor triggerMs to 5m bar boundary)
  const triggerBarFloorMs =
    triggerMs > 0 ? Math.floor(triggerMs / (5 * 60_000)) * (5 * 60_000) : 0;
  const postTriggerBars = todayBars.filter((b) => {
    const m = getIstClock(b.startUtcMs).minutesOfDay;
    return m >= entryStartMin && m <= cfg.HARD_EXIT_MIN && b.startUtcMs >= triggerBarFloorMs;
  });

  for (const bar of postTriggerBars) {
    const isTriggerBar = triggerBarFloorMs > 0 && bar.startUtcMs === triggerBarFloorMs;
    const slBreached = call.side === 'BUY' ? bar.low <= sl : bar.high >= sl;
    const targetBreached = call.side === 'BUY' ? bar.high >= target : bar.low <= target;

    // P0 NO-LOOKAHEAD RULE (v3.3): On the triggering 5m bar, check ONLY SL_HIT (never credit TARGET_HIT on entry bar!)
    if (isTriggerBar) {
      if (slBreached) {
        const res = computeRResult({ side: call.side, entry: fillPrice, exitPrice: sl, risk, costR: callCostR });
        return {
          status: 'SL_HIT',
          statusReason: `Triggering 5m bar breached Stoploss ₹${sl} (conservative no-lookahead)`,
          triggeredAt,
          triggerPrice,
          exitTime: new Date(bar.startUtcMs).toISOString(),
          exitPrice: sl,
          ...res,
        };
      }
      continue;
    }

    // CONSERVATIVE RULE (subsequent 5m bars): Same 5m bar breaches BOTH Target & SL => SL_HIT!
    if (slBreached && targetBreached) {
      const res = computeRResult({ side: call.side, entry: fillPrice, exitPrice: sl, risk, costR: callCostR });
      return {
        status: 'SL_HIT',
        statusReason: `Same 5m bar breached both Target & SL — conservatively marked SL_HIT at ₹${sl}`,
        triggeredAt,
        triggerPrice,
        exitTime: new Date(bar.startUtcMs).toISOString(),
        exitPrice: sl,
        ...res,
      };
    }
    if (slBreached) {
      const res = computeRResult({ side: call.side, entry: fillPrice, exitPrice: sl, risk, costR: callCostR });
      return {
        status: 'SL_HIT',
        statusReason: `Stoploss ₹${sl} hit`,
        triggeredAt,
        triggerPrice,
        exitTime: new Date(bar.startUtcMs).toISOString(),
        exitPrice: sl,
        ...res,
      };
    }
    if (targetBreached) {
      const res = computeRResult({ side: call.side, entry: fillPrice, exitPrice: target, risk, costR: callCostR });
      return {
        status: 'TARGET_HIT',
        statusReason: `Target ₹${target} achieved (100% exit)`,
        triggeredAt,
        triggerPrice,
        exitTime: new Date(bar.startUtcMs).toISOString(),
        exitPrice: target,
        ...res,
      };
    }
  }

  // Evaluate live LTP between 5-min bar closes
  // Conservative no-lookahead: live LTP SL checked immediately; live LTP TARGET only after trigger 5m bar finishes
  if (isPositiveFinite(ltp)) {
    const ltpSl = call.side === 'BUY' ? ltp <= sl : ltp >= sl;
    const ltpTarget = call.side === 'BUY' ? ltp >= target : ltp <= target;
    const afterTriggerBar = triggerBarFloorMs === 0 || nowUtcMs >= triggerBarFloorMs + 5 * 60_000;
    if (ltpSl) {
      const res = computeRResult({ side: call.side, entry: fillPrice, exitPrice: sl, risk, costR: callCostR });
      return {
        status: 'SL_HIT',
        statusReason: `Live LTP breached Stoploss ₹${sl}`,
        triggeredAt,
        triggerPrice,
        exitTime: new Date(nowUtcMs).toISOString(),
        exitPrice: sl,
        ...res,
      };
    }
    if (ltpTarget && afterTriggerBar) {
      const res = computeRResult({ side: call.side, entry: fillPrice, exitPrice: target, risk, costR: callCostR });
      return {
        status: 'TARGET_HIT',
        statusReason: `Live LTP reached Target ₹${target} (100% exit)`,
        triggeredAt,
        triggerPrice,
        exitTime: new Date(nowUtcMs).toISOString(),
        exitPrice: target,
        ...res,
      };
    }
  }

  // Hard exit at 15:15 IST
  if (ist.minutesOfDay >= cfg.HARD_EXIT_MIN) {
    const exitPx = isPositiveFinite(ltp)
      ? r2(ltp)
      : postTriggerBars.length > 0
        ? r2(postTriggerBars[postTriggerBars.length - 1].close)
        : fillPrice;
    const res = computeRResult({ side: call.side, entry: fillPrice, exitPrice: exitPx, risk, costR: callCostR });
    return {
      status: 'CLOSED_1515',
      statusReason: `Hard square-off at 15:15 IST @ ₹${exitPx}`,
      triggeredAt,
      triggerPrice,
      exitTime: new Date(nowUtcMs).toISOString(),
      exitPrice: exitPx,
      ...res,
    };
  }

  return {
    status: call.status,
    statusReason: call.statusReason,
    triggeredAt,
    triggerPrice,
  };
}

// ============================================================================
// SECTIONS 10 & 12: LEDGER METRICS, SKIP DIAGNOSTICS, BREAK-EVEN & DAY RISK
// ============================================================================

export function computeSkipCountsV32(calls: ReadonlyArray<NewsIntradayCall>) {
  const outOfRange = calls.filter((c) => c.status === 'OUT_OF_RANGE').length;
  const missedGapPastLimit = calls.filter((c) => c.status === 'MISSED_GAP_PAST_LIMIT').length;
  const skippedCap = calls.filter((c) => c.status === 'SKIPPED_CAP').length;
  const skippedKillSwitch = calls.filter((c) => c.status === 'SKIPPED_KILL_SWITCH').length;
  const slTouchedPreEntry = calls.filter((c) => c.status === 'SL_TOUCHED_PRE_ENTRY').length;
  const targetTouchedPreEntry = calls.filter((c) => c.status === 'TARGET_TOUCHED_PRE_ENTRY').length;
  const circuitAtEntry = calls.filter((c) => c.status === 'CIRCUIT_AT_ENTRY').length;
  const rrFailedAtEntry = calls.filter((c) => c.status === 'RR_FAILED_AT_ENTRY').length;
  const dataMissingAtEntry = calls.filter((c) => c.status === 'DATA_MISSING_AT_ENTRY').length;
  const totalSkipped =
    outOfRange +
    missedGapPastLimit +
    skippedCap +
    skippedKillSwitch +
    slTouchedPreEntry +
    targetTouchedPreEntry +
    circuitAtEntry +
    rrFailedAtEntry +
    dataMissingAtEntry;
  return {
    totalSkipped,
    outOfRange,
    missedGapPastLimit,
    skippedCap,
    skippedKillSwitch,
    slTouchedPreEntry,
    targetTouchedPreEntry,
    circuitAtEntry,
    rrFailedAtEntry,
    dataMissingAtEntry,
  };
}

export function computeLedgerMetricsV3(
  calls: ReadonlyArray<NewsIntradayCall>,
  cfg: NewsDeskQuantConfig = NEWS_DESK_CONFIG
): NewsLedgerMetrics {
  // Win rate strictly from TARGET_HIT, SL_HIT, CLOSED_1515 ONLY (skip statuses excluded)
  const decided = calls.filter(
    (c) => c.status === 'TARGET_HIT' || c.status === 'SL_HIT' || c.status === 'CLOSED_1515'
  );
  const skipCounts = computeSkipCountsV32(calls);
  const decidedCount = decided.length;
  const targetHitCount = decided.filter((c) => c.status === 'TARGET_HIT').length;
  const slHitCount = decided.filter((c) => c.status === 'SL_HIT').length;
  const closed1515Count = decided.filter((c) => c.status === 'CLOSED_1515').length;

  const winsCount = decided.filter((c) => c.outcome === 'WIN').length;
  const lossesCount = decided.filter((c) => c.outcome === 'LOSS').length;

  const resolveCallCostR = (c: NewsIntradayCall): number =>
    isPositiveFinite(c.costR)
      ? c.costR
      : c.tag === 'LOW LIQUIDITY'
        ? cfg.COST_R_LOW_LIQUIDITY
        : cfg.COST_R_LIQUID;

  const avgCostR =
    decidedCount > 0
      ? r2(decided.reduce((acc, c) => acc + resolveCallCostR(c), 0) / decidedCount)
      : cfg.COST_R;

  const rrSamples = decided
    .map((c) => c.rr)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  const avgRR =
    rrSamples.length > 0
      ? r2(rrSamples.reduce((acc, v) => acc + v, 0) / rrSamples.length)
      : null;

  // Dynamic break-even win rate from ledger avg R:R: (1 + avgCostR) / (1 + avgRR)
  const breakEvenWinRate =
    avgRR !== null ? r2(((1 + avgCostR) / (1 + avgRR)) * 100) : null;

  const netRValues = decided.map((c) => {
    const cCost = resolveCallCostR(c);
    if (typeof c.netR === 'number' && Number.isFinite(c.netR)) return c.netR;
    if (typeof c.grossR === 'number' && Number.isFinite(c.grossR)) return r2(c.grossR - cCost);
    if (c.status === 'TARGET_HIT' && typeof c.rr === 'number') return r2(c.rr - cCost);
    if (c.status === 'SL_HIT') return r2(-1 - cCost);
    return r2(-cCost);
  });

  const netR = r2(netRValues.reduce((acc, v) => acc + v, 0));
  const avgR = decidedCount > 0 ? r2(netR / decidedCount) : null;

  const hasEnoughSample = decidedCount >= cfg.MIN_WINRATE_SAMPLE_SIZE;
  const winRate = hasEnoughSample ? r2((winsCount / decidedCount) * 100) : null;
  const accuracyLabel = hasEnoughSample
    ? `Win-rate ${Math.round(winRate as number)}% (n=${decidedCount})`
    : 'Insufficient data';

  return {
    decidedCount,
    winsCount,
    lossesCount,
    targetHitCount,
    slHitCount,
    closed1515Count,
    accuracyLabel,
    winRate,
    avgRR,
    avgR,
    netR,
    breakEvenWinRate,
    costR: avgCostR,
    skipCounts,
  };
}

export interface DayRiskOptionsV3 {
  capital?: number;
  riskPct?: number;
  actualNetPnlInr?: number;
  config?: NewsDeskQuantConfig;
}

export function computeDayRiskStateV3(
  todayCalls: ReadonlyArray<NewsIntradayCall>,
  cfgOrOpts: NewsDeskQuantConfig | DayRiskOptionsV3 = NEWS_DESK_CONFIG
): NewsDayRiskState {
  const isConfig =
    typeof cfgOrOpts === 'object' &&
    cfgOrOpts !== null &&
    'DAY_MAX_SL_HITS' in cfgOrOpts;
  const opts: DayRiskOptionsV3 = isConfig ? { config: cfgOrOpts } : cfgOrOpts;
  const cfg = opts.config ?? NEWS_DESK_CONFIG;

  const decidedToday = todayCalls.filter(
    (c) => c.status === 'TARGET_HIT' || c.status === 'SL_HIT' || c.status === 'CLOSED_1515'
  );
  const todayDecidedCount = decidedToday.length;

  // Strictly hidden on 0 decided trades today
  if (todayDecidedCount === 0) {
    return {
      todayDecidedCount: 0,
      todaySlHits: 0,
      todayNetR: 0,
      todayNetPnlInr: 0,
      todayNetCapitalPct: 0,
      stopForToday: false,
      stopReason: undefined,
      triggeredConditions: [],
    };
  }

  const todaySlHits = decidedToday.filter((c) => c.status === 'SL_HIT').length;
  const todayNetR = r2(
    decidedToday.reduce((sum, c) => {
      const cCost = isPositiveFinite(c.costR)
        ? c.costR
        : c.tag === 'LOW LIQUIDITY'
          ? cfg.COST_R_LOW_LIQUIDITY
          : cfg.COST_R_LIQUID;
      if (typeof c.netR === 'number' && Number.isFinite(c.netR)) return sum + c.netR;
      if (c.status === 'SL_HIT') return sum - 1 - cCost;
      if (c.status === 'TARGET_HIT' && typeof c.rr === 'number') return sum + c.rr - cCost;
      return sum;
    }, 0)
  );

  const safeCapital =
    typeof opts.capital === 'number' && Number.isFinite(opts.capital) && opts.capital > 0
      ? opts.capital
      : 100_000;
  const safeRiskPct =
    typeof opts.riskPct === 'number' && Number.isFinite(opts.riskPct) && opts.riskPct > 0
      ? Math.max(0.05, Math.min(cfg.MAX_RISK_PCT, opts.riskPct))
      : cfg.DEFAULT_RISK_PCT;

  const todayNetPnlInrRaw =
    typeof opts.actualNetPnlInr === 'number' && Number.isFinite(opts.actualNetPnlInr)
      ? r2(opts.actualNetPnlInr)
      : r2(todayNetR * safeCapital * (safeRiskPct / 100));
  const todayNetPnlInr = Object.is(todayNetPnlInrRaw, -0) ? 0 : todayNetPnlInrRaw;
  const todayNetCapitalPctRaw = r2((todayNetPnlInr / safeCapital) * 100);
  const todayNetCapitalPct = Object.is(todayNetCapitalPctRaw, -0) ? 0 : todayNetCapitalPctRaw;

  // Single negative sign convention everywhere: DAY_MAX_LOSS_R = -2.0, DAY_MAX_LOSS_CAPITAL_PCT = -2.0
  const maxLossR = -Math.abs(cfg.DAY_MAX_LOSS_R);
  const maxLossCapitalPct = -Math.abs(cfg.DAY_MAX_LOSS_CAPITAL_PCT);
  const maxLossCapitalInr = r2(safeCapital * (maxLossCapitalPct / 100));
  const hitSlLimit = todaySlHits >= cfg.DAY_MAX_SL_HITS;
  const hitRLimit = todayNetR <= maxLossR;
  const hitCapitalPctLimit = todayNetPnlInr <= maxLossCapitalInr;

  const triggeredConditions: Array<'SL_LIMIT' | 'NET_R_LIMIT' | 'CAPITAL_PCT_LIMIT'> = [];
  const reasons: string[] = [];

  if (hitSlLimit) {
    triggeredConditions.push('SL_LIMIT');
    reasons.push(`${todaySlHits} SL hit today (limit ${cfg.DAY_MAX_SL_HITS})`);
  }
  if (hitRLimit) {
    triggeredConditions.push('NET_R_LIMIT');
    reasons.push(`Net ${todayNetR.toFixed(2)}R <= ${maxLossR.toFixed(1)}R limit`);
  }
  if (hitCapitalPctLimit) {
    triggeredConditions.push('CAPITAL_PCT_LIMIT');
    const absLimitPct = Math.abs(maxLossCapitalPct);
    const limitPctLabel = Number.isInteger(absLimitPct)
      ? `-${absLimitPct}%`
      : `-${absLimitPct.toFixed(1)}%`;
    reasons.push(`Net P&L ${todayNetCapitalPct.toFixed(2)}% <= ${limitPctLabel} capital limit`);
  }

  return {
    todayDecidedCount,
    todaySlHits,
    todayNetR: Object.is(todayNetR, -0) ? 0 : todayNetR,
    todayNetPnlInr,
    todayNetCapitalPct,
    stopForToday: triggeredConditions.length > 0,
    stopReason: reasons.length > 0 ? reasons.join(' · ') : undefined,
    triggeredConditions,
  };
}
