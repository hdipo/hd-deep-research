import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { NewsIntradaySide, NewsVerifiedCategory } from '../src/types.ts';

export interface AiNewsCandidateInput {
  id: string;
  symbol: string;
  companyName: string;
  title: string;
  summary?: string;
  source: string;
  ruleSide: NewsIntradaySide;
  ruleCategory: NewsVerifiedCategory;
}

export interface AiNewsReviewResult {
  id: string;
  keep: boolean;
  isCorrectBeneficiary: boolean;
  direction: 'BUY' | 'SELL' | 'NEUTRAL';
  impactScore: number;
  hinglishSummary: string;
  rejectReason: string;
}

const MODEL_PRIMARY = 'gemini-4-hydrogen';
const MODEL_FALLBACK = 'gemini-3.1-flash-lite';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const MAX_BATCH_SIZE = 20;

const reviewCache = new Map<string, { expiresAtMs: number; result: AiNewsReviewResult }>();

function makeCacheKey(symbol: string, title: string): string {
  return `${symbol.trim().toUpperCase()}::${title
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .slice(0, 140)}`;
}

function getCachedReview(symbol: string, title: string, nowMs = Date.now()): AiNewsReviewResult | null {
  const key = makeCacheKey(symbol, title);
  const hit = reviewCache.get(key);
  if (!hit) return null;
  if (hit.expiresAtMs <= nowMs) {
    reviewCache.delete(key);
    return null;
  }
  return hit.result;
}

function setCachedReview(symbol: string, title: string, result: AiNewsReviewResult, nowMs = Date.now()): void {
  const key = makeCacheKey(symbol, title);
  reviewCache.set(key, { expiresAtMs: nowMs + CACHE_TTL_MS, result });
  if (reviewCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = reviewCache.keys().next().value;
    if (oldestKey) reviewCache.delete(oldestKey);
  }
}

export function isAiNewsFilterAvailable(): boolean {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

function createServerGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const AI_NEWS_REVIEW_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      id: {
        type: Type.STRING,
        description: 'Exact candidate id passed in the input list.',
      },
      keep: {
        type: Type.BOOLEAN,
        description:
          'true ONLY if this is a real, material corporate catalyst AND the matched stock is the primary direct beneficiary or directly hit company.',
      },
      isCorrectBeneficiary: {
        type: Type.BOOLEAN,
        description:
          'true ONLY if the matched stock is the main company gaining/losing from the news (false if it is merely the customer/client giving an order or an incidental mention).',
      },
      direction: {
        type: Type.STRING,
        description: 'Impact direction for the matched stock: BUY, SELL, or NEUTRAL.',
      },
      impactScore: {
        type: Type.NUMBER,
        description: 'Material stock-moving strength from 1 to 10 (must be >= 6 to keep).',
      },
      hinglishSummary: {
        type: Type.STRING,
        description:
          'One short, crystal-clear Hinglish sentence (max 135 chars) explaining the main news point strictly from the given headline/snippet. Never invent numbers.',
      },
      rejectReason: {
        type: Type.STRING,
        description: 'Brief factual reason if keep is false; empty string if keep is true.',
      },
    },
    required: [
      'id',
      'keep',
      'isCorrectBeneficiary',
      'direction',
      'impactScore',
      'hinglishSummary',
      'rejectReason',
    ],
  },
};

const SYSTEM_INSTRUCTION = `You are a strict Indian NSE/BSE equity news analyst filtering real stock-moving catalysts for 1-day intraday/next-day watchlists. Zero mistakes allowed.

For EVERY candidate item in the JSON array, verify ALL 5 angles carefully from the headline and snippet:
1. PRIMARY BENEFICIARY CHECK (CRITICAL): Verify whether the matched NSE stock (symbol/companyName) is the PRIMARY company winning/losing from the event.
   - Example: "HCC bags repeat ₹204 crore order from Hindalco" -> For HINDALCO, isCorrectBeneficiary=false, keep=false ("Order winner is HCC, Hindalco is only the client").
   - Example: "Tata Power secures 40-year SJVN contract" -> For SJVN, isCorrectBeneficiary=false, keep=false ("Contract winner is Tata Power, SJVN is the client").
   - Reject peer/competitor/incidental mentions.
2. POSITIVE vs NEGATIVE NUANCE & TRAP CHECK:
   - Handle NEGATIONS accurately: "SEBI/RBI lifts ban", "quashes penalty", "drops fine", "withdraws warning", "clears charges", "swings from loss to profit" are BUY (positive), NEVER SELL.
   - Detect TRAPS: "Profit jumps only due to one-time/exceptional gain while revenue/core EBITDA falls" -> direction="NEUTRAL", keep=false.
   - "Deep-discount QIP / heavy equity dilution / promoter pledging / distress debt restructuring / regulatory probe / plant fire / shutdown" -> SELL or NEUTRAL, NEVER BUY.
   - "Capex/project approval" -> BUY ONLY when it is a major strategic growth/expansion approval (like IOC ₹16,649 cr green ammonia/projects or Coal India ₹6,254 cr gasification), NOT routine maintenance or forced remediation spend.
3. COMPANY-SIZE MATERIALITY CHECK:
   - Judge rupee value against company scale. A tiny ₹5–40 crore order or minor ₹1–2 crore penalty for a mega-cap (Reliance, TCS, Infosys, HDFC Bank, L&T, SBI, ITC, Adani Ports, IOC, Coal India) does NOT move the stock -> impactScore < 6, keep=false.
   - Material orders/subsidies/approvals for mid/small-caps or large multi-thousand-crore deals/USFDA approvals for large-caps -> impactScore >= 7, keep=true.
4. ALREADY PRICED-IN / STALE RALLY CHECK:
   - If the headline or snippet explicitly says the stock ALREADY surged/crashed on this news (e.g. "shares surged 10% yesterday on...", "stock already rallied 8% after...", "hits upper circuit after...") -> keep=false, rejectReason="Move appears already priced in".
   - STRICTLY reject routine commentary, "stocks to watch" / "ahead of market" listicles, generic sector-wide articles, market wraps, or unverified rumors.
5. CRISP HINGLISH MAIN POINT:
   - Write hinglishSummary as ONE simple, natural Hinglish sentence (max 135 chars) stating the exact verified news fact strictly from the given headline/snippet. NEVER invent any number or claim not present in the input.`;

async function callGeminiBatchReview(
  ai: GoogleGenAI,
  batch: AiNewsCandidateInput[]
): Promise<AiNewsReviewResult[] | null> {
  const compactPayload = batch.map((c) => ({
    id: c.id,
    symbol: c.symbol,
    companyName: c.companyName,
    source: c.source,
    headline: c.title,
    snippet: (c.summary || '').slice(0, 260),
    ruleHintCategory: c.ruleCategory,
    ruleHintSide: c.ruleSide,
  }));

  const prompt = `Review these ${compactPayload.length} Indian stock news candidates and return a JSON array with one entry per candidate id:\n${JSON.stringify(
    compactPayload
  )}`;

  const modelsToTry = [MODEL_PRIMARY, MODEL_FALLBACK];
  for (const model of modelsToTry) {
    try {
      const config: Record<string, unknown> = {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: 'application/json',
        responseSchema: AI_NEWS_REVIEW_SCHEMA,
      };
      if (model === MODEL_PRIMARY) {
        config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
      }

      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
      const genPromise = ai.models.generateContent({
        model,
        contents: prompt,
        config,
      });
      // Prevent late unhandled rejection if timeout wins the race
      genPromise.catch(() => undefined);

      let response: Awaited<typeof genPromise>;
      try {
        response = await Promise.race([
          genPromise,
          new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => reject(new Error('Gemini news review timeout')), 12_000);
            timeoutHandle.unref?.();
          }),
        ]);
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
      }

      const rawText = (response.text ?? '').trim();
      if (!rawText) continue;
      const parsed = JSON.parse(rawText) as Array<Partial<AiNewsReviewResult>>;
      if (!Array.isArray(parsed)) continue;

      const cleaned: AiNewsReviewResult[] = [];
      for (const row of parsed) {
        const id = String(row.id || '').trim();
        if (!id) continue;
        const dirRaw = String(row.direction || '').trim().toUpperCase();
        const direction: 'BUY' | 'SELL' | 'NEUTRAL' =
          dirRaw === 'BUY' ? 'BUY' : dirRaw === 'SELL' ? 'SELL' : 'NEUTRAL';
        const scoreNum = Number(row.impactScore);
        const impactScore = Number.isFinite(scoreNum)
          ? Math.max(1, Math.min(10, Math.round(scoreNum * 10) / 10))
          : 5;
        const isCorrectBeneficiary = Boolean(row.isCorrectBeneficiary);
        const keep =
          Boolean(row.keep) &&
          isCorrectBeneficiary &&
          direction !== 'NEUTRAL' &&
          impactScore >= 6;
        const hinglishSummary = String(row.hinglishSummary || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 180);
        const rejectReason = String(row.rejectReason || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 180);

        cleaned.push({
          id,
          keep,
          isCorrectBeneficiary,
          direction,
          impactScore,
          hinglishSummary,
          rejectReason: keep
            ? ''
            : rejectReason ||
              (!isCorrectBeneficiary
                ? 'Matched stock is not the primary beneficiary of this news'
                : direction === 'NEUTRAL'
                  ? 'Neutral or non-directional market news'
                  : 'Low-impact or non-material news catalyst'),
        });
      }
      return cleaned;
    } catch {
      // Try fallback model before giving up gracefully
    }
  }
  return null;
}

/**
 * Reads and filters candidate news items using Gemini AI in a single fast batch call.
 * Uses a 24h in-memory cache so the same headline is never re-analyzed on subsequent ticks.
 * Returns a map keyed by candidate.id. If GEMINI_API_KEY is unavailable or request fails,
 * returns only cached entries (empty map) so deterministic filtering continues safely.
 */
export async function reviewNewsCandidatesWithAi(
  candidates: AiNewsCandidateInput[]
): Promise<Map<string, AiNewsReviewResult>> {
  const results = new Map<string, AiNewsReviewResult>();
  if (candidates.length === 0) return results;

  const nowMs = Date.now();
  const uncached: AiNewsCandidateInput[] = [];

  for (const c of candidates) {
    const cached = getCachedReview(c.symbol, c.title, nowMs);
    if (cached) {
      results.set(c.id, { ...cached, id: c.id });
    } else {
      uncached.push(c);
    }
  }

  if (uncached.length === 0) return results;

  const ai = createServerGeminiClient();
  if (!ai) return results;

  for (let i = 0; i < uncached.length; i += MAX_BATCH_SIZE) {
    const batch = uncached.slice(i, i + MAX_BATCH_SIZE);
    const batchById = new Map(batch.map((b) => [b.id, b]));
    const reviewed = await callGeminiBatchReview(ai, batch);
    if (!reviewed) continue;

    for (const item of reviewed) {
      const orig = batchById.get(item.id);
      if (!orig) continue;
      setCachedReview(orig.symbol, orig.title, item, nowMs);
      results.set(item.id, item);
    }
  }

  return results;
}

export function clearAiNewsReviewCacheForTest(): void {
  reviewCache.clear();
}
