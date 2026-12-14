import type {
  CallHealthStatus,
  EntryConfirmationStatus,
  LiveEntryAvailability,
  LockedMarketSession,
  MarketFilterSnapshot,
  NewsBatchType,
  NewsCallHorizonType,
  NewsCatalystSetup,
  NewsCatalystType,
  NewsEventType,
  NewsSourceTier,
  PricedInVerdict,
  SectionRiskSnapshot,
  SwingMarket,
} from '../src/types.ts';
import {
  getIstClock,
  getPreviousTradingDay,
  isNseTradingDay,
  NEWS_DESK_CONFIG,
  type NewsDeskQuantConfig,
} from './newsDeskConfig.ts';
import {
  extractYahooSplitEvents,
  reconcilePrevCloseAndDayChange,
  unixSecToIstIso,
} from './priceConsistencyGuard.ts';
import {
  computeTrailingSlAfterT1,
  DATA_NOT_AVAILABLE,
  isIndianTradingDay,
} from './proAnalysisRules.ts';

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function getIstDateParts(utcMs: number): {
  year: number;
  month: number;
  day: number;
  dow: number;
  hour: number;
  minute: number;
  minutesOfDay: number;
  dateIso: string;
} {
  const shifted = new Date(utcMs + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dow = shifted.getUTCDay();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    year,
    month,
    day,
    dow,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    dateIso: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

export function isTimestampDuringMarketHoursIst(utcMs: number): boolean {
  const p = getIstDateParts(utcMs);
  if (!isIndianTradingDay(p.year, p.month, p.day)) return false;
  return (
    p.minutesOfDay >= NEWS_DESK_CONFIG.PRE_OPEN_WINDOW_START_MIN &&
    p.minutesOfDay < NEWS_DESK_CONFIG.MARKET_CLOSE_MIN
  );
}

// ============================================================================
// CHANGE 1: STRICT NEWS CLASSIFIER (FILLER BLOCKER v2) + SOURCE TIERS + DEDUP
// ============================================================================

export interface NewsClassificationV2 {
  eventType: NewsEventType;
  catalystType: NewsCatalystType;
  blocked: boolean;
  blockReason?: string;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  yoyPatGrowthPct: number | null;
  qoqPatGrowthPct: number | null;
  yoyRevenueGrowthPct: number | null;
  hasConcreteNumbers: boolean;
}

const BOARD_MEETING_INTIMATION_RX =
  /\b(board meeting|board\s+to\s+meet|date announced|meeting date|results date|earnings date|to consider(?:\s+and\s+approve)?\s+(?:the\s+)?(?:unaudited|audited|financial|quarterly|q[1-4]|fy\d+)?\s*results?|to consider results|results par vichar|schedule of|results schedule|trading window|trading window closure|window closure|closure of trading window|intimation of|prior intimation|earnings call|conference call|analyst meet|investor meet|agm notice|egm notice|annual general meeting notice|postal ballot|book closure|record date intimation|will announce\s+(?:q[1-4]|fy\d+)?\s*results|to declare\s+(?:q[1-4]|fy\d+)?\s*results|set to announce|ahead of q[1-4]|results preview|what to expect from q[1-4])\b/i;

const DEBT_MTN_NCD_LOAN_RX =
  /\b(mtn\b|medium[\s-]?term notes?|ncd\b|non[\s-]?convertible debentures?|debentures?|term loan|loan approval|loan sanction|loan facility|debt raising|raise debt|raises? debt|borrowing limit|commercial paper|bond issue|bonds? issuance|ecb loan|credit facility|refinancing|karz|debt issue)\b/i;

const RUMOUR_SPECULATION_RX =
  /\b(rumou?r|speculation|unconfirmed|sources say|people familiar|reportedly mulling|buzz suggests|afwah|likely to consider|may consider|in talks to|weighs option)\b/i;

const SMALL_ROUTINE_DIVIDEND_RX =
  /\b(interim dividend|final dividend|declares dividend|recommends dividend|dividend of)\b/i;

const SPECIAL_LARGE_DIVIDEND_RX = /\b(special dividend|bumper dividend|jumbo dividend)\b/i;

const UNCONDITIONAL_FILLER_RX =
  /\b(market wrap|closing bell|opening bell|midday wrap|intraday wrap|stocks? to watch|stocks? in focus|stocks? in news|top gainers?|top losers?|buzzing stocks?|live updates|market live|general commentary|market commentary|broker chatter|sector outlook|expert view|sensex (jumps|falls|surges|slumps|hits|rises|climbs)|nifty\s*50?\s*(crosses|hits|jumps|falls|surges|rises|climbs)|what'?s driving (gains|the gains|rally|the rally|rise|the rise|stock|shares)|why .* (shares?|stock) (are |is )?(up|rising|rallying|gaining|falling|down)|here'?s why .* (shares?|stock)|despite weak market|morning bell|trade setup)\b/i;

const NEGATIVE_EVENT_RX =
  /\b(loss widens|net loss|posts loss|swings to loss|profit falls|profit drops|profit declines|profit plunges|profit slumps|pat falls|pat drops|pat declines|pat down|pat slips|revenue falls|revenue drops|revenue declines|misses estimates|below estimates|downgrade|downgraded|cuts target|slashed target|underperform|sell rating|reduce rating|fraud|scam|default|insolvency|bankruptcy|nclt|sebi ban|sebi penalty|raid|ed raid|it raid|income tax raid|show cause|demand order|gst demand|tax demand|penalty order|adjudication order|warning letter|usfda warning|import alert|form 483|observations|oai|plant shutdown|fire at plant|resigns abruptly|auditor resigns|pledge invoked|promoter sells|stake sale at discount|block deal at discount)\b/i;

const ORDER_WIN_RX =
  /\b(order win|order book|order inflow|(?:wins?|bags?|secures?|receives?|clinches?)[\s\w₹,.+-]{0,42}(?:order|contract|project|deal|tender)|bagged|awarded|contract worth|contracts? worth|new contract|tender|project win|deal worth|letter of award|loa\b|work order|epc order|mou worth|signed mou|supply agreement|l1 bidder)\b/i;

const APPROVAL_RX =
  /\b(usfda approval|fda approval|receives? approval|gets? approval|gets? nod|receives? nod|regulatory approval|final approval|tentative approval|clearance from|clears inspection|eir received|sebi approval|rbi approval|dcgi approval|approved by|commercial production|commissioned|new plant|capex approval|capacity expansion|license granted|licence granted|patent granted)\b/i;

const CORPORATE_ACTION_RX =
  /\b(buyback|share buyback|bonus issue|bonus shares|stock split|sub-division|special dividend|acquires|acquisition of|merger with|demerger|joint venture|strategic partnership)\b/i;

const BROKERAGE_UPGRADE_RX =
  /\b(upgrade[ds]? to buy|upgrades? stock|upgraded to outperform|upgraded to overweight|raises? target price|hikes? target price|target price raised|initiates? coverage with buy|reiterates? buy|brokerage upgrade)\b/i;

const MGMT_CHANGE_RX =
  /\b(appoints? new ceo|appoints? md|new ceo|new managing director|ceo appointed|md & ceo|leadership change|board appoints|cfo appointed|ceo resigns|md resigns)\b/i;

const RESULTS_KEYWORD_RX =
  /\b(q1|q2|q3|q4|fy\d{2}|net profit|pat\b|ebitda|quarterly results|financial results|earnings|revenue|topline|bottomline)\b/i;

function extractSignedGrowthPct(text: string, metricPattern: RegExp, periodPattern?: RegExp): number | null {
  const sentences = text.split(/[;|,.]\s+/);
  for (const seg of sentences) {
    if (!metricPattern.test(seg)) continue;
    if (periodPattern && !periodPattern.test(seg)) continue;

    // Match directional words with % e.g. "PAT up 24% YoY", "net profit jumps 18.5%", "PAT declines 12%"
    const posMatch = seg.match(
      /\b(?:up|rises?|rose|jumps?|jumped|surges?|surged|grows?|grew|growth of|higher by|gains?|gained|climbs?|climbed|expands?|expanded|increases?|increased|soars?|soared|\+)\s*(?:by\s+)?(\d+(?:\.\d+)?)\s*%/i
    );
    if (posMatch) {
      const val = Number(posMatch[1]);
      if (Number.isFinite(val)) return r2(val);
    }

    const negMatch = seg.match(
      /\b(?:down|falls?|fell|drops?|dropped|declines?|declined|slips?|slipped|slumps?|slumped|plunges?|plunged|dips?|dipped|contracts?|contracted|lower by|shrinks?|shrank|-)\s*(?:by\s+)?(\d+(?:\.\d+)?)\s*%/i
    );
    if (negMatch) {
      const val = Number(negMatch[1]);
      if (Number.isFinite(val)) return r2(-Math.abs(val));
    }

    // Match "% YoY jump/growth/rise" or "% fall/decline"
    const pctFirstPos = seg.match(
      /(\d+(?:\.\d+)?)\s*%\s*(?:yoy|qoq|y-o-y|q-o-q)?\s*(?:jump|surge|rise|growth|gain|increase|higher|up)/i
    );
    if (pctFirstPos) {
      const val = Number(pctFirstPos[1]);
      if (Number.isFinite(val)) return r2(val);
    }

    const pctFirstNeg = seg.match(
      /(\d+(?:\.\d+)?)\s*%\s*(?:yoy|qoq|y-o-y|q-o-q)?\s*(?:fall|drop|decline|slump|dip|lower|down|contraction)/i
    );
    if (pctFirstNeg) {
      const val = Number(pctFirstNeg[1]);
      if (Number.isFinite(val)) return r2(-Math.abs(val));
    }
  }
  return null;
}

export function classifyNewsEventV2(headline: string, summary = ''): NewsClassificationV2 {
  const rawTitle = (headline || '').trim();
  const combined = `${rawTitle} ${summary || ''}`.trim();

  if (rawTitle.length < 18 || UNCONDITIONAL_FILLER_RX.test(rawTitle)) {
    return {
      eventType: 'OTHER',
      catalystType: 'Market Catalyst',
      blocked: true,
      blockReason: 'Filler / market wrap / non-catalyst headline blocked.',
      sentiment: 'NEUTRAL',
      yoyPatGrowthPct: null,
      qoqPatGrowthPct: null,
      yoyRevenueGrowthPct: null,
      hasConcreteNumbers: false,
    };
  }

  // 1. STRICT BOARD MEETING / SCHEDULE / TRADING WINDOW BLOCKER (e.g. ULTRACEMCO "Q3 FY27 Board Meeting Date")
  if (BOARD_MEETING_INTIMATION_RX.test(combined)) {
    return {
      eventType: 'BOARD_MEETING_INTIMATION',
      catalystType: 'Market Catalyst',
      blocked: true,
      blockReason:
        'BOARD_MEETING_INTIMATION / schedule / trading window closure — date announcement is never a tradeable catalyst.',
      sentiment: 'NEUTRAL',
      yoyPatGrowthPct: null,
      qoqPatGrowthPct: null,
      yoyRevenueGrowthPct: null,
      hasConcreteNumbers: false,
    };
  }

  // 2. STRICT NEGATIVE NEWS BLOCKER (no BUY on negative news, no shorting)
  if (NEGATIVE_EVENT_RX.test(combined)) {
    return {
      eventType: RESULTS_KEYWORD_RX.test(combined) ? 'RESULTS' : 'OTHER',
      catalystType: 'Market Catalyst',
      blocked: true,
      blockReason: 'Negative / adverse corporate news — BUY calls strictly blocked.',
      sentiment: 'NEGATIVE',
      yoyPatGrowthPct: extractSignedGrowthPct(combined, /\b(pat|net profit|profit|earnings)\b/i),
      qoqPatGrowthPct: extractSignedGrowthPct(combined, /\b(pat|net profit|profit|earnings)\b/i, /\b(qoq|q-o-q|sequential)\b/i),
      yoyRevenueGrowthPct: extractSignedGrowthPct(combined, /\b(revenue|sales|income|topline)\b/i),
      hasConcreteNumbers: false,
    };
  }

  // 2B. PART 3 EXPANDED BLOCKER: Debt / MTN / NCD / Loan approvals, Rumours/Speculation, Small routine dividend
  if (DEBT_MTN_NCD_LOAN_RX.test(combined)) {
    return {
      eventType: 'OTHER',
      catalystType: 'Market Catalyst',
      blocked: true,
      blockReason: 'Debt / MTN / NCD / Loan approval blocked — not a direct positive earnings catalyst.',
      sentiment: 'NEUTRAL',
      yoyPatGrowthPct: null,
      qoqPatGrowthPct: null,
      yoyRevenueGrowthPct: null,
      hasConcreteNumbers: false,
    };
  }

  if (RUMOUR_SPECULATION_RX.test(combined)) {
    return {
      eventType: 'OTHER',
      catalystType: 'Market Catalyst',
      blocked: true,
      blockReason: 'Unconfirmed rumour / speculation blocked — verified news only.',
      sentiment: 'NEUTRAL',
      yoyPatGrowthPct: null,
      qoqPatGrowthPct: null,
      yoyRevenueGrowthPct: null,
      hasConcreteNumbers: false,
    };
  }

  if (SMALL_ROUTINE_DIVIDEND_RX.test(combined) && !SPECIAL_LARGE_DIVIDEND_RX.test(combined)) {
    return {
      eventType: 'CORPORATE_ACTION',
      catalystType: 'Corporate Action',
      blocked: true,
      blockReason: 'Small / routine dividend announcement blocked — insufficient catalyst size.',
      sentiment: 'NEUTRAL',
      yoyPatGrowthPct: null,
      qoqPatGrowthPct: null,
      yoyRevenueGrowthPct: null,
      hasConcreteNumbers: false,
    };
  }

  // 3. ORDER WIN
  if (ORDER_WIN_RX.test(combined)) {
    return {
      eventType: 'ORDER_WIN',
      catalystType: 'Order Win',
      blocked: false,
      sentiment: 'POSITIVE',
      yoyPatGrowthPct: null,
      qoqPatGrowthPct: null,
      yoyRevenueGrowthPct: null,
      hasConcreteNumbers: /\b(rs\.?|₹|\$|cr|crore|million|billion)\s*\d+/i.test(combined),
    };
  }

  // 4. RESULTS — MUST HAVE ACTUAL NUMBERS (PAT / Revenue YoY or QoQ) AND CLEARLY POSITIVE GROWTH
  if (RESULTS_KEYWORD_RX.test(combined)) {
    const yoyPat = extractSignedGrowthPct(
      combined,
      /\b(pat|net profit|profit|earnings|ebitda)\b/i,
      /\b(yoy|y-o-y|year-on-year)\b/i
    ) ?? extractSignedGrowthPct(combined, /\b(pat|net profit|profit|earnings|ebitda)\b/i);

    const qoqPat = extractSignedGrowthPct(
      combined,
      /\b(pat|net profit|profit|earnings|ebitda)\b/i,
      /\b(qoq|q-o-q|sequential|previous quarter)\b/i
    );

    const yoyRev =
      extractSignedGrowthPct(combined, /\b(revenue|sales|income|topline)\b/i, /\b(yoy|y-o-y|year-on-year)\b/i) ??
      extractSignedGrowthPct(combined, /\b(revenue|sales|income|topline)\b/i);

    const hasNumericGrowth = yoyPat !== null || qoqPat !== null || yoyRev !== null;
    const isNegativeOrFlat =
      (yoyPat !== null && yoyPat <= 0) ||
      (yoyPat === null && qoqPat !== null && qoqPat <= 0) ||
      (yoyPat === null && qoqPat === null && yoyRev !== null && yoyRev <= 0);
    const clearlyPositive =
      (yoyPat !== null && yoyPat >= 5 && (qoqPat === null || qoqPat >= 0)) ||
      (yoyPat === null && qoqPat !== null && qoqPat >= 5) ||
      (yoyPat === null && qoqPat === null && yoyRev !== null && yoyRev >= 8);

    if (!hasNumericGrowth) {
      return {
        eventType: 'RESULTS',
        catalystType: 'Market Catalyst',
        blocked: true,
        blockReason:
          'RESULTS headline lacks actual YoY/QoQ PAT or Revenue growth numbers — blocked to prevent non-earnings false calls.',
        sentiment: 'NEUTRAL',
        yoyPatGrowthPct: null,
        qoqPatGrowthPct: null,
        yoyRevenueGrowthPct: null,
        hasConcreteNumbers: false,
      };
    }

    if (isNegativeOrFlat || !clearlyPositive) {
      return {
        eventType: 'RESULTS',
        catalystType: 'Market Catalyst',
        blocked: true,
        blockReason: `RESULTS growth not clearly positive (PAT YoY: ${yoyPat ?? 'N/A'}%, QoQ: ${qoqPat ?? 'N/A'}%, Rev: ${yoyRev ?? 'N/A'}%) — blocked.`,
        sentiment: isNegativeOrFlat ? 'NEGATIVE' : 'NEUTRAL',
        yoyPatGrowthPct: yoyPat,
        qoqPatGrowthPct: qoqPat,
        yoyRevenueGrowthPct: yoyRev,
        hasConcreteNumbers: true,
      };
    }

    return {
      eventType: 'RESULTS',
      catalystType: 'Strong Results',
      blocked: false,
      sentiment: 'POSITIVE',
      yoyPatGrowthPct: yoyPat,
      qoqPatGrowthPct: qoqPat,
      yoyRevenueGrowthPct: yoyRev,
      hasConcreteNumbers: true,
    };
  }

  // 5. APPROVAL
  if (APPROVAL_RX.test(combined)) {
    return {
      eventType: 'APPROVAL',
      catalystType: 'Approval / Expansion',
      blocked: false,
      sentiment: 'POSITIVE',
      yoyPatGrowthPct: null,
      qoqPatGrowthPct: null,
      yoyRevenueGrowthPct: null,
      hasConcreteNumbers: false,
    };
  }

  // 6. CORPORATE ACTION (bonus/split/buyback/dividend)
  if (CORPORATE_ACTION_RX.test(combined)) {
    return {
      eventType: 'CORPORATE_ACTION',
      catalystType: 'Corporate Action',
      blocked: false,
      sentiment: 'POSITIVE',
      yoyPatGrowthPct: null,
      qoqPatGrowthPct: null,
      yoyRevenueGrowthPct: null,
      hasConcreteNumbers: /\b\d+(?:\.\d+)?\s*(?:%|rs\.?|₹|cr|crore|:\s*\d+)/i.test(combined),
    };
  }

  // 7. BROKERAGE UPGRADE
  if (BROKERAGE_UPGRADE_RX.test(combined)) {
    return {
      eventType: 'BROKERAGE_UPGRADE',
      catalystType: 'Breakout / Upgrade',
      blocked: false,
      sentiment: 'POSITIVE',
      yoyPatGrowthPct: null,
      qoqPatGrowthPct: null,
      yoyRevenueGrowthPct: null,
      hasConcreteNumbers: /\b(?:rs\.?|₹)\s*\d+/i.test(combined),
    };
  }

  // 8. MANAGEMENT CHANGE
  if (MGMT_CHANGE_RX.test(combined)) {
    return {
      eventType: 'MGMT_CHANGE',
      catalystType: 'Market Catalyst',
      blocked: true,
      blockReason: 'Management change headline requires manual review — not auto-qualified as Strong Buy.',
      sentiment: 'NEUTRAL',
      yoyPatGrowthPct: null,
      qoqPatGrowthPct: null,
      yoyRevenueGrowthPct: null,
      hasConcreteNumbers: false,
    };
  }

  // 9. OTHER (generic chatter / price commentary -> blocked)
  return {
    eventType: 'OTHER',
    catalystType: 'Market Catalyst',
    blocked: true,
    blockReason: 'No concrete corporate catalyst detected (classified as OTHER).',
    sentiment: 'NEUTRAL',
    yoyPatGrowthPct: null,
    qoqPatGrowthPct: null,
    yoyRevenueGrowthPct: null,
    hasConcreteNumbers: false,
  };
}

export function getNewsSourceTier(sourceName: string, url = ''): {
  tier: NewsSourceTier;
  priority: number; // 1 = highest (exchange filing), 2 = tier-1 media, 3 = aggregator
} {
  const s = `${sourceName} ${url}`.toLowerCase();
  if (
    /\b(nse india|bse india|nseindia|bseindia|nse filing|bse filing|exchange filing|corporate announcement)\b/i.test(
      s
    ) ||
    s.includes('nseindia.com') ||
    s.includes('bseindia.com')
  ) {
    return { tier: 'EXCHANGE_FILING', priority: 1 };
  }
  if (
    /\b(reuters|economic times|et markets|etmarkets|economictimes|business standard|business-standard|moneycontrol|livemint|mint|cnbc|bloomberg|financial express|hindu businessline|thehindubusinessline|pti)\b/i.test(
      s
    )
  ) {
    return { tier: 'TIER1_MEDIA', priority: 2 };
  }
  return { tier: 'AGGREGATOR', priority: 3 };
}

function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '0.0.0.0' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h === '169.254.169.254' ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h) ||
      h.startsWith('[') ||
      h.includes(':')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function resolveOriginalNewsUrl(
  rawUrl: string,
  fallbackPublisherUrl?: string
): Promise<string> {
  const cleanRaw = (rawUrl || '').trim();
  if (!cleanRaw || !isPublicHttpUrl(cleanRaw)) {
    return fallbackPublisherUrl && isPublicHttpUrl(fallbackPublisherUrl) ? fallbackPublisherUrl : '';
  }

  let parsed: URL;
  try {
    parsed = new URL(cleanRaw);
  } catch {
    return '';
  }

  // Already a direct publisher URL (not a Google News redirect)
  if (!parsed.hostname.includes('news.google.com')) {
    return cleanRaw;
  }

  // Try following HTTP redirect safely with short timeout
  try {
    const res = await fetch(cleanRaw, {
      method: 'HEAD',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)',
      },
      signal: AbortSignal.timeout(2500),
    });
    if (res.url && isPublicHttpUrl(res.url) && !res.url.includes('news.google.com')) {
      return res.url;
    }
  } catch {
    // Fall through cleanly
  }

  // If Google News JS-redirect kept news.google.com, prefer the verified publisher URL from RSS <source url="...">
  if (fallbackPublisherUrl && isPublicHttpUrl(fallbackPublisherUrl)) {
    return fallbackPublisherUrl;
  }
  return cleanRaw;
}

export interface DeduplicatableNewsItem {
  title: string;
  sourceName: string;
  link: string;
  publisherUrl?: string;
  publishedAt: string;
  publishedMs: number;
  ageHours: number;
  sourceTier?: NewsSourceTier;
  sourcePriority?: number;
}

function storyFingerprint(title: string): string {
  const stopWords = new Set([
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'after', 'amid',
    'shares', 'stock', 'ltd', 'limited', 'india', 'nse', 'bse', 'says', 'announces', 'reports',
  ]);
  const tokens = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !stopWords.has(t))
    .slice(0, 7);
  return tokens.sort().join('|');
}

export function deduplicateNewsStories<T extends DeduplicatableNewsItem>(items: T[]): T[] {
  const groups = new Map<string, T>();

  for (const item of items) {
    const fp = storyFingerprint(item.title);
    if (!fp) continue;
    const tierInfo = getNewsSourceTier(item.sourceName, item.link || item.publisherUrl);
    const enriched: T = {
      ...item,
      sourceTier: tierInfo.tier,
      sourcePriority: tierInfo.priority,
    };

    const existing = groups.get(fp);
    if (!existing) {
      groups.set(fp, enriched);
      continue;
    }

    // ALWAYS keep the EARLIEST publish time across all sources covering the same story!
    const earliestMs = Math.min(existing.publishedMs, enriched.publishedMs);
    const earliestAt = new Date(earliestMs).toISOString();
    const earliestAgeHours = Math.min(existing.ageHours, enriched.ageHours);

    // Prefer higher-authority source tier (EXCHANGE_FILING > TIER1_MEDIA > AGGREGATOR), else earliest
    const existingPrio = existing.sourcePriority ?? 3;
    const newPrio = enriched.sourcePriority ?? 3;
    const winner = newPrio < existingPrio ? enriched : existing;

    groups.set(fp, {
      ...winner,
      publishedMs: earliestMs,
      publishedAt: earliestAt,
      ageHours: earliestAgeHours,
    });
  }

  return Array.from(groups.values());
}

// ============================================================================
// CHANGE 2: PRICED-IN GUARD v2 ("DID THE MOVE ALREADY HAPPEN?")
// ============================================================================

export interface PricedInInput {
  priceAtNewsP0: number | null;
  latestOrPreOpenP1: number | null;
  prevClose: number;
  dayMovePct: number;
  atr14: number;
  publishedAtIso: string;
  nowMs?: number;
  isMarketHoursNews?: boolean;
  config?: NewsDeskQuantConfig;
}

export interface PricedInEvaluation {
  verdict: PricedInVerdict;
  allowed: boolean;
  pullbackOnly: boolean;
  priceAtNewsP0: number | null;
  latestOrPreOpenP1: number | null;
  moveSinceNewsPct: number | null;
  gapPct: number | null;
  dayMovePct: number;
  atrPct: number;
  isMarketHoursNews: boolean;
  reason: string;
}

export function evaluatePricedInGuardV2(input: PricedInInput): PricedInEvaluation {
  const cfg = input.config ?? NEWS_DESK_CONFIG;
  const p0 =
    typeof input.priceAtNewsP0 === 'number' && Number.isFinite(input.priceAtNewsP0) && input.priceAtNewsP0 > 0
      ? r2(input.priceAtNewsP0)
      : null;
  const p1 =
    typeof input.latestOrPreOpenP1 === 'number' &&
    Number.isFinite(input.latestOrPreOpenP1) &&
    input.latestOrPreOpenP1 > 0
      ? r2(input.latestOrPreOpenP1)
      : null;
  const prevClose =
    typeof input.prevClose === 'number' && Number.isFinite(input.prevClose) && input.prevClose > 0
      ? r2(input.prevClose)
      : 0;

  const refPrice = p1 ?? p0 ?? prevClose;
  const atrPct = refPrice > 0 && input.atr14 > 0 ? r2((input.atr14 / refPrice) * 100) : 0;

  const moveSinceNewsPct = p0 !== null && p1 !== null ? r2(((p1 - p0) / p0) * 100) : null;
  const gapPct = prevClose > 0 && p1 !== null ? r2(((p1 - prevClose) / prevClose) * 100) : null;
  const dayMovePct = r2(input.dayMovePct || 0);

  const pubMs = Date.parse(input.publishedAtIso);
  const isMarketHoursNews =
    typeof input.isMarketHoursNews === 'boolean'
      ? input.isMarketHoursNews
      : !Number.isNaN(pubMs) && isTimestampDuringMarketHoursIst(pubMs);

  // 1. NEWS_IGNORED: stock moved AGAINST positive news by > 1% (e.g. ULTRACEMCO -1.65%)
  if (
    (moveSinceNewsPct !== null && moveSinceNewsPct <= cfg.NEWS_IGNORED_DROP_PCT) ||
    dayMovePct <= cfg.NEWS_IGNORED_DROP_PCT
  ) {
    const worstMove =
      moveSinceNewsPct !== null ? Math.min(moveSinceNewsPct, dayMovePct) : dayMovePct;
    return {
      verdict: 'NEWS_IGNORED',
      allowed: false,
      pullbackOnly: false,
      priceAtNewsP0: p0,
      latestOrPreOpenP1: p1,
      moveSinceNewsPct,
      gapPct,
      dayMovePct,
      atrPct,
      isMarketHoursNews,
      reason: `NEWS_IGNORED — stock moved against the news (${worstMove.toFixed(2)}% <= ${cfg.NEWS_IGNORED_DROP_PCT}%). Market is rejecting the news.`,
    };
  }

  const effectiveAtrPct = atrPct > 0 ? atrPct : 2.0;
  const pricedInMoveLimit = r2(cfg.PRICED_IN_INTRADAY_ATR_MULT * effectiveAtrPct);
  const partialMoveLimit = r2(cfg.PRICED_IN_PARTIAL_ATR_MULT * effectiveAtrPct);
  const pricedInGapLimit = r2(cfg.PRICED_IN_GAP_ATR_MULT * effectiveAtrPct);

  const effectiveMove = moveSinceNewsPct ?? gapPct ?? dayMovePct;

  // 2. PRICED_IN:
  // - Market-hours news with move_since_news% >= 0.6 * ATR%
  // - OR gap% >= 1.2 * ATR%
  // - OR move_since_news% >= 0.6 * ATR% (already consumed >= 60% of full session ATR before entry)
  if (
    (gapPct !== null && gapPct >= pricedInGapLimit) ||
    (moveSinceNewsPct !== null && moveSinceNewsPct >= pricedInMoveLimit) ||
    (isMarketHoursNews && effectiveMove >= pricedInMoveLimit)
  ) {
    return {
      verdict: 'PRICED_IN',
      allowed: false,
      pullbackOnly: false,
      priceAtNewsP0: p0,
      latestOrPreOpenP1: p1,
      moveSinceNewsPct,
      gapPct,
      dayMovePct,
      atrPct,
      isMarketHoursNews,
      reason: `PRICED_IN — move (${effectiveMove >= 0 ? '+' : ''}${effectiveMove.toFixed(2)}%) or gap (${gapPct !== null ? `${gapPct >= 0 ? '+' : ''}${gapPct.toFixed(2)}%` : DATA_NOT_AVAILABLE}) already exceeds ATR limit (${pricedInMoveLimit.toFixed(2)}% / ${pricedInGapLimit.toFixed(2)}%). Rejected.`,
    };
  }

  // 3. PARTIAL: move between 0.3 x ATR% and 0.6 x ATR% => pullback entry only, NO CMP chase
  if (effectiveMove >= partialMoveLimit) {
    return {
      verdict: 'PARTIAL',
      allowed: true,
      pullbackOnly: true,
      priceAtNewsP0: p0,
      latestOrPreOpenP1: p1,
      moveSinceNewsPct,
      gapPct,
      dayMovePct,
      atrPct,
      isMarketHoursNews,
      reason: `PARTIAL — stock already moved +${effectiveMove.toFixed(2)}% (${partialMoveLimit.toFixed(2)}%–${pricedInMoveLimit.toFixed(2)}% ATR band). Pullback entry only, no CMP chase.`,
    };
  }

  // 4. FRESH: move < 0.3 x ATR% in news direction => allowed
  return {
    verdict: 'FRESH',
    allowed: true,
    pullbackOnly: false,
    priceAtNewsP0: p0,
    latestOrPreOpenP1: p1,
    moveSinceNewsPct,
    gapPct,
    dayMovePct,
    atrPct,
    isMarketHoursNews,
    reason: `FRESH — move since news (${effectiveMove >= 0 ? '+' : ''}${effectiveMove.toFixed(2)}%) is under 0.3x ATR (${partialMoveLimit.toFixed(2)}%).`,
  };
}

// ============================================================================
// CHANGE 4: INTRADAY FEASIBILITY GATE (KEEP SWING FORMULAS UNCHANGED)
// ============================================================================

export interface IntradayGateInput {
  swingRisk: SectionRiskSnapshot;
  atr14: number;
  passesSwingRules: boolean;
  entryOverridePrice?: number | null;
  pullbackOnly?: boolean;
  config?: NewsDeskQuantConfig;
}

export interface IntradayGateResult {
  accepted: boolean;
  callHorizonType: NewsCallHorizonType | 'REJECTED';
  retaggedFromIntraday: boolean;
  entryMin: number;
  entryMax: number;
  entryMid: number;
  stopLoss: number;
  target1: number;
  target2: number;
  riskReward: string;
  rrValue: number;
  holdingWindow: string;
  expiryDays: number;
  slLogic: string;
  targetLogic: string;
  gateReason: string;
}

export function evaluateIntradayFeasibilityGate(input: IntradayGateInput): IntradayGateResult {
  const cfg = input.config ?? NEWS_DESK_CONFIG;
  const { swingRisk, atr14, passesSwingRules, entryOverridePrice, pullbackOnly } = input;

  // If live pre-open price is provided (Change 3), recompute Entry Zone around it (unless PARTIAL pullback-only)
  let entryMin = swingRisk.entryMin;
  let entryMax = swingRisk.entryMax;
  if (
    !pullbackOnly &&
    typeof entryOverridePrice === 'number' &&
    Number.isFinite(entryOverridePrice) &&
    entryOverridePrice > 0
  ) {
    entryMin = r2(entryOverridePrice * 0.996);
    entryMax = r2(entryOverridePrice * 1.004);
  }
  const entryMid = r2((entryMin + entryMax) / 2);

  const safeAtr = Math.max(0.01, atr14);
  const rawT1Dist = r2(swingRisk.target1 - entryMid);
  const rawSlDist = r2(entryMid - swingRisk.stopLoss);

  const maxAllowedT1Dist = r2(cfg.INTRADAY_MAX_T1_ATR_MULT * safeAtr);
  const maxAllowedSlDist = r2(cfg.INTRADAY_MAX_SL_ATR_MULT * safeAtr);

  // Intraday adjusted levels per Change 4:
  // SL = max(rule-2 SL, Entry - 1.0 x ATR14) (tighter of the two)
  // T2 capped at Entry + 1.5 x ATR14
  const intradaySl = r2(Math.max(swingRisk.stopLoss, entryMid - cfg.INTRADAY_TIGHT_SL_ATR_MULT * safeAtr));
  const intradayRisk = r2(entryMid - intradaySl);
  const intradayT1 = intradayRisk > 0 ? r2(entryMid + 1.5 * intradayRisk) : r2(entryMid);
  const intradayT2 = r2(Math.min(swingRisk.target2, entryMid + cfg.INTRADAY_MAX_T2_ATR_MULT * safeAtr));

  const intradayT1Dist = r2(intradayT1 - entryMid);
  const intradaySlDist = r2(entryMid - intradaySl);
  const blendedTarget = 0.3 * intradayT1 + 0.7 * intradayT2;
  const intradayRrValue = intradayRisk > 0 ? r2((blendedTarget - entryMid) / intradayRisk) : 0;

  const intradayHierarchyValid =
    intradaySl > 0 &&
    intradaySl < entryMin &&
    entryMin <= entryMax &&
    entryMax < intradayT1 &&
    intradayT1 < intradayT2;

  // Reject intraday if raw swing T1 > 1.0*ATR14 or raw SL > 1.2*ATR14 or capped intraday T1 > 1.0*ATR14 or R:R < 1.5
  const failsRawT1 = rawT1Dist > maxAllowedT1Dist;
  const failsRawSl = rawSlDist > maxAllowedSlDist;
  const failsIntradayT1 = intradayT1Dist > maxAllowedT1Dist;
  const failsIntradaySl = intradaySlDist > maxAllowedSlDist;
  const failsRr = intradayRrValue < cfg.INTRADAY_MIN_RR_AFTER_CAPS;

  if (
    !failsRawT1 &&
    !failsRawSl &&
    !failsIntradayT1 &&
    !failsIntradaySl &&
    !failsRr &&
    intradayHierarchyValid
  ) {
    return {
      accepted: true,
      callHorizonType: 'INTRADAY',
      retaggedFromIntraday: false,
      entryMin,
      entryMax,
      entryMid,
      stopLoss: intradaySl,
      target1: intradayT1,
      target2: intradayT2,
      riskReward: `1 : ${intradayRrValue.toFixed(1)}`,
      rrValue: intradayRrValue,
      holdingWindow: 'Intraday (09:15 AM → 03:30 PM)',
      expiryDays: 1,
      slLogic: `Intraday tighter SL = max(Rule-2 SL, Entry − 1.0×ATR14) · Dist ${intradaySlDist} <= 1.2×ATR`,
      targetLogic: `Intraday T1 (${intradayT1}) <= 1.0×ATR14 · T2 capped at Entry + 1.5×ATR14 (${intradayT2}) · R:R 1:${intradayRrValue.toFixed(1)}`,
      gateReason: 'Passed Intraday ATR feasibility gate.',
    };
  }

  const failReasons: string[] = [];
  if (failsRawT1 || failsIntradayT1) {
    failReasons.push(`T1 dist (${Math.max(rawT1Dist, intradayT1Dist)}) > 1.0×ATR14 (${maxAllowedT1Dist})`);
  }
  if (failsRawSl || failsIntradaySl) {
    failReasons.push(`SL dist (${Math.max(rawSlDist, intradaySlDist)}) > 1.2×ATR14 (${maxAllowedSlDist})`);
  }
  if (failsRr) {
    failReasons.push(`capped R:R (1:${intradayRrValue.toFixed(1)}) < 1:${cfg.INTRADAY_MIN_RR_AFTER_CAPS}`);
  }
  if (!intradayHierarchyValid) {
    failReasons.push('capped intraday level hierarchy invalid');
  }

  // NOT dropped silently: re-tag as SWING (10–48 day expiry) ONLY if it passes ALL Swing rules!
  if (
    passesSwingRules &&
    swingRisk.levelsValid &&
    swingRisk.expiryDays >= 10 &&
    swingRisk.expiryDays <= 48
  ) {
    const swingRrNum = Number((swingRisk.riskReward.split(':')[1] || '0').trim()) || 0;
    return {
      accepted: true,
      callHorizonType: 'SWING',
      retaggedFromIntraday: true,
      entryMin: swingRisk.entryMin,
      entryMax: swingRisk.entryMax,
      entryMid: swingRisk.entryMid ?? r2((swingRisk.entryMin + swingRisk.entryMax) / 2),
      stopLoss: swingRisk.stopLoss,
      target1: swingRisk.target1,
      target2: swingRisk.target2,
      riskReward: swingRisk.riskReward,
      rrValue: swingRrNum,
      holdingWindow: swingRisk.holdingWindow,
      expiryDays: swingRisk.expiryDays,
      slLogic: swingRisk.slLogic,
      targetLogic: swingRisk.targetLogic,
      gateReason: `Re-tagged SWING (${swingRisk.expiryDays}d): failed Intraday ATR gate (${failReasons.join('; ')}), passed all Swing rules.`,
    };
  }

  return {
    accepted: false,
    callHorizonType: 'REJECTED',
    retaggedFromIntraday: false,
    entryMin: swingRisk.entryMin,
    entryMax: swingRisk.entryMax,
    entryMid: swingRisk.entryMid ?? entryMid,
    stopLoss: swingRisk.stopLoss,
    target1: swingRisk.target1,
    target2: swingRisk.target2,
    riskReward: swingRisk.riskReward,
    rrValue: 0,
    holdingWindow: swingRisk.holdingWindow,
    expiryDays: swingRisk.expiryDays,
    slLogic: swingRisk.slLogic,
    targetLogic: swingRisk.targetLogic,
    gateReason: `Rejected: failed Intraday ATR gate (${failReasons.join('; ')}) and did not pass full Swing rules.`,
  };
}

// ============================================================================
// LIVE MARKET NEWS: LATE-VIEWER MOVE-REMAINING GUARD + BTST / SHORT SWING
// ============================================================================

export function computeBtstWindowDates(nowMs: number = Date.now()): {
  nextTradingDayLabel: string;
  nextTradingDateIso: string;
  nextMorningReviewAtIso: string;
  nextSessionCloseAtIso: string;
} {
  const ist = getIstDateParts(nowMs);
  let d = new Date(Date.UTC(ist.year, ist.month - 1, ist.day + 1));
  for (let i = 0; i < 10; i++) {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    if (isIndianTradingDay(y, m, day)) {
      const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
      const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1];
      const nextTradingDayLabel = `${weekday}, ${String(day).padStart(2, '0')} ${mon}`;
      const nextTradingDateIso = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const reviewUtcMs = Date.UTC(y, m - 1, day, 10, 30, 0, 0) - IST_OFFSET_MS;
      const closeUtcMs = Date.UTC(y, m - 1, day, 15, 30, 0, 0) - IST_OFFSET_MS;
      return {
        nextTradingDayLabel,
        nextTradingDateIso,
        nextMorningReviewAtIso: new Date(reviewUtcMs).toISOString(),
        nextSessionCloseAtIso: new Date(closeUtcMs).toISOString(),
      };
    }
    d = new Date(Date.UTC(y, m - 1, day + 1));
  }
  const fallbackIso = new Date(nowMs + 24 * 60 * 60 * 1000).toISOString();
  return {
    nextTradingDayLabel: 'Next Trading Day',
    nextTradingDateIso: fallbackIso.slice(0, 10),
    nextMorningReviewAtIso: fallbackIso,
    nextSessionCloseAtIso: fallbackIso,
  };
}

export interface LiveEntryAvailabilityInput {
  entryMin: number;
  entryMax: number;
  entryMid: number;
  stopLoss: number;
  target1: number;
  priceAtNewsP0: number | null;
  livePrice: number;
  dayMovePct: number;
  atr14: number;
  t1HitAt?: string;
  isClosed?: boolean;
  nowMs?: number;
  entryWindowStartAt?: string;
  pullbackEntryOnly?: boolean;
  config?: NewsDeskQuantConfig;
}

export interface LiveEntryAvailabilityResult {
  availability: LiveEntryAvailability;
  reason: string;
  moveSinceNewsPct: number | null;
  t1ProgressPct: number | null;
  remainingToT1Pct: number | null;
}

/**
 * Deterministic Late-Viewer Entry Guard ("10 AM news viewed at 12 PM"):
 * Locked Entry/SL/T1/T2 NEVER move upward to chase price.
 * Returns ENTRY_OPEN only when sufficient move remains; otherwise PULLBACK_ONLY or ENTRY_MISSED_MOVE_DONE.
 */
export function evaluateLiveEntryAvailability(
  input: LiveEntryAvailabilityInput
): LiveEntryAvailabilityResult {
  const cfg = input.config ?? NEWS_DESK_CONFIG;
  const nowMs = input.nowMs ?? Date.now();
  const p = input.livePrice;
  const p0 =
    typeof input.priceAtNewsP0 === 'number' && Number.isFinite(input.priceAtNewsP0) && input.priceAtNewsP0 > 0
      ? r2(input.priceAtNewsP0)
      : null;

  const moveSinceNewsPct = p0 !== null && p > 0 ? r2(((p - p0) / p0) * 100) : null;
  const t1Span = input.target1 - input.entryMid;
  const t1ProgressPct =
    t1Span > 0 && p > 0 ? r2(((p - input.entryMid) / t1Span) * 100) : null;
  const remainingToT1Pct = p > 0 && input.target1 > 0 ? r2(((input.target1 - p) / p) * 100) : null;

  if (input.isClosed) {
    return {
      availability: 'CLOSED',
      reason: 'Call closed — no fresh entry.',
      moveSinceNewsPct,
      t1ProgressPct,
      remainingToT1Pct,
    };
  }

  if (input.entryWindowStartAt) {
    const startMs = Date.parse(input.entryWindowStartAt);
    if (!Number.isNaN(startMs) && nowMs < startMs) {
      return {
        availability: 'WAITING_OPEN',
        reason: 'Waiting for market open window before entry.',
        moveSinceNewsPct,
        t1ProgressPct,
        remainingToT1Pct,
      };
    }
  }

  // Already hit T1 or SL -> entry missed
  if (input.t1HitAt || (input.target1 > 0 && p >= input.target1) || (input.stopLoss > 0 && p <= input.stopLoss)) {
    return {
      availability: 'ENTRY_MISSED_MOVE_DONE',
      reason: input.t1HitAt || p >= input.target1
        ? 'Target 1 already hit — move done, fresh entry mana hai.'
        : 'Stoploss already breached — fresh entry mana hai.',
      moveSinceNewsPct,
      t1ProgressPct,
      remainingToT1Pct,
    };
  }

  // Reversed against positive news (NEWS_IGNORED)
  if (
    (moveSinceNewsPct !== null && moveSinceNewsPct <= cfg.NEWS_IGNORED_DROP_PCT) ||
    input.dayMovePct <= cfg.NEWS_IGNORED_DROP_PCT
  ) {
    return {
      availability: 'ENTRY_MISSED_MOVE_DONE',
      reason: `Stock news ke against gir gaya (${(moveSinceNewsPct ?? input.dayMovePct).toFixed(2)}%) — fresh entry mana hai.`,
      moveSinceNewsPct,
      t1ProgressPct,
      remainingToT1Pct,
    };
  }

  const refPrice = p > 0 ? p : input.entryMid;
  const atrPct = refPrice > 0 && input.atr14 > 0 ? r2((input.atr14 / refPrice) * 100) : 2.0;
  const pricedInMoveLimit = r2(cfg.PRICED_IN_INTRADAY_ATR_MULT * atrPct);
  const partialMoveLimit = r2(cfg.PRICED_IN_PARTIAL_ATR_MULT * atrPct);

  // Move already done: >= 0.6x ATR% since news OR >= 50% of Entry->T1 already consumed!
  if (
    (moveSinceNewsPct !== null && moveSinceNewsPct >= pricedInMoveLimit) ||
    (t1ProgressPct !== null && t1ProgressPct >= cfg.LIVE_ENTRY_MISSED_T1_PROGRESS_PCT)
  ) {
    const moveDesc =
      moveSinceNewsPct !== null ? `${moveSinceNewsPct >= 0 ? '+' : ''}${moveSinceNewsPct.toFixed(2)}% since news` : '';
    const progDesc =
      t1ProgressPct !== null ? `${Math.round(t1ProgressPct)}% of T1 move done` : '';
    const detail = [moveDesc, progDesc].filter(Boolean).join(' · ');
    return {
      availability: 'ENTRY_MISSED_MOVE_DONE',
      reason: `Move already done (${detail}) — late entry mana hai, CMP chase mat karein.`,
      moveSinceNewsPct,
      t1ProgressPct,
      remainingToT1Pct,
    };
  }

  const maxChasePrice = r2(input.entryMax * (1 + cfg.LIVE_ENTRY_MAX_CHASE_ABOVE_MAX_PCT / 100));

  // Partial move used or price above locked entryMax -> Pullback only
  if (
    input.pullbackEntryOnly ||
    (moveSinceNewsPct !== null && moveSinceNewsPct >= partialMoveLimit) ||
    (t1ProgressPct !== null && t1ProgressPct >= cfg.LIVE_ENTRY_OPEN_MAX_T1_PROGRESS_PCT) ||
    p > maxChasePrice
  ) {
    return {
      availability: 'PULLBACK_ONLY',
      reason: `Partial move done — CMP chase mat karein, locked Entry Zone (${input.entryMin}–${input.entryMax}) par pullback ka wait karein.`,
      moveSinceNewsPct,
      t1ProgressPct,
      remainingToT1Pct,
    };
  }

  return {
    availability: 'ENTRY_OPEN',
    reason: `Move remaining (${remainingToT1Pct !== null ? `+${remainingToT1Pct.toFixed(1)}% to T1` : 'fresh upside'}) — locked Entry Zone active hai.`,
    moveSinceNewsPct,
    t1ProgressPct,
    remainingToT1Pct,
  };
}

export interface TradeHorizonClassificationInput {
  swingRisk: SectionRiskSnapshot;
  atr14: number;
  passesSwingRules: boolean;
  eventType: NewsEventType;
  pricedInVerdict: PricedInVerdict;
  currentPrice: number;
  dayHigh?: number;
  dayLow?: number;
  volumeRatio: number;
  above20Ema: boolean;
  above50Ema: boolean;
  nowMs?: number;
  batchType: NewsBatchType;
  entryOverridePrice?: number | null;
  pullbackOnly?: boolean;
  config?: NewsDeskQuantConfig;
}

export interface TradeHorizonClassificationResult extends IntradayGateResult {
  horizonReason: string;
  btstOvernightNote?: string;
}

const BTST_ELIGIBLE_EVENTS = new Set<NewsEventType>([
  'RESULTS',
  'ORDER_WIN',
  'APPROVAL',
  'CORPORATE_ACTION',
  'BROKERAGE_UPGRADE',
]);

/**
 * Classifies a qualified News Desk setup into INTRADAY, BTST (Buy Today Sell Tomorrow),
 * or SHORT SWING (10–48d) using ATR reachability, IST session time, and closing strength.
 * Swing SL/T1/T2 formulas from proAnalysisRules.ts remain 100% untouched.
 */
export function classifyNewsTradeHorizon(
  input: TradeHorizonClassificationInput
): TradeHorizonClassificationResult {
  const cfg = input.config ?? NEWS_DESK_CONFIG;
  const nowMs = input.nowMs ?? Date.now();
  const ist = getIstDateParts(nowMs);
  const { swingRisk, atr14, passesSwingRules } = input;
  const safeAtr = Math.max(0.01, atr14);

  const inBtstWindow =
    input.batchType === 'LIVE_MARKET' &&
    isIndianTradingDay(ist.year, ist.month, ist.day) &&
    ist.minutesOfDay >= cfg.BTST_WINDOW_START_MIN &&
    ist.minutesOfDay <= cfg.BTST_WINDOW_END_MIN;

  const hasValidRange =
    typeof input.dayHigh === 'number' &&
    typeof input.dayLow === 'number' &&
    input.dayHigh > input.dayLow &&
    input.dayHigh > 0;
  const closeRangePct = hasValidRange
    ? r2(((input.currentPrice - (input.dayLow as number)) / ((input.dayHigh as number) - (input.dayLow as number))) * 100)
    : null;

  const canQualifyBtst =
    inBtstWindow &&
    BTST_ELIGIBLE_EVENTS.has(input.eventType) &&
    (input.pricedInVerdict === 'FRESH' || input.pricedInVerdict === 'PARTIAL') &&
    input.above20Ema &&
    input.above50Ema &&
    input.volumeRatio >= 1.1 &&
    closeRangePct !== null &&
    closeRangePct >= cfg.BTST_MIN_CLOSE_RANGE_PCT &&
    Boolean(swingRisk.levelsValid);

  if (canQualifyBtst) {
    const entryMin = r2(Math.min(swingRisk.entryMin, input.currentPrice * 0.996));
    const entryMax = r2(Math.max(swingRisk.entryMax, input.currentPrice * 1.004));
    const entryMid = r2((entryMin + entryMax) / 2);
    const btstSl = r2(Math.max(swingRisk.stopLoss, entryMid - 1.2 * safeAtr));
    const btstRisk = r2(entryMid - btstSl);
    const btstT1 = btstRisk > 0 ? r2(Math.min(swingRisk.target1, entryMid + 1.5 * btstRisk)) : r2(entryMid);
    const btstT2 = r2(Math.min(swingRisk.target2, entryMid + 2.5 * safeAtr));
    const blendedTarget = 0.3 * btstT1 + 0.7 * btstT2;
    const btstRr = btstRisk > 0 ? r2((blendedTarget - entryMid) / btstRisk) : 0;

    const btstValid =
      btstSl > 0 &&
      btstSl < entryMin &&
      entryMin <= entryMax &&
      entryMax < btstT1 &&
      btstT1 < btstT2 &&
      btstRr >= cfg.INTRADAY_MIN_RR_AFTER_CAPS;

    if (btstValid) {
      const btstDates = computeBtstWindowDates(nowMs);
      return {
        accepted: true,
        callHorizonType: 'BTST',
        retaggedFromIntraday: false,
        entryMin,
        entryMax,
        entryMid,
        stopLoss: btstSl,
        target1: btstT1,
        target2: btstT2,
        riskReward: `1 : ${btstRr.toFixed(1)}`,
        rrValue: btstRr,
        holdingWindow: `BTST (Overnight → ${btstDates.nextTradingDayLabel} 09:15–10:30 AM)`,
        expiryDays: 2,
        slLogic: `BTST Protective SL = max(Rule-2 SL, Entry − 1.2×ATR14) · Overnight gap buffer`,
        targetLogic: `BTST T1 (${btstT1}) + T2 (${btstT2}) for next-morning gap/continuation · R:R 1:${btstRr.toFixed(1)}`,
        gateReason: `Qualified BTST: late-session ${input.eventType} + closing strength ${closeRangePct}% of day range.`,
        horizonReason: `BTST selected — late-session (${String(ist.hour).padStart(2, '0')}:${String(ist.minute).padStart(2, '0')}) high-impact ${input.eventType} with strong close (${closeRangePct}% of day range) & vol ${input.volumeRatio}x.`,
        btstOvernightNote: `Overnight gap risk applies — hold only if closing near day high; review/book on ${btstDates.nextTradingDayLabel} 09:15–10:30 AM or on T1/SL.`,
      };
    }
  }

  // Late session after 02:15 PM IST: do NOT start brand-new Intraday calls with <75m remaining
  if (
    input.batchType === 'LIVE_MARKET' &&
    isIndianTradingDay(ist.year, ist.month, ist.day) &&
    ist.minutesOfDay > cfg.INTRADAY_LATE_ENTRY_CUTOFF_MIN
  ) {
    if (
      passesSwingRules &&
      swingRisk.levelsValid &&
      swingRisk.expiryDays >= 10 &&
      swingRisk.expiryDays <= 48
    ) {
      const swingRrNum = Number((swingRisk.riskReward.split(':')[1] || '0').trim()) || 0;
      return {
        accepted: true,
        callHorizonType: 'SWING',
        retaggedFromIntraday: true,
        entryMin: swingRisk.entryMin,
        entryMax: swingRisk.entryMax,
        entryMid: swingRisk.entryMid ?? r2((swingRisk.entryMin + swingRisk.entryMax) / 2),
        stopLoss: swingRisk.stopLoss,
        target1: swingRisk.target1,
        target2: swingRisk.target2,
        riskReward: swingRisk.riskReward,
        rrValue: swingRrNum,
        holdingWindow: swingRisk.holdingWindow,
        expiryDays: swingRisk.expiryDays,
        slLogic: swingRisk.slLogic,
        targetLogic: swingRisk.targetLogic,
        gateReason: `Short Swing (${swingRisk.expiryDays}d): past 02:15 PM intraday cutoff, passed all Swing rules.`,
        horizonReason: `Short Swing (${swingRisk.expiryDays}d) — news arrived past 02:15 PM intraday cutoff (not BTST range-top), passed all Pro Swing rules.`,
      };
    }
    return {
      accepted: false,
      callHorizonType: 'REJECTED',
      retaggedFromIntraday: false,
      entryMin: swingRisk.entryMin,
      entryMax: swingRisk.entryMax,
      entryMid: swingRisk.entryMid ?? r2((swingRisk.entryMin + swingRisk.entryMax) / 2),
      stopLoss: swingRisk.stopLoss,
      target1: swingRisk.target1,
      target2: swingRisk.target2,
      riskReward: swingRisk.riskReward,
      rrValue: 0,
      holdingWindow: swingRisk.holdingWindow,
      expiryDays: swingRisk.expiryDays,
      slLogic: swingRisk.slLogic,
      targetLogic: swingRisk.targetLogic,
      gateReason: 'Rejected: past 02:15 PM intraday cutoff and did not meet BTST or full Swing rules.',
      horizonReason: 'Rejected: insufficient intraday time left and neither BTST nor Swing rules passed.',
    };
  }

  // Standard Intraday ATR Feasibility Gate first (1-day fast momentum)
  const gate = evaluateIntradayFeasibilityGate({
    swingRisk,
    atr14,
    passesSwingRules,
    entryOverridePrice: input.entryOverridePrice,
    pullbackOnly: input.pullbackOnly,
    config: cfg,
  });

  if (gate.callHorizonType === 'INTRADAY' && gate.accepted) {
    return {
      ...gate,
      horizonReason: `Intraday (1d) — T1 (₹${gate.target1}) & SL (₹${gate.stopLoss}) fit within single-session ATR14 cap with R:R ${gate.riskReward}.`,
    };
  }

  // Dedicated 2 to 5 Day Post-News Momentum Gate (purpose: 1–5d momentum trades, kept SEPARATE from Swing!)
  const smEntryMin = gate.entryMin;
  const smEntryMax = gate.entryMax;
  const smEntryMid = r2((smEntryMin + smEntryMax) / 2);
  const smSl = r2(
    Math.max(swingRisk.stopLoss, smEntryMid - cfg.SHORT_MOMENTUM_SL_ATR_MULT * safeAtr)
  );
  const smRisk = r2(smEntryMid - smSl);
  const smT1 =
    smRisk > 0
      ? r2(Math.min(swingRisk.target1, smEntryMid + 1.5 * smRisk, smEntryMid + cfg.SHORT_MOMENTUM_MAX_T1_ATR_MULT * safeAtr))
      : r2(smEntryMid);
  const smT2 = r2(
    Math.min(
      swingRisk.target2,
      Math.max(smT1 + 0.5 * safeAtr, smEntryMid + 2.8 * smRisk),
      smEntryMid + cfg.SHORT_MOMENTUM_MAX_T2_ATR_MULT * safeAtr
    )
  );
  const smBlendedTarget = 0.3 * smT1 + 0.7 * smT2;
  const smRrValue = smRisk > 0 ? r2((smBlendedTarget - smEntryMid) / smRisk) : 0;
  const smSlDist = r2(smEntryMid - smSl);
  const smT1Dist = r2(smT1 - smEntryMid);

  const smHierarchyValid =
    smSl > 0 &&
    smSl < smEntryMin &&
    smEntryMin <= smEntryMax &&
    smEntryMax < smT1 &&
    smT1 < smT2;

  const canQualify2to5dMomentum =
    smHierarchyValid &&
    smSlDist <= cfg.SHORT_MOMENTUM_MAX_SL_ATR_MULT * safeAtr &&
    smT1Dist <= cfg.SHORT_MOMENTUM_MAX_T1_ATR_MULT * safeAtr &&
    smRrValue >= cfg.SHORT_MOMENTUM_MIN_RR &&
    input.above20Ema &&
    input.above50Ema;

  if (canQualify2to5dMomentum) {
    const estDays = Math.max(
      2,
      Math.min(5, Math.round((smT2 - smEntryMid) / Math.max(0.01, 0.85 * safeAtr)))
    );
    return {
      accepted: true,
      callHorizonType: 'SHORT_TERM_2_5D',
      retaggedFromIntraday: false,
      entryMin: smEntryMin,
      entryMax: smEntryMax,
      entryMid: smEntryMid,
      stopLoss: smSl,
      target1: smT1,
      target2: smT2,
      riskReward: `1 : ${smRrValue.toFixed(1)}`,
      rrValue: smRrValue,
      holdingWindow: `2–5d Momentum (~${estDays} Trading Days)`,
      expiryDays: estDays,
      slLogic: `2–5d Momentum SL = max(Rule-2 SL, Entry − ${cfg.SHORT_MOMENTUM_SL_ATR_MULT}×ATR14) · Dist ₹${smSlDist}`,
      targetLogic: `2–5d T1 (₹${smT1}) <= ${cfg.SHORT_MOMENTUM_MAX_T1_ATR_MULT}×ATR · T2 (₹${smT2}) <= ${cfg.SHORT_MOMENTUM_MAX_T2_ATR_MULT}×ATR · R:R 1:${smRrValue.toFixed(1)}`,
      gateReason: `Qualified 2–5d Post-News Momentum (~${estDays}d): T1/SL fit 2–5 session ATR window with R:R 1:${smRrValue.toFixed(1)}.`,
      horizonReason: `2–5d Momentum (~${estDays} Days) — news catalyst ke saath 2–5 din ke momentum move ke liye dedicated SL/T1/T2 set hain.`,
    };
  }

  // Fallback: Separate News Swing (strictly <= 60 days / max 2 months, routed to its own separate News Swing tab)
  if (
    gate.callHorizonType === 'SWING' &&
    gate.accepted &&
    gate.expiryDays <= cfg.SWING_MAX_EXPIRY_DAYS
  ) {
    return {
      ...gate,
      horizonReason: `News Swing (${gate.expiryDays}d, max 2M) — multi-week ATR room chahiye, isliye alag News Swing tab me rakha gaya hai (1–5d momentum se mix nahi hoga).`,
    };
  }

  return {
    ...gate,
    accepted: false,
    callHorizonType: 'REJECTED',
    horizonReason: gate.gateReason,
  };
}

/**
 * Computes auto-close session end for 2–5 trading day post-news momentum calls (skipping weekends & NSE holidays).
 */
export function computeShortTerm2to5dWindowDates(
  nowMs: number = Date.now(),
  tradingDays: number = 4
): {
  expiryTradingDateIso: string;
  expiryTradingDateLabel: string;
  autoCloseAtIso: string;
} {
  const clamped = Math.max(2, Math.min(5, Math.round(tradingDays)));
  const ist = getIstDateParts(nowMs);
  let y = ist.year;
  let m = ist.month;
  let d = ist.day;
  let remaining = clamped;

  for (let guard = 0; guard < 20 && remaining > 0; guard++) {
    const dt = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
    y = dt.getUTCFullYear();
    m = dt.getUTCMonth() + 1;
    d = dt.getUTCDate();
    if (isIndianTradingDay(y, m, d)) {
      remaining--;
    }
  }

  const expiryTradingDateIso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const closeUtcMs = Date.UTC(y, m - 1, d, 15, 30, 0, 0) - IST_OFFSET_MS;
  const expiryTradingDateLabel = new Date(Date.UTC(y, m - 1, d, 6, 0, 0)).toLocaleDateString('en-IN', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  });

  return {
    expiryTradingDateIso,
    expiryTradingDateLabel,
    autoCloseAtIso: new Date(closeUtcMs).toISOString(),
  };
}

// ============================================================================
// LIVE PARAMETER DETERIORATION GUARD (WARN TRADER — NEVER SILENTLY HIDE CALL)
// ============================================================================

export interface CallParameterHealthInput {
  scope: 'swing' | 'long_term' | 'news';
  currentPrice: number;
  entryPriceRef: number;
  stopLoss: number;
  ema20?: number | null;
  ema50?: number | null;
  ema200?: number | null;
  rsi14?: number | null;
  macdHist?: number | null;
  dayChangePct?: number | null;
  isMarketOpen?: boolean;
}

export interface CallParameterHealthResult {
  healthStatus: CallHealthStatus;
  warningReasons: string[];
  warningMessage?: string;
}

/**
 * Feature flag for Long/Swing Health Guard V2:
 * - Blocks new (0d) calls whose live flags/health fail
 * - Enforces 2-consecutive-trading-day persistence before escalating past WATCH
 * - Uses "Last session" / "<Weekday> close" when NSE market is closed
 * Defaults ON; set LOCKED_HEALTH_GUARD_V2=0 or 'false' to fall back to legacy behavior.
 */
export function isLockedHealthGuardV2Enabled(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  const raw = String(process.env.LOCKED_HEALTH_GUARD_V2 ?? '').trim().toLowerCase();
  return raw !== '0' && raw !== 'false';
}

const WEEKDAY_NAMES_EN = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export function getIndianMarketSessionState(
  nowUtcMs: number = Date.now(),
  customHolidays?: ReadonlySet<string>
): LockedMarketSession {
  const ist = getIstClock(nowUtcMs);
  const tradingDayToday = isNseTradingDay(ist.dateIso, customHolidays);
  const isOpen =
    tradingDayToday &&
    ist.minutesOfDay >= NEWS_DESK_CONFIG.MARKET_OPEN_MIN &&
    ist.minutesOfDay <= NEWS_DESK_CONFIG.MARKET_CLOSE_MIN;

  if (isOpen) {
    return {
      isOpen: true,
      statusLabel: 'LIVE',
      sessionWord: 'Aaj',
      lastTradingDate: ist.dateIso,
    };
  }

  const lastTradingDate =
    tradingDayToday && ist.minutesOfDay > NEWS_DESK_CONFIG.MARKET_CLOSE_MIN
      ? ist.dateIso
      : getPreviousTradingDay(ist.dateIso, customHolidays);

  const [y, m, d] = lastTradingDate.split('-').map(Number);
  const lastDow = y && m && d ? new Date(Date.UTC(y, m - 1, d)).getUTCDay() : 5;
  const dayName = WEEKDAY_NAMES_EN[lastDow] ?? 'Friday';

  return {
    isOpen: false,
    statusLabel: `${dayName} close`,
    sessionWord: 'Last session',
    lastTradingDate,
  };
}

/**
 * Checks whether a previously locked call's live technical parameters have deteriorated
 * so a trader who already took entry gets an explicit warning (instead of the call vanishing).
 */
export function evaluateCallParameterHealth(
  input: CallParameterHealthInput
): CallParameterHealthResult {
  const {
    scope,
    currentPrice,
    entryPriceRef,
    stopLoss,
    ema20,
    ema50,
    ema200,
    rsi14,
    macdHist,
    dayChangePct,
    isMarketOpen,
  } = input;
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { healthStatus: 'INTACT', warningReasons: [] };
  }

  const sessionWord =
    isMarketOpen === false && isLockedHealthGuardV2Enabled() ? 'Last session' : 'Aaj';

  const severeReasons: string[] = [];
  const watchReasons: string[] = [];

  // 1. Proximity to Stop Loss (within 1.2% of SL while below entry)
  if (stopLoss > 0 && currentPrice < entryPriceRef) {
    const slBufferPct = ((currentPrice - stopLoss) / stopLoss) * 100;
    if (slBufferPct <= 1.2 && slBufferPct > 0) {
      severeReasons.push(`Price SL (₹${stopLoss}) ke bilkul kareeb (+${slBufferPct.toFixed(1)}%) aa gaya hai`);
    }
  }

  // 2. Key Moving Average breakdown
  if (scope === 'long_term') {
    if (typeof ema200 === 'number' && ema200 > 0 && currentPrice < ema200 * 0.985) {
      severeReasons.push(`Price 200 DMA (₹${r2(ema200)}) ke neeche toot gaya hai — long-term trend kamzor`);
    } else if (typeof ema50 === 'number' && ema50 > 0 && currentPrice < ema50 * 0.97) {
      watchReasons.push(`Price 50 EMA (₹${r2(ema50)}) ke neeche slip hua hai`);
    }
  } else {
    if (typeof ema50 === 'number' && ema50 > 0 && currentPrice < ema50 * 0.99) {
      severeReasons.push(`Price 50 EMA (₹${r2(ema50)}) ke neeche aa gaya hai`);
    } else if (typeof ema20 === 'number' && ema20 > 0 && currentPrice < ema20 * 0.985) {
      watchReasons.push(`Price 20 EMA (₹${r2(ema20)}) support ke neeche slip hua hai`);
    }
  }

  // 3. RSI & Momentum breakdown
  if (typeof rsi14 === 'number' && Number.isFinite(rsi14)) {
    if (rsi14 < 40) {
      severeReasons.push(`RSI (${r2(rsi14)}) 40 ke neeche gir gaya — momentum weak`);
    } else if (rsi14 < 45 && scope !== 'long_term') {
      watchReasons.push(`RSI (${r2(rsi14)}) 45 ke neeche weak zone me hai`);
    }
  }

  if (typeof macdHist === 'number' && macdHist < 0 && typeof dayChangePct === 'number' && dayChangePct <= -2.5) {
    severeReasons.push(`${sessionWord} ${r2(dayChangePct)}% sharp fall aur negative MACD momentum`);
  } else if (typeof dayChangePct === 'number' && dayChangePct <= -3.0) {
    severeReasons.push(`${sessionWord} ${r2(dayChangePct)}% tez girawat — news/setup pressure me`);
  }

  const allReasons = [...severeReasons, ...watchReasons];
  if (severeReasons.length > 0 || watchReasons.length >= 2) {
    return {
      healthStatus: 'DETERIORATED_WARN',
      warningReasons: allReasons,
      warningMessage: `⚠️ WARNING — Parameters ab kamzor ho gaye hain (${allReasons.slice(0, 2).join('; ')}). Agar entry le li hai to strict SL ₹${stopLoss} follow karein ya exit plan karein; fresh entry mat lein.`,
    };
  }

  if (watchReasons.length === 1) {
    return {
      healthStatus: 'CAUTION_WATCH',
      warningReasons: watchReasons,
      warningMessage: `⚠️ Caution: ${watchReasons[0]}. Locked SL ₹${stopLoss} par dhyan rakhein; fresh entry avoid karein.`,
    };
  }

  return { healthStatus: 'INTACT', warningReasons: [] };
}

export interface NewCallHealthGateInput {
  scope: 'swing' | 'long_term';
  currentPrice: number;
  entryPriceRef: number;
  stopLoss: number;
  ema20?: number | null;
  ema50?: number | null;
  ema200?: number | null;
  rsi14?: number | null;
  macdHist?: number | null;
  dayChangePct?: number | null;
  isMarketOpen?: boolean;
  flagEnabled?: boolean;
}

export interface NewCallHealthGateResult {
  blocked: boolean;
  reasons: string[];
  rawHealthStatus: CallHealthStatus;
}

/**
 * V2 New-Call Creation Guard (age 0d):
 * Uses the exact same core technical flags (MACD bullish, 20/50 EMA, RSI) + live health check
 * so NO brand-new call (0d) can enter the Swing/Long Term list with WARNING/EXIT SUGGESTED.
 */
export function shouldBlockNewCallByHealthV2(
  params: NewCallHealthGateInput
): NewCallHealthGateResult {
  if (!isLockedHealthGuardV2Enabled(params.flagEnabled)) {
    return { blocked: false, reasons: [], rawHealthStatus: 'INTACT' };
  }

  const reasons: string[] = [];
  if (typeof params.macdHist !== 'number' || !Number.isFinite(params.macdHist) || params.macdHist <= 0) {
    reasons.push('MACD bullish nahi hai');
  }
  if (typeof params.ema20 !== 'number' || params.ema20 <= 0 || params.currentPrice < params.ema20) {
    reasons.push('Price 20 EMA ke upar nahi hai');
  }
  if (typeof params.ema50 !== 'number' || params.ema50 <= 0 || params.currentPrice < params.ema50) {
    reasons.push('Price 50 EMA ke upar nahi hai');
  }
  if (typeof params.rsi14 !== 'number' || !Number.isFinite(params.rsi14) || params.rsi14 < 45 || params.rsi14 > 65) {
    reasons.push('RSI 45–65 healthy zone me nahi hai');
  }

  const raw = evaluateCallParameterHealth({
    scope: params.scope,
    currentPrice: params.currentPrice,
    entryPriceRef: params.entryPriceRef,
    stopLoss: params.stopLoss,
    ema20: params.ema20,
    ema50: params.ema50,
    ema200: params.ema200,
    rsi14: params.rsi14,
    macdHist: params.macdHist,
    dayChangePct: params.dayChangePct,
    isMarketOpen: params.isMarketOpen,
  });

  if (raw.healthStatus === 'DETERIORATED_WARN') {
    reasons.push(...raw.warningReasons);
  }

  return {
    blocked: reasons.length > 0 || raw.healthStatus === 'DETERIORATED_WARN',
    reasons,
    rawHealthStatus: raw.healthStatus,
  };
}

export interface PersistentCallHealthInput {
  input: CallParameterHealthInput;
  sessionDateIso: string; // YYYY-MM-DD IST trading session date
  prevWeakStreakDays?: number;
  prevWeakLastDate?: string;
  daysHeld?: number;
  flagEnabled?: boolean;
}

export interface PersistentCallHealthResult extends CallParameterHealthResult {
  healthWeakStreakDays: number;
  healthWeakLastDate?: string;
  rawHealthStatus: CallHealthStatus;
}

/**
 * V2 2-Consecutive-Day Health Persistence Evaluator:
 * - When flag is OFF, delegates directly to legacy evaluateCallParameterHealth.
 * - When flag is ON:
 *   1. Age 0d (brand-new) calls NEVER display a WARNING/EXIT label (chetavni sirf OPEN purani calls par).
 *   2. A 1-day move can at most show CAUTION_WATCH (never WARNING/EXIT).
 *   3. Escalates to DETERIORATED_WARN (WARNING/EXIT) only when weak condition holds for 2+ consecutive trading days.
 *   4. Multiple refreshes on the same trading day do NOT double-count as 2 days.
 */
export function evaluatePersistentCallHealthV2(
  params: PersistentCallHealthInput
): PersistentCallHealthResult {
  const flagOn = isLockedHealthGuardV2Enabled(params.flagEnabled);
  const raw = evaluateCallParameterHealth({
    ...params.input,
    isMarketOpen: flagOn ? params.input.isMarketOpen : true,
  });

  if (!flagOn) {
    return {
      ...raw,
      healthWeakStreakDays: params.prevWeakStreakDays ?? 0,
      healthWeakLastDate: params.prevWeakLastDate,
      rawHealthStatus: raw.healthStatus,
    };
  }

  if (raw.healthStatus === 'INTACT') {
    return {
      healthStatus: 'INTACT',
      warningReasons: [],
      warningMessage: undefined,
      healthWeakStreakDays: 0,
      healthWeakLastDate: undefined,
      rawHealthStatus: 'INTACT',
    };
  }

  const prevDays = Math.max(0, Number(params.prevWeakStreakDays ?? 0));
  const prevDate = params.prevWeakLastDate;
  let streakDays = 1;
  if (prevDate && prevDate === params.sessionDateIso) {
    // Same trading day refresh — keep streak unchanged (never double-count!)
    streakDays = Math.max(1, prevDays);
  } else if (prevDate && prevDate < params.sessionDateIso) {
    // Next consecutive trading session where condition remains weak
    streakDays = prevDays + 1;
  }

  // Brand-new call (age 0d): warning labels only appear on older OPEN calls (daysHeld >= 1)
  if (typeof params.daysHeld === 'number' && params.daysHeld <= 0) {
    return {
      healthStatus: 'INTACT',
      warningReasons: [],
      warningMessage: undefined,
      healthWeakStreakDays: streakDays,
      healthWeakLastDate: params.sessionDateIso,
      rawHealthStatus: raw.healthStatus,
    };
  }

  // Day 1 weak move: cap at CAUTION_WATCH — never escalate to WARNING/EXIT on a single day's move!
  if (streakDays < 2) {
    return {
      healthStatus: 'CAUTION_WATCH',
      warningReasons: raw.warningReasons,
      warningMessage: `⚠️ WATCH (Day 1/2): ${raw.warningReasons.slice(0, 2).join('; ')}. Ek din ke move par sirf WATCH hai — 2 lagatar din weak rehne par WARNING/EXIT trigger hoga. Locked SL ₹${params.input.stopLoss} par dhyan rakhein.`,
      healthWeakStreakDays: streakDays,
      healthWeakLastDate: params.sessionDateIso,
      rawHealthStatus: raw.healthStatus,
    };
  }

  // 2+ consecutive trading days weak -> allow full escalation (DETERIORATED_WARN or CAUTION_WATCH)
  if (raw.healthStatus === 'DETERIORATED_WARN') {
    return {
      healthStatus: 'DETERIORATED_WARN',
      warningReasons: raw.warningReasons,
      warningMessage: `⚠️ WARNING / EXIT SUGGESTED (${streakDays} lagatar din weak): ${raw.warningReasons.slice(0, 2).join('; ')}. Agar entry le li hai to strict SL ₹${params.input.stopLoss} follow karein ya exit plan karein; fresh entry mat lein.`,
      healthWeakStreakDays: streakDays,
      healthWeakLastDate: params.sessionDateIso,
      rawHealthStatus: raw.healthStatus,
    };
  }

  return {
    healthStatus: 'CAUTION_WATCH',
    warningReasons: raw.warningReasons,
    warningMessage: raw.warningMessage,
    healthWeakStreakDays: streakDays,
    healthWeakLastDate: params.sessionDateIso,
    rawHealthStatus: raw.healthStatus,
  };
}

// ============================================================================
// CHANGE 3: REAL NSE PRE-OPEN INDICATIVE DATA + 15-MIN VWAP CONFIRMATION
// ============================================================================

export interface IntradayOhlcBar {
  timestampMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface PreOpenQuoteResult {
  preOpenPrice: number | null;
  preOpenChangePct: number | null;
  prevClose: number | null;
  upperCircuit: number | null;
  lowerCircuit: number | null;
  isCircuitLocked: boolean;
  source: 'NSE_PRE_OPEN' | 'UNAVAILABLE';
  fetchedAt: string;
}

let nsePreOpenCache: {
  fetchedAtMs: number;
  map: Map<string, { iep: number; changePct: number | null; prevClose: number | null }>;
} | null = null;

let nseSessionCookieCache: { cookie: string; expiresAtMs: number } | null = null;

async function getNseSessionCookie(timeoutMs = 3000): Promise<string> {
  if (nseSessionCookieCache && nseSessionCookieCache.expiresAtMs > Date.now()) {
    return nseSessionCookieCache.cookie;
  }
  try {
    const home = await fetch('https://www.nseindia.com', {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-IN,en;q=0.9',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (home.ok) {
      const rawCookies =
        typeof home.headers.getSetCookie === 'function' ? home.headers.getSetCookie() : [];
      const cookie = rawCookies
        .map((c) => c.split(';')[0])
        .filter(Boolean)
        .join('; ');
      if (cookie) {
        nseSessionCookieCache = { cookie, expiresAtMs: Date.now() + 4 * 60_000 };
        return cookie;
      }
    }
  } catch {
    // Non-fatal NSE cookie warm-up failure
  }
  return '';
}

async function fetchNseJsonWithHeaders<T>(url: string, timeoutMs = 4500): Promise<T | null> {
  try {
    const cookie = await getNseSessionCookie(Math.min(3000, timeoutMs));
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'application/json,text/plain,*/*',
        'Accept-Language': 'en-IN,en;q=0.9',
        Referer: 'https://www.nseindia.com/',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        nseSessionCookieCache = null;
      }
      return null;
    }
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function fetchNsePreOpenIndicativePrice(
  symbol: string,
  market: SwingMarket = 'NSE'
): Promise<PreOpenQuoteResult> {
  const fetchedAt = new Date().toISOString();
  const symUpper = symbol.trim().toUpperCase();

  if (market !== 'NSE') {
    return {
      preOpenPrice: null,
      preOpenChangePct: null,
      prevClose: null,
      upperCircuit: null,
      lowerCircuit: null,
      isCircuitLocked: false,
      source: 'UNAVAILABLE',
      fetchedAt,
    };
  }

  // Refresh batch NSE pre-open map at most once every 45 seconds
  if (!nsePreOpenCache || Date.now() - nsePreOpenCache.fetchedAtMs > 45_000) {
    const data = await fetchNseJsonWithHeaders<{
      data?: Array<{
        metadata?: {
          symbol?: string;
          iep?: number;
          pChange?: number;
          previousClose?: number;
        };
      }>;
    }>('https://www.nseindia.com/api/market-data-pre-open?key=ALL', 4000);

    const map = new Map<string, { iep: number; changePct: number | null; prevClose: number | null }>();
    if (data && Array.isArray(data.data)) {
      for (const row of data.data) {
        const s = row?.metadata?.symbol?.trim().toUpperCase();
        const iep = Number(row?.metadata?.iep);
        if (s && Number.isFinite(iep) && iep > 0) {
          const pc = Number(row?.metadata?.previousClose);
          const pChg = Number(row?.metadata?.pChange);
          map.set(s, {
            iep: r2(iep),
            prevClose: Number.isFinite(pc) && pc > 0 ? r2(pc) : null,
            changePct: Number.isFinite(pChg) ? r2(pChg) : null,
          });
        }
      }
    }
    nsePreOpenCache = { fetchedAtMs: Date.now(), map };
  }

  const found = nsePreOpenCache?.map.get(symUpper);
  if (found && found.iep > 0) {
    const absChg = found.changePct !== null ? Math.abs(found.changePct) : 0;
    const isCircuitLocked = absChg >= NEWS_DESK_CONFIG.CIRCUIT_LOCK_10PCT_BAND_MIN_MOVE_PCT;
    return {
      preOpenPrice: found.iep,
      preOpenChangePct: found.changePct,
      prevClose: found.prevClose,
      upperCircuit: null,
      lowerCircuit: null,
      isCircuitLocked,
      source: 'NSE_PRE_OPEN',
      fetchedAt,
    };
  }

  // Never fake pre-open price using yesterday's close!
  return {
    preOpenPrice: null,
    preOpenChangePct: null,
    prevClose: null,
    upperCircuit: null,
    lowerCircuit: null,
    isCircuitLocked: false,
    source: 'UNAVAILABLE',
    fetchedAt,
  };
}

export async function fetchIntraday1mBars(
  symbol: string,
  market: SwingMarket = 'NSE',
  range: '1d' | '5d' = '5d'
): Promise<IntradayOhlcBar[]> {
  const cleanSym = symbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  const yahooSym = cleanSym.startsWith('^')
    ? cleanSym
    : market === 'BSE'
      ? `${cleanSym}.BO`
      : `${cleanSym}.NS`;

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=1m&range=${range}&includePrePost=false`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const result = json?.chart?.result?.[0];
    const ts = result?.timestamp ?? [];
    const q = result?.indicators?.quote?.[0];
    if (!q || ts.length === 0) return [];

    const bars: IntradayOhlcBar[] = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i];
      const h = q.high?.[i];
      const l = q.low?.[i];
      const c = q.close?.[i];
      const v = q.volume?.[i] ?? 0;
      if (
        typeof o === 'number' &&
        typeof h === 'number' &&
        typeof l === 'number' &&
        typeof c === 'number' &&
        Number.isFinite(c) &&
        c > 0
      ) {
        bars.push({
          timestampMs: ts[i] * 1000,
          open: r2(o),
          high: r2(h),
          low: r2(l),
          close: r2(c),
          volume: typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0,
        });
      }
    }
    return bars;
  } catch {
    return [];
  }
}

/**
 * Finds P0 = last traded price strictly BEFORE earliestNewsMs using real 1m intraday bars,
 * falling back to prevClose only when news broke after close / before open with no newer tick.
 */
export function findPriceAtNewsP0(params: {
  bars1m: IntradayOhlcBar[];
  earliestNewsMs: number;
  prevClose: number;
}): { priceAtNewsP0: number | null; source: 'INTRADAY_1M' | 'PREV_CLOSE' | 'UNAVAILABLE' } {
  const { bars1m, earliestNewsMs, prevClose } = params;
  if (bars1m.length > 0 && Number.isFinite(earliestNewsMs)) {
    let best: IntradayOhlcBar | null = null;
    for (const bar of bars1m) {
      if (bar.timestampMs <= earliestNewsMs) {
        best = bar;
      } else {
        break;
      }
    }
    if (best && best.close > 0) {
      return { priceAtNewsP0: r2(best.close), source: 'INTRADAY_1M' };
    }
  }
  if (prevClose > 0) {
    return { priceAtNewsP0: r2(prevClose), source: 'PREV_CLOSE' };
  }
  return { priceAtNewsP0: null, source: 'UNAVAILABLE' };
}

export interface ConfirmEntry15mResult {
  status: EntryConfirmationStatus;
  first15mClose: number | null;
  vwap15m: number | null;
  note: string;
}

export function evaluateConfirmEntry15Min(params: {
  bars1m: IntradayOhlcBar[];
  preOpenPrice: number | null;
  sessionDateIso: string; // YYYY-MM-DD
  nowMs?: number;
  confirmEntryEnabled?: boolean;
}): ConfirmEntry15mResult {
  const enabled = params.confirmEntryEnabled ?? NEWS_DESK_CONFIG.CONFIRM_ENTRY;
  if (!enabled) {
    return {
      status: 'DISABLED',
      first15mClose: null,
      vwap15m: null,
      note: 'CONFIRM_ENTRY is OFF — standard 09:15 AM open entry.',
    };
  }

  const nowMs = params.nowMs ?? Date.now();
  const nowIst = getIstDateParts(nowMs);

  // If session date is in the future or before 09:30 IST today -> WAITING
  if (
    nowIst.dateIso < params.sessionDateIso ||
    (nowIst.dateIso === params.sessionDateIso &&
      nowIst.minutesOfDay < NEWS_DESK_CONFIG.FIRST_15M_CONFIRM_END_MIN)
  ) {
    return {
      status: 'WAITING',
      first15mClose: null,
      vwap15m: null,
      note: 'WAITING — CONFIRM_ENTRY requires first 15-min candle (09:15–09:30) to close above pre-open price & VWAP.',
    };
  }

  const first15Bars = params.bars1m.filter((bar) => {
    const p = getIstDateParts(bar.timestampMs);
    return (
      p.dateIso === params.sessionDateIso &&
      p.minutesOfDay >= NEWS_DESK_CONFIG.MARKET_OPEN_MIN &&
      p.minutesOfDay < NEWS_DESK_CONFIG.FIRST_15M_CONFIRM_END_MIN
    );
  });

  if (first15Bars.length === 0 || params.preOpenPrice === null || params.preOpenPrice <= 0) {
    return {
      status: 'DATA_NOT_AVAILABLE',
      first15mClose: null,
      vwap15m: null,
      note: `WAITING — 09:15–09:30 candle or live pre-open price is ${DATA_NOT_AVAILABLE}.`,
    };
  }

  let tpvSum = 0;
  let volSum = 0;
  for (const b of first15Bars) {
    const typical = (b.high + b.low + b.close) / 3;
    const vol = b.volume > 0 ? b.volume : 1;
    tpvSum += typical * vol;
    volSum += vol;
  }

  const vwap15m = volSum > 0 ? r2(tpvSum / volSum) : null;
  const first15mClose = r2(first15Bars[first15Bars.length - 1].close);

  if (vwap15m !== null && first15mClose > params.preOpenPrice && first15mClose > vwap15m) {
    return {
      status: 'CONFIRMED',
      first15mClose,
      vwap15m,
      note: `CONFIRMED — 09:15–09:30 close (₹${first15mClose}) held above pre-open (₹${params.preOpenPrice}) & VWAP (₹${vwap15m}).`,
    };
  }

  return {
    status: 'SKIPPED',
    first15mClose,
    vwap15m,
    note: `SKIPPED — 09:15–09:30 close (₹${first15mClose}) failed to hold above pre-open (₹${params.preOpenPrice}) and VWAP (${vwap15m !== null ? `₹${vwap15m}` : DATA_NOT_AVAILABLE}).`,
  };
}

// ============================================================================
// CHANGE 5: HONEST ACCURACY, 90-DAY WIN-RATE & NIGHTLY 1-MIN OHLC CLOSER
// ============================================================================

export function formatChecksLabel(passCount: number, totalChecks: number): string {
  return `Checks ${passCount}/${totalChecks}`;
}

export function formatHonestWinRateLabel(wins: number, losses: number): {
  label: string;
  winRatePct: number | null;
  sampleSize: number;
  hasSufficientData: boolean;
} {
  const n = wins + losses;
  if (n < NEWS_DESK_CONFIG.MIN_WINRATE_SAMPLE_SIZE) {
    return {
      label: 'Insufficient data',
      winRatePct: null,
      sampleSize: n,
      hasSufficientData: false,
    };
  }
  const pct = Math.round((wins / n) * 100);
  return {
    label: `Win-rate ${pct}% (n=${n})`,
    winRatePct: r2((wins / n) * 100),
    sampleSize: n,
    hasSufficientData: true,
  };
}

/**
 * Sample-size-adjusted win-rate score (Empirical Bayes / shrinkage toward 50% prior)
 * so #1 ranking uses real closed win-rate adjusted for sample size, then HD rating —
 * NEVER checks passed alone.
 */
export function computeSampleAdjustedWinRateScore(
  wins: number,
  losses: number,
  config: NewsDeskQuantConfig = NEWS_DESK_CONFIG
): number {
  const n = Math.max(0, wins + losses);
  const k = config.RANKING_PRIOR_STRENGTH;
  const p0 = config.RANKING_PRIOR_WINRATE;
  return r2(((wins + k * p0) / (n + k)) * 100);
}

export interface OhlcCloserOutcome {
  shouldClose: boolean;
  callStatus: NewsCatalystSetup['callStatus'];
  outcome: 'WIN' | 'LOSS' | 'NEUTRAL' | undefined;
  closedPrice: number | undefined;
  closedReason: string | undefined;
  t1HitAt: string | undefined;
  trailedSl: number | undefined;
  resolutionSource: '1M_OHLC' | 'DAILY_OHLC' | 'NONE';
}

/**
 * Deterministic OHLC Closer:
 * - Walks 1-min intraday candles chronologically for SL vs T1/T2 hit sequence.
 * - Conservative tie-breaker: if SL and T1/T2 both hit in the SAME candle -> count as LOSS!
 * - T1 hit strictly before SL = WIN (30% booked, 50% trailed SL applied for remaining 70%).
 */
export function resolveCallOutcomeFromOhlcBars(params: {
  call: Pick<
    NewsCatalystSetup,
    | 'entryMin'
    | 'entryMax'
    | 'entryPriceRef'
    | 'stopLoss'
    | 'target1'
    | 'target2'
    | 'trailedSl'
    | 't1HitAt'
    | 'callHorizonType'
    | 'currency'
    | 'tradingSessionDate'
  >;
  bars1m: IntradayOhlcBar[];
  dailyBar?: { open: number; high: number; low: number; close: number; dateIso?: string } | null;
  sessionEnded: boolean;
}): OhlcCloserOutcome {
  const { call, bars1m, dailyBar, sessionEnded } = params;
  const entryRef =
    call.entryPriceRef && call.entryPriceRef > 0
      ? call.entryPriceRef
      : r2((call.entryMin + call.entryMax) / 2);

  let t1HitAt = call.t1HitAt;
  let trailedSl = call.trailedSl;
  const isIntraday = (call.callHorizonType ?? 'INTRADAY') === 'INTRADAY';

  if (bars1m.length > 0) {
    for (const bar of bars1m) {
      const barIso = new Date(bar.timestampMs).toISOString();
      if (!t1HitAt) {
        const hitSl = call.stopLoss > 0 && bar.low <= call.stopLoss;
        const hitT1 = call.target1 > 0 && bar.high >= call.target1;
        const hitT2 = call.target2 > 0 && bar.high >= call.target2;

        // Same-candle tie -> ALWAYS count as LOSS (conservative rule)
        if (hitSl && (hitT1 || hitT2)) {
          return {
            shouldClose: true,
            callStatus: 'SL_HIT',
            outcome: 'LOSS',
            closedPrice: call.stopLoss,
            closedReason: 'Closed (SL Hit — conservative tie-break: SL & T1 touched in same 1-min candle).',
            t1HitAt: undefined,
            trailedSl: undefined,
            resolutionSource: '1M_OHLC',
          };
        }
        if (hitSl) {
          return {
            shouldClose: true,
            callStatus: 'SL_HIT',
            outcome: 'LOSS',
            closedPrice: call.stopLoss,
            closedReason: `Closed (SL Hit) — 1-min OHLC touched SL ₹${call.stopLoss}.`,
            t1HitAt: undefined,
            trailedSl: undefined,
            resolutionSource: '1M_OHLC',
          };
        }
        if (hitT2) {
          t1HitAt = barIso;
          trailedSl = computeTrailingSlAfterT1(entryRef, call.stopLoss, trailedSl);
          return {
            shouldClose: true,
            callStatus: 'TARGET_2_HIT',
            outcome: 'WIN',
            closedPrice: r2(0.3 * call.target1 + 0.7 * call.target2),
            closedReason: `Closed (T2 Hit) — 1-min OHLC hit T1 & T2 cleanly before SL.`,
            t1HitAt,
            trailedSl,
            resolutionSource: '1M_OHLC',
          };
        }
        if (hitT1) {
          t1HitAt = barIso;
          trailedSl = computeTrailingSlAfterT1(entryRef, call.stopLoss, trailedSl);
        }
      } else {
        const activeTrail = computeTrailingSlAfterT1(entryRef, call.stopLoss, trailedSl);
        trailedSl = activeTrail;
        const hitTrail = bar.low <= activeTrail;
        const hitT2 = call.target2 > 0 && bar.high >= call.target2;

        if (hitTrail && hitT2) {
          // Conservative: trailed SL hit first on tie; since T1 already hit strictly before SL, still T1_CLOSED_PROFIT
          const blended = r2(0.3 * call.target1 + 0.7 * activeTrail);
          return {
            shouldClose: true,
            callStatus: 'T1_CLOSED_PROFIT',
            outcome: 'WIN',
            closedPrice: blended,
            closedReason: `Closed (T1 Hit before SL) — 30% booked at T1 + 70% closed at trailed SL ₹${activeTrail}.`,
            t1HitAt,
            trailedSl,
            resolutionSource: '1M_OHLC',
          };
        }
        if (hitT2) {
          return {
            shouldClose: true,
            callStatus: 'TARGET_2_HIT',
            outcome: 'WIN',
            closedPrice: r2(0.3 * call.target1 + 0.7 * call.target2),
            closedReason: `Closed (T2 Hit) — 30% T1 + 70% T2 achieved cleanly.`,
            t1HitAt,
            trailedSl,
            resolutionSource: '1M_OHLC',
          };
        }
        if (hitTrail) {
          const blended = r2(0.3 * call.target1 + 0.7 * activeTrail);
          return {
            shouldClose: true,
            callStatus: 'T1_CLOSED_PROFIT',
            outcome: 'WIN',
            closedPrice: blended,
            closedReason: `Closed (T1 Profit Locked) — T1 hit before SL; remaining 70% exited at trailed SL ₹${activeTrail}.`,
            t1HitAt,
            trailedSl,
            resolutionSource: '1M_OHLC',
          };
        }
      }
    }

    const lastClose = r2(bars1m[bars1m.length - 1].close);
    const closesAtSessionEnd = isIntraday || call.callHorizonType === 'BTST';
    if (sessionEnded && closesAtSessionEnd) {
      if (t1HitAt) {
        const blended = r2(0.3 * call.target1 + 0.7 * lastClose);
        return {
          shouldClose: true,
          callStatus: 'T1_CLOSED_PROFIT',
          outcome: 'WIN',
          closedPrice: blended,
          closedReason: `Closed at session close — T1 hit earlier; blended exit ₹${blended}.`,
          t1HitAt,
          trailedSl,
          resolutionSource: '1M_OHLC',
        };
      }
      return {
        shouldClose: true,
        callStatus: 'CLOSED',
        outcome: 'NEUTRAL',
        closedPrice: lastClose,
        closedReason: `Closed at session close (₹${lastClose}) — neither T1 nor SL triggered.`,
        t1HitAt: undefined,
        trailedSl: undefined,
        resolutionSource: '1M_OHLC',
      };
    }

    return {
      shouldClose: false,
      callStatus: t1HitAt ? 'TARGET_1_HIT' : 'ACTIVE',
      outcome: undefined,
      closedPrice: undefined,
      closedReason: undefined,
      t1HitAt,
      trailedSl,
      resolutionSource: '1M_OHLC',
    };
  }

  // Fallback to daily OHLC when 1-min candles are unavailable
  if (dailyBar && dailyBar.close > 0) {
    const hitSl = call.stopLoss > 0 && dailyBar.low <= call.stopLoss;
    const hitT1 = call.target1 > 0 && dailyBar.high >= call.target1;
    const hitT2 = call.target2 > 0 && dailyBar.high >= call.target2;

    if (!t1HitAt) {
      // Conservative: both hit in same daily candle => LOSS
      if (hitSl && (hitT1 || hitT2)) {
        return {
          shouldClose: true,
          callStatus: 'SL_HIT',
          outcome: 'LOSS',
          closedPrice: call.stopLoss,
          closedReason: 'Closed (SL Hit — conservative daily OHLC tie-break: both SL & T1 touched in same session).',
          t1HitAt: undefined,
          trailedSl: undefined,
          resolutionSource: 'DAILY_OHLC',
        };
      }
      if (hitSl) {
        return {
          shouldClose: true,
          callStatus: 'SL_HIT',
          outcome: 'LOSS',
          closedPrice: call.stopLoss,
          closedReason: `Closed (SL Hit) — daily low ₹${dailyBar.low} breached SL ₹${call.stopLoss}.`,
          t1HitAt: undefined,
          trailedSl: undefined,
          resolutionSource: 'DAILY_OHLC',
        };
      }
      if (hitT2) {
        trailedSl = computeTrailingSlAfterT1(entryRef, call.stopLoss, trailedSl);
        return {
          shouldClose: true,
          callStatus: 'TARGET_2_HIT',
          outcome: 'WIN',
          closedPrice: r2(0.3 * call.target1 + 0.7 * call.target2),
          closedReason: `Closed (T2 Hit) — daily high ₹${dailyBar.high} reached T2 without SL breach.`,
          t1HitAt: new Date().toISOString(),
          trailedSl,
          resolutionSource: 'DAILY_OHLC',
        };
      }
      if (hitT1) {
        trailedSl = computeTrailingSlAfterT1(entryRef, call.stopLoss, trailedSl);
        if (sessionEnded && isIntraday) {
          const blended = r2(0.3 * call.target1 + 0.7 * dailyBar.close);
          return {
            shouldClose: true,
            callStatus: 'T1_CLOSED_PROFIT',
            outcome: 'WIN',
            closedPrice: blended,
            closedReason: `Closed at 03:30 PM — T1 hit without SL breach; blended exit ₹${blended}.`,
            t1HitAt: new Date().toISOString(),
            trailedSl,
            resolutionSource: 'DAILY_OHLC',
          };
        }
      }
    }

    if (sessionEnded && isIntraday) {
      return {
        shouldClose: true,
        callStatus: 'CLOSED',
        outcome: 'NEUTRAL',
        closedPrice: r2(dailyBar.close),
        closedReason: `Closed at 03:30 PM daily close (₹${r2(dailyBar.close)}) — neither T1 nor SL hit.`,
        t1HitAt,
        trailedSl,
        resolutionSource: 'DAILY_OHLC',
      };
    }
  }

  return {
    shouldClose: false,
    callStatus: t1HitAt ? 'TARGET_1_HIT' : 'ACTIVE',
    outcome: undefined,
    closedPrice: undefined,
    closedReason: undefined,
    t1HitAt,
    trailedSl,
    resolutionSource: 'NONE',
  };
}

// ============================================================================
// CHANGE 6: MARKET FILTER (NIFTY GAP < -0.8% OR INDIA VIX > 20) + ASM/GSM + CIRCUIT
// ============================================================================

let asmGsmCache: { fetchedAtMs: number; symbols: Set<string>; available: boolean } | null = null;
const ASM_GSM_TTL_MS = 6 * 60 * 60 * 1000;
const ASM_GSM_FAILURE_RETRY_MS = 5 * 60 * 1000;
let asmGsmLastFailAtMs = 0;

export async function fetchNseAsmGsmSymbols(): Promise<{
  symbols: Set<string>;
  available: boolean;
  stale: boolean;
}> {
  const now = Date.now();
  if (asmGsmCache && asmGsmCache.available && now - asmGsmCache.fetchedAtMs < ASM_GSM_TTL_MS) {
    return { symbols: asmGsmCache.symbols, available: true, stale: false };
  }
  if (!asmGsmCache?.available && asmGsmLastFailAtMs > 0 && now - asmGsmLastFailAtMs < ASM_GSM_FAILURE_RETRY_MS) {
    return {
      symbols: asmGsmCache ? asmGsmCache.symbols : new Set<string>(),
      available: false,
      stale: true,
    };
  }

  const symbols = new Set<string>();
  let anySuccess = false;

  const urls = [
    'https://www.nseindia.com/api/reportASM?type=all',
    'https://www.nseindia.com/api/reportGSM?type=all',
  ];

  const results = await Promise.all(urls.map((u) => fetchNseJsonWithHeaders<unknown>(u, 3500)));
  for (const res of results) {
    if (!res || typeof res !== 'object') continue;
    anySuccess = true;
    const rawArr = Array.isArray(res)
      ? res
      : Array.isArray((res as { data?: unknown[] }).data)
        ? (res as { data: unknown[] }).data
        : [];
    for (const row of rawArr) {
      if (row && typeof row === 'object') {
        const sym = String(
          (row as Record<string, unknown>).symbol ||
            (row as Record<string, unknown>).SYMBOL ||
            ''
        )
          .trim()
          .toUpperCase();
        if (sym) symbols.add(sym);
      }
    }
  }

  if (anySuccess) {
    asmGsmCache = { fetchedAtMs: now, symbols, available: true };
    asmGsmLastFailAtMs = 0;
    return { symbols, available: true, stale: false };
  }

  // P0 Safety: Never wipe a previous valid non-empty ASM/GSM cache with an empty Set on transient NSE failure!
  asmGsmLastFailAtMs = now;
  if (asmGsmCache && asmGsmCache.symbols.size > 0) {
    return { symbols: asmGsmCache.symbols, available: false, stale: true };
  }
  return { symbols: new Set<string>(), available: false, stale: true };
}

export interface NseSeriesCircuitInfo {
  isT2t: boolean;
  series: string | null;
  priceBandPct: number | null;
  upperCircuit: number | null;
  lowerCircuit: number | null;
  isSurveillance: boolean;
  available: boolean;
}

const nseSeriesCircuitCache = new Map<string, { fetchedAtMs: number; info: NseSeriesCircuitInfo }>();
const NSE_SERIES_CIRCUIT_TTL_MS = 30 * 60 * 1000;

export async function fetchNseSeriesAndCircuitBand(symbol: string): Promise<NseSeriesCircuitInfo> {
  const sym = String(symbol || '').trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  if (!sym) {
    return {
      isT2t: false,
      series: null,
      priceBandPct: null,
      upperCircuit: null,
      lowerCircuit: null,
      isSurveillance: false,
      available: false,
    };
  }

  const cached = nseSeriesCircuitCache.get(sym);
  if (cached && Date.now() - cached.fetchedAtMs < NSE_SERIES_CIRCUIT_TTL_MS) {
    return cached.info;
  }

  const data = await fetchNseJsonWithHeaders<{
    metadata?: { series?: string };
    securityInfo?: {
      surveillance?: { surv?: string | null; desc?: string | null };
      boardStatus?: string;
      tradingStatus?: string;
    };
    priceInfo?: {
      pPriceBand?: string | number;
      upperCP?: string | number;
      lowerCP?: string | number;
    };
  }>(`https://www.nseindia.com/api/quote-equity?symbol=${encodeURIComponent(sym)}`, 3200);

  if (!data) {
    return {
      isT2t: false,
      series: null,
      priceBandPct: null,
      upperCircuit: null,
      lowerCircuit: null,
      isSurveillance: false,
      available: false,
    };
  }

  const series = data.metadata?.series ? String(data.metadata.series).trim().toUpperCase() : null;
  const isT2t = series === 'BE' || series === 'BZ' || series === 'T' || series === 'Z';
  const survText = `${data.securityInfo?.surveillance?.surv || ''} ${data.securityInfo?.surveillance?.desc || ''}`.trim();
  const isSurveillance = /\b(asm|gsm|esm|irp|insolvency)\b/i.test(survText);

  const rawBand = Number(String(data.priceInfo?.pPriceBand ?? '').replace(/[^0-9.]/g, ''));
  const priceBandPct = Number.isFinite(rawBand) && rawBand > 0 ? rawBand : null;
  const rawUpper = Number(data.priceInfo?.upperCP);
  const rawLower = Number(data.priceInfo?.lowerCP);

  const info: NseSeriesCircuitInfo = {
    isT2t,
    series,
    priceBandPct,
    upperCircuit: Number.isFinite(rawUpper) && rawUpper > 0 ? r2(rawUpper) : null,
    lowerCircuit: Number.isFinite(rawLower) && rawLower > 0 ? r2(rawLower) : null,
    isSurveillance,
    available: true,
  };

  nseSeriesCircuitCache.set(sym, { fetchedAtMs: Date.now(), info });
  return info;
}

async function fetchYahooQuoteSimple(yahooSymbol: string): Promise<{
  price: number | null;
  open: number | null;
  prevClose: number | null;
  changePct: number | null;
} | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=1d&range=5d&events=split`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          events?: { splits?: Record<string, unknown> };
          meta?: {
            regularMarketPrice?: number;
            chartPreviousClose?: number;
            previousClose?: number;
            regularMarketChangePercent?: number;
            regularMarketOpen?: number;
          };
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              close?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const r = json?.chart?.result?.[0];
    if (!r) return null;
    const timestamps = r.timestamp || [];
    const rawCloses = r.indicators?.quote?.[0]?.close ?? [];
    const validBars: Array<{ dateIso: string; close: number }> = [];
    for (let i = 0; i < Math.min(timestamps.length, rawCloses.length); i += 1) {
      const c = rawCloses[i];
      if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
        validBars.push({ dateIso: unixSecToIstIso(timestamps[i]), close: c });
      }
    }
    const opens = (r.indicators?.quote?.[0]?.open ?? []).filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
    );
    const price =
      typeof r.meta?.regularMarketPrice === 'number' && r.meta.regularMarketPrice > 0
        ? r2(r.meta.regularMarketPrice)
        : validBars.length > 0
          ? r2(validBars[validBars.length - 1].close)
          : null;
    const open =
      typeof r.meta?.regularMarketOpen === 'number' && r.meta.regularMarketOpen > 0
        ? r2(r.meta.regularMarketOpen)
        : opens.length > 0
          ? r2(opens[opens.length - 1])
          : null;
    if (price === null) {
      return { price: null, open, prevClose: null, changePct: null };
    }
    const todayIst = unixSecToIstIso(Math.floor(Date.now() / 1000));
    const { prevClose, dayChangePct } = reconcilePrevCloseAndDayChange({
      currentPrice: price,
      todayIst,
      metaPreviousClose: r.meta?.previousClose,
      metaRegularMarketChangePercent: r.meta?.regularMarketChangePercent,
      validBars,
      splits: extractYahooSplitEvents(r.events?.splits),
    });
    return {
      price,
      open,
      prevClose: prevClose > 0 ? prevClose : null,
      changePct: prevClose > 0 ? dayChangePct : null,
    };
  } catch {
    return null;
  }
}

export function evaluateMarketFilterSnapshot(params: {
  niftyGapPct: number | null;
  indiaVix: number | null;
  config?: NewsDeskQuantConfig;
}): MarketFilterSnapshot {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const reasons: string[] = [];

  if (
    cfg.MARKET_FILTER_ENABLED &&
    params.niftyGapPct !== null &&
    params.niftyGapPct < cfg.MARKET_FILTER_MIN_NIFTY_GAP_PCT
  ) {
    reasons.push(
      `Nifty gap ${params.niftyGapPct.toFixed(2)}% < ${cfg.MARKET_FILTER_MIN_NIFTY_GAP_PCT}% threshold`
    );
  }
  if (
    cfg.MARKET_FILTER_ENABLED &&
    params.indiaVix !== null &&
    params.indiaVix > cfg.MARKET_FILTER_MAX_INDIA_VIX
  ) {
    reasons.push(
      `India VIX ${params.indiaVix.toFixed(2)} > ${cfg.MARKET_FILTER_MAX_INDIA_VIX} threshold`
    );
  }

  return {
    enabled: cfg.MARKET_FILTER_ENABLED,
    statusLabel: cfg.MARKET_FILTER_ENABLED ? 'Market filter: ON' : 'Market filter: OFF',
    niftyGapPct: params.niftyGapPct,
    indiaVix: params.indiaVix,
    blocked: reasons.length > 0,
    blockReason: reasons.length > 0 ? reasons.join(' · ') : undefined,
    checkedAt: new Date().toISOString(),
  };
}

let marketFilterCache: { fetchedAtMs: number; snapshot: MarketFilterSnapshot } | null = null;

export async function fetchLiveMarketFilterSnapshot(): Promise<MarketFilterSnapshot> {
  if (marketFilterCache && Date.now() - marketFilterCache.fetchedAtMs < 60_000) {
    return marketFilterCache.snapshot;
  }

  let niftyGapPct: number | null = null;
  let indiaVix: number | null = null;

  // 1. Try NSE allIndices first (gives official NIFTY 50 & INDIA VIX)
  const nseIndices = await fetchNseJsonWithHeaders<{
    data?: Array<{
      index?: string;
      percentChange?: number;
      last?: number;
      open?: number;
      previousClose?: number;
    }>;
  }>('https://www.nseindia.com/api/allIndices', 3500);

  if (nseIndices && Array.isArray(nseIndices.data)) {
    const nifty = nseIndices.data.find((d) => String(d.index || '').toUpperCase() === 'NIFTY 50');
    if (nifty) {
      if (
        typeof nifty.open === 'number' &&
        nifty.open > 0 &&
        typeof nifty.previousClose === 'number' &&
        nifty.previousClose > 0
      ) {
        niftyGapPct = r2(((nifty.open - nifty.previousClose) / nifty.previousClose) * 100);
      } else if (typeof nifty.percentChange === 'number' && Number.isFinite(nifty.percentChange)) {
        niftyGapPct = r2(nifty.percentChange);
      }
    }
    const vix = nseIndices.data.find((d) => String(d.index || '').toUpperCase() === 'INDIA VIX');
    if (vix && typeof vix.last === 'number' && Number.isFinite(vix.last) && vix.last > 0) {
      indiaVix = r2(vix.last);
    }
  }

  // 2. Live Yahoo Finance fallback for any missing macro metric (never fabricated!)
  if (niftyGapPct === null || indiaVix === null) {
    const [yNifty, yVix] = await Promise.all([
      niftyGapPct === null ? fetchYahooQuoteSimple('^NSEI') : Promise.resolve(null),
      indiaVix === null ? fetchYahooQuoteSimple('^INDIAVIX') : Promise.resolve(null),
    ]);

    if (niftyGapPct === null && yNifty) {
      if (yNifty.open !== null && yNifty.prevClose !== null && yNifty.prevClose > 0) {
        niftyGapPct = r2(((yNifty.open - yNifty.prevClose) / yNifty.prevClose) * 100);
      } else if (yNifty.changePct !== null) {
        niftyGapPct = yNifty.changePct;
      }
    }
    if (indiaVix === null && yVix && yVix.price !== null) {
      indiaVix = yVix.price;
    }
  }

  const snapshot = evaluateMarketFilterSnapshot({ niftyGapPct, indiaVix });
  marketFilterCache = { fetchedAtMs: Date.now(), snapshot };
  return snapshot;
}

export interface StockSafetyFilterResult {
  passed: boolean;
  reasons: string[];
  turnoverCr: number;
  isCircuitLocked: boolean;
  asmGsmStatus: 'CLEAR' | 'RESTRICTED' | 'DATA NOT AVAILABLE';
}

export function evaluateStockSafetyFilter(params: {
  symbol: string;
  avgTurnoverCr: number;
  dayChangePct: number;
  dayHigh?: number;
  dayLow?: number;
  asmGsmSymbols: Set<string>;
  asmGsmFeedAvailable: boolean;
  config?: NewsDeskQuantConfig;
}): StockSafetyFilterResult {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const symUpper = params.symbol.trim().toUpperCase();
  const reasons: string[] = [];

  if (!Number.isFinite(params.avgTurnoverCr) || params.avgTurnoverCr < cfg.MIN_DAILY_TURNOVER_CR) {
    reasons.push(
      `Turnover ₹${(params.avgTurnoverCr || 0).toFixed(1)} Cr/d < ₹${cfg.MIN_DAILY_TURNOVER_CR} Cr min`
    );
  }

  const isFlatPriceCircuit =
    typeof params.dayHigh === 'number' &&
    typeof params.dayLow === 'number' &&
    params.dayHigh > 0 &&
    params.dayLow > 0 &&
    Math.abs(params.dayHigh - params.dayLow) / params.dayHigh <= 0.001 &&
    Math.abs(params.dayChangePct) >= cfg.CIRCUIT_LOCK_MIN_MOVE_PCT;

  const isExtremeCircuit = Math.abs(params.dayChangePct) >= 19.5;
  const isCircuitLocked = isFlatPriceCircuit || isExtremeCircuit;
  if (isCircuitLocked) {
    reasons.push(`Circuit-locked stock detected (${params.dayChangePct >= 0 ? '+' : ''}${params.dayChangePct.toFixed(2)}%)`);
  }

  let asmGsmStatus: 'CLEAR' | 'RESTRICTED' | 'DATA NOT AVAILABLE';
  if (!params.asmGsmFeedAvailable) {
    asmGsmStatus = DATA_NOT_AVAILABLE;
  } else if (params.asmGsmSymbols.has(symUpper)) {
    asmGsmStatus = 'RESTRICTED';
    reasons.push('Stock is under NSE ASM/GSM surveillance');
  } else {
    asmGsmStatus = 'CLEAR';
  }

  return {
    passed: reasons.length === 0,
    reasons,
    turnoverCr: r2(params.avgTurnoverCr || 0),
    isCircuitLocked,
    asmGsmStatus,
  };
}

// ============================================================================
// PART 3: NEWS KA 1 POINT (4 YES/NO QUESTIONS) & MOVE-DONE CHECK
// ============================================================================

/**
 * Extracts deal / order value in INR Crore from headline/summary text.
 * Supports "Rs 1,200 crore", "₹450 Cr", "$100 million" (~840 Cr), "$1.2 billion" (~10,080 Cr).
 */
export function extractDealValueCr(text: string): number | null {
  const s = text || '';
  const inrCr = s.match(/(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d+)?)\s*(?:crores?|cr\b)/i);
  if (inrCr) {
    const num = Number(inrCr[1].replace(/,/g, ''));
    if (Number.isFinite(num) && num > 0) return r2(num);
  }
  const usdMn = s.match(/(?:\$|usd)\s*([\d,]+(?:\.\d+)?)\s*(?:million|mn|m\b)/i);
  if (usdMn) {
    const num = Number(usdMn[1].replace(/,/g, ''));
    if (Number.isFinite(num) && num > 0) return r2(num * 8.4); // 1M USD ≈ 8.4 Cr INR
  }
  const usdBn = s.match(/(?:\$|usd)\s*([\d,]+(?:\.\d+)?)\s*(?:billion|bn|b\b)/i);
  if (usdBn) {
    const num = Number(usdBn[1].replace(/,/g, ''));
    if (Number.isFinite(num) && num > 0) return r2(num * 8400); // 1B USD ≈ 8,400 Cr INR
  }
  return null;
}



