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
  isFnoEligibleSymbol,
  isNseTradingDay,
  NEWS_DESK_CONFIG,
  type NewsDeskQuantConfig,
  resolveNewsTradeDate,
} from './newsDeskConfig.ts';

// ============================================================================
// MASTER SPEC v3.1.1 — PURE DETERMINISTIC INTRADAY NEWS ENGINE
// Strict 1-session Intraday: 1 Exact Entry + 1 SL + 1 Target.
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

export function roundTickUp(price: number, tick = NEWS_DESK_CONFIG.TICK_SIZE): number {
  return r2(Math.ceil(price / tick - 1e-9) * tick);
}

export function roundTickDown(price: number, tick = NEWS_DESK_CONFIG.TICK_SIZE): number {
  return r2(Math.floor(price / tick + 1e-9) * tick);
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
  } else if (ist.minutesOfDay >= cfg.STAGE1_DRAFT_START_MIN && ist.minutesOfDay <= cfg.STAGE1_DRAFT_END_MIN) {
    stage = 'STAGE1_DRAFT';
  } else if (ist.minutesOfDay >= cfg.STAGE2_LOCK_START_MIN && ist.minutesOfDay <= cfg.STAGE2_LOCK_END_MIN) {
    stage = 'STAGE2_LOCK';
  } else if (ist.minutesOfDay >= cfg.FALLBACK_LOCK_MIN && ist.minutesOfDay < cfg.ENTRY_WINDOW_START_MIN) {
    stage = 'FALLBACK_0916';
  } else if (ist.minutesOfDay >= cfg.ENTRY_WINDOW_START_MIN && ist.minutesOfDay <= cfg.CALL_EXPIRE_MIN) {
    stage = 'MARKET_LIVE';
  } else if (ist.minutesOfDay > cfg.CALL_EXPIRE_MIN) {
    stage = 'POST_CLOSE';
  } else {
    // 09:11 or 09:15 exact wait minute — do NOT lock outside 09:12-09:14 pre-open window
    stage = ist.minutesOfDay < cfg.STAGE2_LOCK_START_MIN ? 'STAGE1_DRAFT' : 'FALLBACK_0916';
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
  /\b(board meeting|board\s+to\s+meet|meeting date|results date|earnings date|to consider(?:\s+and\s+approve)?\s+(?:the\s+)?(?:unaudited|audited|financial|quarterly|q[1-4]|fy\d+)?\s*results?|trading window|closure of trading window|window closure|agm notice|egm notice|annual general meeting|postal ballot|record date reminder|ex-date reminder|record date intimation|ex-dividend reminder|book closure|routine ncd|working capital loan|working-capital loan|ncd issue|non-convertible debenture|debentures? issue|commercial paper|market wrap|closing bell|opening bell|midday wrap|ahead of market|things that will decide|stocks to watch|stocks in focus|buzzing stocks|top gainers|top losers|analyst meet|investor meet|earnings call|conference call|results preview)\b/i;

const VERIFIED_SOURCE_RX =
  /\b(nse|bse|nseindia|bseindia|exchange filing|corporate filing|regulatory filing|official pr|press release|sebi|rbi|usfda|reuters|bloomberg|economic\s*times|economictimes|et\s*(?:pharma|auto|energy\w*|telecom|realty|bfsi|retail|manufacturing|infra|health|now|markets)?\b|business standard|business\s*today|financial express|(?:the\s*hindu\s*)?business\s*line|thehindubusinessline|mint|livemint|money\s*control|cnbc(?:\s*tv\s*18)?|ndtv\s*profit|pti)\b/i;

const RESULTS_RX =
  /\b(q[1-4]|fy\d{2}|quarterly results|financial results|net profit|pat\b|ebitda|revenue|earnings)\b/i;
const ORDER_WIN_RX =
  /\b(order win|(?:wins?|bags?|secures?|awarded|clinches?)[\s\w₹,.+-]{0,60}(?:order|contract|project|tender|deal)|contract worth|order worth|letter of award|loa\b|work order|epc order|tender win|project win|mou worth|signed mou|supply agreement|l1 bidder|order cancell?ed|contract terminated|approves?[\s\w₹,.+-]{0,55}(?:projects?|capex|plant|expansion|investment)|commissions?[\s\w₹,.+-]{0,45}(?:plant|project|capacity|mw|gw)|(?:greenfield|brownfield)\s+(?:plant|facility)|joint venture|signs?[\s\w₹,.+-]{0,45}(?:agreement|deal|mou|pact|contract))\b/i;
const MA_DEMERGER_RX =
  /\b(acquires?|acquisition|completes?[\s\w₹,.+-]{0,30}acquisition|nclt\s+(?:nod|approval)|merger|demerger|amalgamation|scheme of arrangement|spin-off|buyout|divestment|hive-off|stake acquisition|stake\s+(?:buy|purchase|sale)|buys?[\s\w₹,.+-]{0,25}stake|sells?[\s\w₹,.+-]{0,25}stake|qip\b|fund\s*rais(?:e|ing))\b/i;
const BULK_BLOCK_RX = /\b(bulk deal|block deal)\b/i;
const REGULATORY_RX =
  /\b(us\s*fda|fda\b|sebi\b|rbi\b|dcgi\b|dgca\b|nclt\b|cci\s+(?:approval|penalty|fine)|govt\b|government|ministry|subsidy|pli\s+scheme|regulatory approval|licence|license|eir received|form 483|import alert|warning letter|oai\b|penalty|tax demand|gst demand|ban\b|inspection clearance|inspection|plant\s+(?:fire|shutdown|closure|halt)|factory\s+fire|raids?\b)\b/i;
const BROKERAGE_GUIDANCE_RX =
  /\b(upgrade[ds]?|downgrade[ds]?|target price raised|target price cut|hikes? target|slashes? target|raises? guidance|cuts? guidance|lowers? guidance|management guidance|fy\d{2} guidance|outlook raised|outlook cut|initiates? coverage)\b/i;
const BUYBACK_RX = /\b(buyback|share buyback)\b/i;
const BONUS_SPLIT_RX = /\b(bonus issue|bonus shares|stock split|sub-division of shares|share split)\b/i;
const DIVIDEND_RX = /\b(dividend)\b/i;

const NEGATIVE_NEWS_RX =
  /\b(miss(?:es|ed)? estimates|below estimates|net loss|posts loss|swings to loss|profit falls|profit drops|profit declines|pat falls|pat drops|pat down|revenue falls|revenue drops|downgrade[ds]?|cuts? target|slashes? target|cuts? guidance|lowers? guidance|outlook cut|order cancell?ed|contract terminated|usfda warning|warning letter|import alert|form 483|oai\b|sebi ban|sebi penalty|rbi penalty|rbi curb|rbi restriction|cci\s+(?:penalty|fine)|receives?\s+penalty|imposes?\s+penalty|slaps?\s+fine|tax demand|gst demand|plant\s+(?:fire|shutdown|closure|halt)|factory\s+fire|explosion\s+at|ed\s+(?:raid|search|probe)|it\s+raid|cbi\s+probe|suspends?\s+(?:operations|production)|fraud|default|insolvency|promoter sells|promoter sold|fii sells|mf sells|large holder sells|block deal sell|bulk deal sell)\b/i;

const POSITIVE_NEWS_RX =
  /\b(beats? estimates|above estimates|profit jumps|profit rises|profit surges|profit grows|pat jumps|pat up|pat rises|revenue jumps|revenue rises|order win|(?:wins?|bags?|secures?|awarded|clinches?)[\s\w₹,.+-]{0,60}(?:order|contract|project|tender|deal)|letter of award|us\s*fda\s+(?:approval|nod|clearance|eir)|final approval|clears?[\s\w-]{0,25}inspection|(?:nil|zero|no)\s+observations|eir received|gets?[\s\w₹,.-]{0,35}(?:nod|approval|clearance|subsidy|grant|order|contract|loa|award|nclt)|receives?[\s\w₹,.-]{0,35}(?:nod|approval|clearance|eir|order|contract|loa|subsidy|grant|award)|approves?[\s\w₹,.+-]{0,55}(?:projects?|capex|plant|expansion|investment)|commissions?[\s\w₹,.+-]{0,45}(?:plant|project|capacity|mw|gw)|signs?[\s\w₹,.+-]{0,45}(?:agreement|deal|mou|pact|contract)|joint venture|completes?[\s\w₹,.+-]{0,30}acquisition|nclt\s+(?:nod|approval)|upgrade[ds]?|raises? target|hikes? target|raises? guidance|hikes? guidance|buyback|bonus|split|special dividend|bumper dividend|promoter buys|promoter bought|fii buys|mf buys|mutual fund buys|bulk deal buy|block deal buy|acquires?|demerger)\b/i;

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

  // Category 4: Bulk / Block deals (check explicitly before general keywords)
  if (BULK_BLOCK_RX.test(combined) || input.bulkDealRole) {
    const role =
      input.bulkDealRole ??
      (/\b(mixed|unclear|both buy and sell|cross deal)\b/i.test(combined)
        ? 'MIXED_UNCLEAR'
        : /\b(promoter|fii|mutual fund|mf\b|dii)\b.*\b(buys?|bought|acquires?|picks? up)\b|\b(buys?|bought)\b.*\b(promoter|fii|mutual fund|mf\b)\b/i.test(
              combined
            )
          ? 'PROMOTER_FII_MF_BUY'
          : /\b(promoter|large holder|fii|mutual fund|pe fund|stakeholder)\b.*\b(sells?|sold|offloads?|dumps?|exits?)\b/i.test(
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
  sectorTailwind: number; // 0 - 2.0
  config?: NewsDeskQuantConfig;
}): { passed: boolean; breakdown: NewsScoreBreakdown; rejectReason?: string } {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const freshness = r2(Math.max(0, Math.min(cfg.SCORE_MAX_FRESHNESS, params.freshness)));
  const surprise = r2(Math.max(0, Math.min(cfg.SCORE_MAX_SURPRISE, params.surprise)));
  const earningsImpact = r2(Math.max(0, Math.min(cfg.SCORE_MAX_EARNINGS_IMPACT, params.earningsImpact)));
  const sectorTailwind = r2(Math.max(0, Math.min(cfg.SCORE_MAX_SECTOR_TAILWIND, params.sectorTailwind)));
  const total = r2(freshness + surprise + earningsImpact + sectorTailwind);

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
  preOpenPrice: number | null | undefined; // or confirmed open/LTP for fallback/live
  prevClose: number | null | undefined;
  tenDayAgoClose: number | null | undefined;
  preNewsClose?: number | null;
  dailyTurnoverCr: number | null | undefined;
  niftyGapPct: number | null | undefined;
  indiaVix: number | null | undefined;
  isAsmGsm?: boolean;
  isT2t?: boolean;
  isCircuitLocked?: boolean;
  dayHigh?: number | null;
  dayLow?: number | null;
  config?: NewsDeskQuantConfig;
}

export interface GuardCheckResultV3 {
  passed: boolean;
  rejectReason?: string;
  impactTag?: NewsImpactTag;
  liquidityTag?: NewsLiquidityTag;
  qtyMultiplier: number;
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

  // ASM/GSM, T2T, Circuit-locked
  if (input.isAsmGsm) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Stock under ASM/GSM surveillance' };
  }
  if (input.isT2t) {
    return { passed: false, qtyMultiplier: 0, rejectReason: 'SKIP: Stock in T2T segment' };
  }
  const flatOhlcCircuit =
    isPositiveFinite(input.dayHigh) &&
    isPositiveFinite(input.dayLow) &&
    Math.abs(input.dayHigh - input.dayLow) <= 0.01 &&
    Math.abs(((input.preOpenPrice - input.prevClose) / input.prevClose) * 100) >= cfg.CIRCUIT_LOCK_MIN_MOVE_PCT;
  if (input.isCircuitLocked || flatOhlcCircuit) {
    return {
      passed: false,
      qtyMultiplier: 0,
      rejectReason: `SKIP: Stock is circuit-locked (flat OHLC >= ${cfg.CIRCUIT_LOCK_MIN_MOVE_PCT}%)`,
    };
  }

  // Liquidity check: < 10 Cr SKIP, 10-50 Cr LOW LIQUIDITY, >= 50 Cr LIQUID
  if (input.dailyTurnoverCr < cfg.MIN_TURNOVER_SKIP_CR) {
    return {
      passed: false,
      qtyMultiplier: 0,
      rejectReason: `SKIP: Daily turnover ₹${r2(input.dailyTurnoverCr)} Cr < ₹${cfg.MIN_TURNOVER_SKIP_CR} Cr minimum`,
    };
  }
  const liquidityTag: NewsLiquidityTag =
    input.dailyTurnoverCr < cfg.MIN_DAILY_TURNOVER_CR ? 'LOW LIQUIDITY' : 'LIQUID';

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
    atrPct,
    preOpenGapPct,
    tenDayMoveAtr,
  };
}

// ============================================================================
// SECTION 7: LEVELS & MATH (1 Exact Entry + 1 SL + 1 Target, Path-Clear, R:R >= 1.5)
// ============================================================================

export interface MorningLevelsResultV3 {
  passed: boolean;
  entry?: number;
  sl?: number;
  target?: number;
  risk?: number;
  rr?: number;
  pathClearAdjusted?: boolean;
  rejectReason?: string;
}

export function computeMorningIntradayLevelsV3(params: {
  side: NewsIntradaySide;
  preOpenPrice: number | null | undefined;
  atr14: number | null | undefined;
  prevDayHigh?: number | null;
  prevDayLow?: number | null;
  config?: NewsDeskQuantConfig;
}): MorningLevelsResultV3 {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  if (!isPositiveFinite(params.preOpenPrice) || !isPositiveFinite(params.atr14)) {
    return { passed: false, rejectReason: 'SKIP: Missing preOpenPrice or ATR14 for level calculation' };
  }

  const tick = cfg.TICK_SIZE;
  const atr = params.atr14;
  const entry =
    params.side === 'BUY'
      ? roundTickUp(params.preOpenPrice + cfg.ENTRY_ATR_OFFSET_MULT * atr, tick)
      : roundTickDown(params.preOpenPrice - cfg.ENTRY_ATR_OFFSET_MULT * atr, tick);

  const clampedRiskRaw = Math.max(
    cfg.RISK_MIN_ATR_MULT * atr,
    Math.min(cfg.RISK_MAX_ATR_MULT * atr, cfg.RISK_BASE_ATR_MULT * atr)
  );

  const sl =
    params.side === 'BUY'
      ? roundTickDown(entry - clampedRiskRaw, tick)
      : roundTickUp(entry + clampedRiskRaw, tick);

  const risk = r2(Math.abs(entry - sl));
  if (risk <= 0) {
    return { passed: false, rejectReason: 'SKIP: Computed risk <= 0' };
  }

  let target =
    params.side === 'BUY'
      ? roundTickDown(entry + cfg.TARGET_RISK_MULT * risk, tick)
      : roundTickUp(entry - cfg.TARGET_RISK_MULT * risk, tick);

  // PATH-CLEAR CHECK: Prev-day High (BUY) or Prev-day Low (SELL) strictly between Entry and Target
  let pathClearAdjusted = false;
  if (
    params.side === 'BUY' &&
    isPositiveFinite(params.prevDayHigh) &&
    params.prevDayHigh > entry &&
    params.prevDayHigh < target
  ) {
    target = roundTickDown(params.prevDayHigh - tick, tick);
    pathClearAdjusted = true;
  } else if (
    params.side === 'SELL' &&
    isPositiveFinite(params.prevDayLow) &&
    params.prevDayLow < entry &&
    params.prevDayLow > target
  ) {
    target = roundTickUp(params.prevDayLow + tick, tick);
    pathClearAdjusted = true;
  }

  // Strict price hierarchy check
  const hierarchyValid =
    params.side === 'BUY' ? sl > 0 && sl < entry && entry < target : target > 0 && target < entry && entry < sl;
  if (!hierarchyValid) {
    return {
      passed: false,
      rejectReason: `SKIP: Invalid price hierarchy (SL=${sl}, Entry=${entry}, Target=${target})`,
    };
  }

  const rr = r2(Math.abs(target - entry) / risk);
  if (rr < cfg.MIN_REAL_RR) {
    return {
      passed: false,
      entry,
      sl,
      target,
      risk,
      rr,
      pathClearAdjusted,
      rejectReason: `SKIP: Real R:R ${rr.toFixed(2)} < ${cfg.MIN_REAL_RR.toFixed(1)} minimum${pathClearAdjusted ? ' after prev-day path-clear cap' : ''}`,
    };
  }

  return { passed: true, entry, sl, target, risk, rr, pathClearAdjusted };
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
  return r2(params.newsScore + volPart + gapAlignmentBonus + params.realRR);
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

  const tick = cfg.TICK_SIZE;
  const atr = params.atr14;
  const entry =
    params.side === 'BUY'
      ? roundTickUp(params.first5mHigh, tick)
      : roundTickDown(params.first5mLow, tick);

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
      ? roundTickDown(entry - clampedRisk, tick)
      : roundTickUp(entry + clampedRisk, tick);

  const risk = r2(Math.abs(entry - sl));
  if (risk <= 0) {
    return { passed: false, rejectReason: 'SKIP: Computed Live risk <= 0' };
  }

  let target =
    params.side === 'BUY'
      ? roundTickDown(entry + cfg.TARGET_RISK_MULT * risk, tick)
      : roundTickUp(entry - cfg.TARGET_RISK_MULT * risk, tick);

  // Path-clear check
  if (
    params.side === 'BUY' &&
    isPositiveFinite(params.prevDayHigh) &&
    params.prevDayHigh > entry &&
    params.prevDayHigh < target
  ) {
    target = roundTickDown(params.prevDayHigh - tick, tick);
  } else if (
    params.side === 'SELL' &&
    isPositiveFinite(params.prevDayLow) &&
    params.prevDayLow < entry &&
    params.prevDayLow > target
  ) {
    target = roundTickUp(params.prevDayLow + tick, tick);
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
// SECTION 8: EXECUTION & EXIT LIFECYCLE (5m Intervals, 09:20-11:00, 15:15 Hard Exit)
// ============================================================================

export interface Intraday5mIntervalBar {
  startUtcMs: number; // Exact candle start timestamp
  high: number;
  low: number;
  close: number;
}

export interface ExecutionStepResultV3 {
  status: NewsIntradayStatus;
  statusReason?: string;
  triggeredAt?: string | null;
  triggerPrice?: number | null;
  exitTime?: string | null;
  exitPrice?: number | null;
  grossR?: number | null;
  netR?: number | null;
  outcome?: 'WIN' | 'LOSS' | 'NEUTRAL' | null;
}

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

export function evaluateIntradayExecutionStepV3(params: {
  call: NewsIntradayCall;
  nowUtcMs: number;
  interval5mBars: Intraday5mIntervalBar[];
  ltp: number | null | undefined;
  config?: NewsDeskQuantConfig;
}): ExecutionStepResultV3 {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const { call, nowUtcMs, interval5mBars, ltp } = params;

  // Terminal states or non-locked calls do not transition here
  if (
    call.status === 'WATCHLIST' ||
    call.status === 'DRAFT' ||
    call.status === 'TARGET_HIT' ||
    call.status === 'SL_HIT' ||
    call.status === 'NOT_TRIGGERED' ||
    call.status === 'MISSED_MOVE' ||
    call.status === 'CLOSED_1515'
  ) {
    return {
      status: call.status,
      statusReason: call.statusReason,
      triggeredAt: call.triggeredAt,
      triggerPrice: call.triggerPrice,
      exitTime: call.exitTime,
      exitPrice: call.exitPrice,
      grossR: call.grossR,
      netR: call.netR,
      outcome: call.outcome,
    };
  }

  if (
    !isPositiveFinite(call.entry) ||
    !isPositiveFinite(call.sl) ||
    !isPositiveFinite(call.target) ||
    !isPositiveFinite(call.risk) ||
    !isPositiveFinite(call.atr14)
  ) {
    return { status: call.status, statusReason: call.statusReason };
  }

  const ist = getIstClock(nowUtcMs);
  const entryStartMin =
    call.source === 'LIVE' ? cfg.LIVE_ENTRY_START_MIN : cfg.ENTRY_WINDOW_START_MIN;
  const entryEndMin =
    call.source === 'LIVE' ? cfg.LIVE_ENTRY_END_MIN : cfg.ENTRY_WINDOW_END_MIN;

  const entry = call.entry;
  const sl = call.sl;
  const target = call.target;
  const risk = call.risk;
  const atr14 = call.atr14;
  const targetDist = Math.abs(target - entry);

  // Sort bars chronologically for the call's tradeDate
  const todayBars = interval5mBars
    .filter((b) => getIstClock(b.startUtcMs).dateIso === call.tradeDate)
    .sort((a, b) => a.startUtcMs - b.startUtcMs);

  let currentStatus: NewsIntradayStatus = call.status;
  let triggeredAt = call.triggeredAt ?? null;
  let triggerPrice = call.triggerPrice ?? null;
  let statusReason = call.statusReason;

  // 1) If PENDING: inspect 09:20 spike check, trigger window, chase guard, and cutoff
  if (currentStatus === 'PENDING') {
    if (ist.minutesOfDay < entryStartMin) {
      return { status: 'PENDING', statusReason: 'Waiting for 09:20 IST entry window' };
    }

    // 09:20 check (Morning calls): if 09:15-09:20 spike already ran >= 70% of Entry->Target => MISSED_MOVE
    if (call.source === 'MORNING' && targetDist > 0) {
      const pre0920Bars = todayBars.filter((b) => {
        const m = getIstClock(b.startUtcMs).minutesOfDay;
        return m >= cfg.MARKET_OPEN_MIN && m < cfg.ENTRY_WINDOW_START_MIN;
      });
      for (const bar of pre0920Bars) {
        const spikeProgress =
          call.side === 'BUY' ? (bar.high - entry) / targetDist : (entry - bar.low) / targetDist;
        if (spikeProgress * 100 >= cfg.PRE_0920_SPIKE_MAX_TARGET_PCT) {
          return {
            status: 'MISSED_MOVE',
            statusReason: `09:15–09:20 spike already covered ${r2(spikeProgress * 100)}% (>= ${cfg.PRE_0920_SPIKE_MAX_TARGET_PCT}%) of Entry→Target`,
          };
        }
      }
    }

    // Only consider 5-min bars starting >= entryStartMin (09:20 Morning / 09:30 Live) and < entryEndMin
    const eligibleTriggerBars = todayBars.filter((b) => {
      const m = getIstClock(b.startUtcMs).minutesOfDay;
      return m >= entryStartMin && m < entryEndMin;
    });

    const triggerBar = eligibleTriggerBars.find((b) =>
      call.side === 'BUY' ? b.high >= entry : b.low <= entry
    );

    if (triggerBar) {
      // TRIGGER GUARD: at trigger check, if LTP is > 0.1 x ATR away from Entry => MISSED_MOVE (no chasing!)
      if (isPositiveFinite(ltp) && Math.abs(ltp - entry) > cfg.TRIGGER_CHASE_MAX_ATR_MULT * atr14) {
        return {
          status: 'MISSED_MOVE',
          statusReason: `Trigger chase guard: LTP ₹${r2(ltp)} is > ${cfg.TRIGGER_CHASE_MAX_ATR_MULT}×ATR away from Entry ₹${entry}`,
        };
      }
      currentStatus = 'TRIGGERED';
      triggeredAt = new Date(triggerBar.startUtcMs).toISOString();
      triggerPrice = entry;
      statusReason = `Entry triggered at ₹${entry}`;
    } else if (ist.minutesOfDay >= entryEndMin) {
      return {
        status: 'NOT_TRIGGERED',
        statusReason: `Entry ₹${entry} was not triggered before ${call.source === 'LIVE' ? '14:30' : '11:00'} IST`,
      };
    } else {
      return { status: 'PENDING', statusReason: 'Waiting for Entry trigger' };
    }
  }

  // 2) If TRIGGERED: check Target / SL on bars at or after trigger time (and live LTP)
  if (currentStatus === 'TRIGGERED') {
    const triggerMs = triggeredAt ? Date.parse(triggeredAt) : 0;
    const postTriggerBars = todayBars.filter((b) => {
      const m = getIstClock(b.startUtcMs).minutesOfDay;
      return m >= entryStartMin && m <= cfg.HARD_EXIT_MIN && b.startUtcMs >= triggerMs;
    });

    for (const bar of postTriggerBars) {
      const slBreached = call.side === 'BUY' ? bar.low <= sl : bar.high >= sl;
      const targetBreached = call.side === 'BUY' ? bar.high >= target : bar.low <= target;

      // CONSERVATIVE RULE: Same 5-min window breaches BOTH Target & SL => SL_HIT!
      if (slBreached && targetBreached) {
        const res = computeRResult({ side: call.side, entry, exitPrice: sl, risk, costR: cfg.COST_R });
        return {
          status: 'SL_HIT',
          statusReason: `Same 5m window breached both Target & SL — conservatively marked SL_HIT at ₹${sl}`,
          triggeredAt,
          triggerPrice,
          exitTime: new Date(bar.startUtcMs).toISOString(),
          exitPrice: sl,
          ...res,
        };
      }
      if (slBreached) {
        const res = computeRResult({ side: call.side, entry, exitPrice: sl, risk, costR: cfg.COST_R });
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
        const res = computeRResult({ side: call.side, entry, exitPrice: target, risk, costR: cfg.COST_R });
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

    // Also evaluate live LTP between 5-min bar closes
    if (isPositiveFinite(ltp)) {
      const ltpSl = call.side === 'BUY' ? ltp <= sl : ltp >= sl;
      const ltpTarget = call.side === 'BUY' ? ltp >= target : ltp <= target;
      if (ltpSl) {
        const res = computeRResult({ side: call.side, entry, exitPrice: sl, risk, costR: cfg.COST_R });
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
      if (ltpTarget) {
        const res = computeRResult({ side: call.side, entry, exitPrice: target, risk, costR: cfg.COST_R });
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
          : entry;
      const res = computeRResult({ side: call.side, entry, exitPrice: exitPx, risk, costR: cfg.COST_R });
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
  }

  return {
    status: currentStatus,
    statusReason,
    triggeredAt,
    triggerPrice,
  };
}

// ============================================================================
// SECTIONS 10 & 12: LEDGER METRICS, BREAK-EVEN FORMULA & DAY RISK BANNER
// ============================================================================

export function computeLedgerMetricsV3(
  calls: ReadonlyArray<NewsIntradayCall>,
  cfg: NewsDeskQuantConfig = NEWS_DESK_CONFIG
): NewsLedgerMetrics {
  const decided = calls.filter(
    (c) => c.status === 'TARGET_HIT' || c.status === 'SL_HIT' || c.status === 'CLOSED_1515'
  );
  const decidedCount = decided.length;
  const targetHitCount = decided.filter((c) => c.status === 'TARGET_HIT').length;
  const slHitCount = decided.filter((c) => c.status === 'SL_HIT').length;
  const closed1515Count = decided.filter((c) => c.status === 'CLOSED_1515').length;

  const winsCount = decided.filter((c) => c.outcome === 'WIN').length;
  const lossesCount = decided.filter((c) => c.outcome === 'LOSS').length;

  const rrSamples = decided
    .map((c) => c.rr)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  const avgRR =
    rrSamples.length > 0
      ? r2(rrSamples.reduce((acc, v) => acc + v, 0) / rrSamples.length)
      : null;

  // Dynamic break-even win rate from ledger avg R:R: (1 + COST_R) / (1 + avgRR)
  const breakEvenWinRate =
    avgRR !== null ? r2(((1 + cfg.COST_R) / (1 + avgRR)) * 100) : null;

  const netRValues = decided.map((c) => {
    if (typeof c.netR === 'number' && Number.isFinite(c.netR)) return c.netR;
    if (typeof c.grossR === 'number' && Number.isFinite(c.grossR)) return r2(c.grossR - cfg.COST_R);
    if (c.status === 'TARGET_HIT' && typeof c.rr === 'number') return r2(c.rr - cfg.COST_R);
    if (c.status === 'SL_HIT') return r2(-1 - cfg.COST_R);
    return r2(-cfg.COST_R);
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
    costR: cfg.COST_R,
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
      if (typeof c.netR === 'number' && Number.isFinite(c.netR)) return sum + c.netR;
      if (c.status === 'SL_HIT') return sum - 1 - cfg.COST_R;
      if (c.status === 'TARGET_HIT' && typeof c.rr === 'number') return sum + c.rr - cfg.COST_R;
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
