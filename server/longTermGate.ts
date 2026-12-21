import type {
  MultibaggerLongTermGateResponse,
  MultibaggerLongTermGateVerdict,
} from '../src/types.ts';
import {
  buildDeepResearchFromData,
  fetchChartMetrics,
  fetchLiveFundamentals,
  mapWithConcurrency,
} from './marketEngine.ts';

export interface LongTermGateRequestItem {
  symbol: string;
  exchange?: 'NSE' | 'BSE';
  companyName?: string;
  sector?: string;
}

const LONG_TERM_GATE_CACHE_TTL_MS = 15 * 60 * 1000; // 15 min per-symbol cache
const MAX_BATCH_SIZE = 60;
const BENCH_CACHE_TTL_MS = 15 * 60 * 1000;

const symbolCache = new Map<
  string,
  { fetchedAtMs: number; verdict: MultibaggerLongTermGateVerdict }
>();
const benchCache = new Map<
  string,
  { fetchedAtMs: number; metrics: Awaited<ReturnType<typeof fetchChartMetrics>> }
>();

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function clearLongTermGateCacheForTests(): void {
  symbolCache.clear();
  benchCache.clear();
}

export function classifyLongTermGatePass(
  recommendation: 'BUY' | 'WAIT' | 'AVOID'
): boolean {
  // Option A: BUY and WAIT pass; AVOID is filtered out.
  return recommendation === 'BUY' || recommendation === 'WAIT';
}

async function getCachedBenchmark(exchange: 'NSE' | 'BSE') {
  const benchSymbol = exchange === 'BSE' ? '^BSESN' : '^NSEI';
  const cached = benchCache.get(benchSymbol);
  if (cached && Date.now() - cached.fetchedAtMs < BENCH_CACHE_TTL_MS) {
    return cached.metrics;
  }
  const metrics = await fetchChartMetrics(benchSymbol, exchange).catch(() => null);
  benchCache.set(benchSymbol, { fetchedAtMs: Date.now(), metrics });
  return metrics;
}

/**
 * Evaluates a batch of SQGLP or IPO Multibagger stocks through the exact existing
 * Long-Term HD Check engine (computeHdLongTermRiskPlan + buildHdDualHorizonAnalyses)
 * with zero Gemini calls, polite concurrency, and 15-min caching.
 */
export async function evaluateLongTermGateBatch(
  rawItems: LongTermGateRequestItem[],
  options?: { forceRefresh?: boolean }
): Promise<MultibaggerLongTermGateResponse> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const seen = new Set<string>();
  const items: Array<{
    symbol: string;
    exchange: 'NSE' | 'BSE';
    companyName: string;
    sector: string;
  }> = [];

  for (const raw of rawItems) {
    const symbol = String(raw.symbol || '').trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
    if (!symbol || seen.has(symbol)) continue;
    seen.add(symbol);
    items.push({
      symbol,
      exchange: raw.exchange === 'BSE' ? 'BSE' : 'NSE',
      companyName: String(raw.companyName || symbol).trim(),
      sector: String(raw.sector || 'Equities').trim(),
    });
    if (items.length >= MAX_BATCH_SIZE) break;
  }

  const results: Record<string, MultibaggerLongTermGateVerdict> = {};
  const toFetch: typeof items = [];
  const now = Date.now();

  for (const item of items) {
    const cacheKey = `${item.exchange}:${item.symbol}`;
    const hit = symbolCache.get(cacheKey);
    if (!forceRefresh && hit && now - hit.fetchedAtMs < LONG_TERM_GATE_CACHE_TTL_MS) {
      results[item.symbol] = hit.verdict;
    } else {
      toFetch.push(item);
    }
  }

  if (toFetch.length > 0) {
    const needsNseBench = toFetch.some((i) => i.exchange === 'NSE');
    const needsBseBench = toFetch.some((i) => i.exchange === 'BSE');
    const [nseBench, bseBench] = await Promise.all([
      needsNseBench ? getCachedBenchmark('NSE') : Promise.resolve(null),
      needsBseBench ? getCachedBenchmark('BSE') : Promise.resolve(null),
    ]);

    await mapWithConcurrency(toFetch, 4, async (item) => {
      const bench = item.exchange === 'BSE' ? bseBench : nseBench;
      const cacheKey = `${item.exchange}:${item.symbol}`;
      try {
        const [mRes, fundRes] = await Promise.allSettled([
          fetchChartMetrics(item.symbol, item.exchange),
          fetchLiveFundamentals(item.symbol, item.exchange),
        ]);
        const m = mRes.status === 'fulfilled' ? mRes.value : null;
        const fund = fundRes.status === 'fulfilled' ? fundRes.value : null;

        if (!m || !Number.isFinite(m.currentPrice) || m.currentPrice <= 0) {
          const fallbackVerdict: MultibaggerLongTermGateVerdict = {
            symbol: item.symbol,
            exchange: item.exchange,
            recommendation: 'AVOID',
            passed: false,
            rating: 0,
            actionLabel: 'Data Unavailable',
            summary: `Live ${item.exchange} chart data nahi mila — Long-Term rule check verify nahi ho paya.`,
            holdingWindow: '6M–5Y',
            timeframe: '6 Months – 5 Years',
            entryMin: 0,
            entryMax: 0,
            entryMid: 0,
            stopLoss: 0,
            trailedSlAfterT1: 0,
            target1: 0,
            target2: 0,
            riskReward: '—',
            levelsValid: false,
            currentPrice: 0,
            hardSl25Price: 0,
            hardSl30Price: 0,
            suitabilityTag: 'Avoid Both (Weak / Risky)',
            asOfDate: new Date().toISOString().slice(0, 10),
            error: 'Live chart data unavailable',
          };
          results[item.symbol] = fallbackVerdict;
          return;
        }

        const report = buildDeepResearchFromData({
          query: item.symbol,
          requestedMarket: item.exchange,
          resolved: {
            symbol: item.symbol,
            market: item.exchange,
            companyName: item.companyName,
            sector: item.sector,
            requestedExchange: item.exchange,
          },
          m,
          bench,
          fund,
          language: 'hinglish',
          newsSummary: null,
          options: {
            mode: 'FRESH_RESEARCH',
            purpose: 'long_term',
          },
        });

        const lt = report.longTermAnalysis;
        const cmp = round2(m.currentPrice);
        const rec = lt?.recommendation ?? 'AVOID';
        const verdict: MultibaggerLongTermGateVerdict = {
          symbol: item.symbol,
          exchange: item.exchange,
          recommendation: rec,
          passed: classifyLongTermGatePass(rec),
          rating: lt?.rating ?? 0,
          actionLabel: lt?.actionLabel ?? rec,
          summary: lt?.summary ?? '',
          holdingWindow: lt?.holdingWindow ?? '6M–5Y',
          timeframe: lt?.timeframe ?? '6 Months – 5 Years',
          entryMin: round2(lt?.entryMin ?? 0),
          entryMax: round2(lt?.entryMax ?? 0),
          entryMid: round2(lt?.entryMid ?? 0),
          stopLoss: round2(lt?.stopLoss ?? 0),
          trailedSlAfterT1: round2(lt?.trailedSlAfterT1 ?? 0),
          target1: round2(lt?.target1 ?? 0),
          target2: round2(lt?.target2 ?? 0),
          riskReward: lt?.riskReward ?? '—',
          levelsValid: Boolean(lt?.levelsValid),
          currentPrice: cmp,
          hardSl25Price: round2(cmp * 0.75),
          hardSl30Price: round2(cmp * 0.7),
          suitabilityTag: report.suitabilityTag ?? 'Avoid Both (Weak / Risky)',
          asOfDate: m.asOfDate || new Date().toISOString().slice(0, 10),
        };

        symbolCache.set(cacheKey, { fetchedAtMs: Date.now(), verdict });
        results[item.symbol] = verdict;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Long-Term check failed';
        results[item.symbol] = {
          symbol: item.symbol,
          exchange: item.exchange,
          recommendation: 'AVOID',
          passed: false,
          rating: 0,
          actionLabel: 'Check Failed',
          summary: msg,
          holdingWindow: '6M–5Y',
          timeframe: '6 Months – 5 Years',
          entryMin: 0,
          entryMax: 0,
          entryMid: 0,
          stopLoss: 0,
          trailedSlAfterT1: 0,
          target1: 0,
          target2: 0,
          riskReward: '—',
          levelsValid: false,
          currentPrice: 0,
          hardSl25Price: 0,
          hardSl30Price: 0,
          suitabilityTag: 'Avoid Both (Weak / Risky)',
          asOfDate: new Date().toISOString().slice(0, 10),
          error: msg,
        };
      }
    });
  }

  const allValues = Object.values(results);
  return {
    results,
    checkedCount: allValues.length,
    passedCount: allValues.filter((v) => v.passed).length,
    generatedAt: new Date().toISOString(),
  };
}
