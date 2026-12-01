import fs from 'fs';
import path from 'path';
import type {
  LockedCallSection,
  LockedDeskResponse,
  LockedDeskSummary,
  LockedSystemCall,
  PortfolioAction,
  PortfolioAnalyzeResponse,
  PortfolioHolding,
  PortfolioHoldingAdvice,
  ResearchLanguage,
  SwingMarket,
} from '../src/types.ts';
import {
  BSE_LIQUID_UNIVERSE,
  buildSectionRiskLevels,
  ChartMetrics,
  computeCallAccuracyScore,
  computeFundamentalFairValue,
  computeTrailingSlAfterT1,
  evaluateCandidate,
  fetchChartMetrics,
  fetchLiveFundamentals,
  fmtCurrency,
  isFinancialSector,
  KAB_EXIT_RULE_EXACT,
  LiveFundamentals,
  mapWithConcurrency,
  NIFTY_500_UNIVERSE,
  resolveSymbolQuery,
  round2,
} from './marketEngine.ts';

const LOCKED_CALLS_FILE = path.resolve(process.cwd(), 'data', 'locked-calls.json');

interface LockedCallsStore {
  version: number;
  updatedAt: string;
  calls: LockedSystemCall[];
}

interface DailyCandle {
  dateIso: string; // YYYY-MM-DD
  tsMs: number;
  high: number;
  low: number;
  close: number;
}

const activeMutex = new Map<string, Promise<LockedDeskResponse>>();

function formatShortDate(isoOrDate: string | Date, includeYear = true): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  return d
    .toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      ...(includeYear ? { year: 'numeric' as const } : {}),
    })
    .toUpperCase();
}

function readLockedStore(): LockedCallsStore {
  try {
    if (fs.existsSync(LOCKED_CALLS_FILE)) {
      const raw = fs.readFileSync(LOCKED_CALLS_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as LockedCallsStore;
      if (parsed && Array.isArray(parsed.calls)) {
        return parsed;
      }
    }
  } catch {
    // Fall back to empty store cleanly
  }
  return { version: 1, updatedAt: new Date().toISOString(), calls: [] };
}

function writeLockedStore(store: LockedCallsStore): void {
  try {
    const dir = path.dirname(LOCKED_CALLS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${LOCKED_CALLS_FILE}.tmp`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ ...store, updatedAt: new Date().toISOString() }, null, 2),
      'utf-8'
    );
    fs.renameSync(tmpPath, LOCKED_CALLS_FILE);
  } catch (err) {
    console.error('Failed to persist locked-calls.json:', err);
  }
}

async function fetchDailyCandlesSince(
  symbol: string,
  market: SwingMarket,
  sinceIso: string
): Promise<{
  candles: DailyCandle[];
  currentPrice: number;
  prevClose: number;
  dayChangePct: number;
} | null> {
  const cleanSym = symbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  const yahooSymbol = market === 'BSE' ? `${cleanSym}.BO` : `${cleanSym}.NS`;
  const sinceMs = Date.parse(sinceIso);
  const daysBack = Number.isNaN(sinceMs)
    ? 90
    : Math.max(5, Math.ceil((Date.now() - sinceMs) / (24 * 60 * 60 * 1000)) + 5);
  const range = daysBack <= 30 ? '1mo' : daysBack <= 90 ? '3mo' : daysBack <= 180 ? '6mo' : '2y';

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    yahooSymbol
  )}?range=${range}&interval=1d`;

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          meta?: {
            regularMarketPrice?: number;
            previousClose?: number;
            regularMarketChangePercent?: number;
          };
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
            }>;
          };
        }>;
      };
    };

    const result = json.chart?.result?.[0];
    const meta = result?.meta;
    const timestamps = result?.timestamp || [];
    const quote = result?.indicators?.quote?.[0];
    if (!meta || !quote?.close || timestamps.length === 0) return null;

    const sinceDateStr = Number.isNaN(sinceMs)
      ? '1970-01-01'
      : new Date(sinceMs).toISOString().slice(0, 10);

    const candles: DailyCandle[] = [];
    let lastValidClose = 0;
    let prevValidClose = 0;

    for (let i = 0; i < timestamps.length; i++) {
      const c = quote.close[i];
      if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue;
      prevValidClose = lastValidClose || c;
      lastValidClose = c;

      const tsMs = timestamps[i] * 1000;
      const dateIso = new Date(tsMs).toISOString().slice(0, 10);
      // Only inspect candles strictly AFTER the call issuance date to check first-hit SL/Target cleanly
      if (dateIso > sinceDateStr) {
        const h = typeof quote.high?.[i] === 'number' && Number.isFinite(quote.high[i] as number) ? (quote.high[i] as number) : c;
        const l = typeof quote.low?.[i] === 'number' && Number.isFinite(quote.low[i] as number) ? (quote.low[i] as number) : c;
        candles.push({
          dateIso,
          tsMs,
          high: round2(Math.max(h, c)),
          low: round2(Math.min(l, c)),
          close: round2(c),
        });
      }
    }

    const currentPrice = round2(meta.regularMarketPrice || lastValidClose);
    const prevClose = round2(
      meta.previousClose ||
        (Math.abs(currentPrice - lastValidClose) > 0.01 ? lastValidClose : prevValidClose || currentPrice)
    );
    const dayChangePct =
      typeof meta.regularMarketChangePercent === 'number'
        ? round2(meta.regularMarketChangePercent)
        : prevClose > 0
          ? round2(((currentPrice - prevClose) / prevClose) * 100)
          : 0;

    return { candles, currentPrice, prevClose, dayChangePct };
  } catch {
    return null;
  }
}

async function refreshActiveCallStatus(call: LockedSystemCall): Promise<LockedSystemCall> {
  if (call.isClosed) return call;

  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const calledMs = Date.parse(call.calledAt) || nowMs;
  const expiryMs = Date.parse(call.expiryAt) || calledMs + call.expiryDays * 24 * 60 * 60 * 1000;
  const daysHeld = Math.max(0, Math.floor((nowMs - calledMs) / (24 * 60 * 60 * 1000)));

  const feed = await fetchDailyCandlesSince(call.symbol, call.market, call.calledAt);
  if (!feed || feed.currentPrice <= 0) {
    return {
      ...call,
      daysHeld,
      lastCheckedAt: nowIso,
    };
  }

  let status = call.status;
  let isClosed = false;
  let outcome = call.outcome;
  let t1HitAt = call.t1HitAt;
  let t1HitDateLabel = call.t1HitDateLabel;
  let closedAt: string | undefined;
  let closedDateLabel: string | undefined;
  let closedPrice: number | undefined;
  let closedReason: string | undefined;
  let highest = Math.max(call.highestPriceSinceCall || call.entryPriceRef, feed.currentPrice);
  let lowest = Math.min(call.lowestPriceSinceCall || call.entryPriceRef, feed.currentPrice);

  // Walk chronological daily candles AFTER call date to verify honestly what hit FIRST (SL vs T1 vs T2)
  for (const bar of feed.candles) {
    if (bar.high > highest) highest = bar.high;
    if (bar.low < lowest) lowest = bar.low;

    const alreadyHitT1 = Boolean(t1HitAt) || status === 'TARGET_1_HIT';

    if (!alreadyHitT1) {
      // Conservative honesty rule: if same day touches SL, count SL hit first unless open-to-high clearly didn't breach SL
      if (bar.low <= call.stopLoss) {
        status = 'SL_HIT';
        isClosed = true;
        outcome = 'LOSS';
        closedAt = `${bar.dateIso}T15:30:00.000Z`;
        closedDateLabel = formatShortDate(bar.dateIso);
        closedPrice = call.stopLoss;
        closedReason = `Stoploss (${fmtCurrency(call.stopLoss, call.currency)}) pehle hit hua (${closedDateLabel}) — auto Closed.`;
        break;
      }
      if (bar.high >= call.target2) {
        status = 'TARGET_2_HIT';
        isClosed = true;
        outcome = 'WIN';
        t1HitAt = `${bar.dateIso}T15:30:00.000Z`;
        t1HitDateLabel = formatShortDate(bar.dateIso);
        closedAt = `${bar.dateIso}T15:30:00.000Z`;
        closedDateLabel = formatShortDate(bar.dateIso);
        closedPrice = call.target2;
        closedReason = `Target 2 (${fmtCurrency(call.target2, call.currency)}) achieve hua (${closedDateLabel}) — Full Profit Closed!`;
        break;
      }
      if (bar.high >= call.target1) {
        status = 'TARGET_1_HIT';
        t1HitAt = `${bar.dateIso}T15:30:00.000Z`;
        t1HitDateLabel = formatShortDate(bar.dateIso);
      }
    } else {
      // Step 4: T1 already achieved earlier — Book 30% at T1 & trail SL up by 50% towards Entry (applied once, never downward!)
      const trailedSl = computeTrailingSlAfterT1(call.entryPriceRef, call.stopLoss);
      if (bar.high >= call.target2) {
        status = 'TARGET_2_HIT';
        isClosed = true;
        outcome = 'WIN';
        closedAt = `${bar.dateIso}T15:30:00.000Z`;
        closedDateLabel = formatShortDate(bar.dateIso);
        closedPrice = round2(0.3 * call.target1 + 0.7 * call.target2);
        closedReason = `Target 2 (${fmtCurrency(call.target2, call.currency)}) achieve hua (${closedDateLabel}) — 30% T1 + 70% T2 Full Profit Closed!`;
        break;
      }
      if (bar.low <= trailedSl) {
        // 30% booked at T1 + 70% exited at trailed SL -> blended result
        const blendedExit = round2(0.3 * call.target1 + 0.7 * trailedSl);
        status = 'T1_CLOSED_PROFIT';
        isClosed = true;
        outcome = blendedExit >= call.entryPriceRef ? 'WIN' : 'NEUTRAL';
        closedAt = `${bar.dateIso}T15:30:00.000Z`;
        closedDateLabel = formatShortDate(bar.dateIso);
        closedPrice = blendedExit;
        closedReason = `Target 1 (${fmtCurrency(call.target1, call.currency)}) par 30% book ke baad trailed SL (${fmtCurrency(trailedSl, call.currency)}, 50% towards Entry) hit hua — Gains Locked!`;
        break;
      }
    }
  }

  // Also check live intraday quote if call is still active today (including same-day call)
  if (!isClosed) {
    const alreadyHitT1 = Boolean(t1HitAt) || status === 'TARGET_1_HIT';
    const trailedSl = computeTrailingSlAfterT1(call.entryPriceRef, call.stopLoss);

    if (!alreadyHitT1 && feed.currentPrice <= call.stopLoss) {
      status = 'SL_HIT';
      isClosed = true;
      outcome = 'LOSS';
      closedAt = nowIso;
      closedDateLabel = formatShortDate(nowIso);
      closedPrice = call.stopLoss;
      closedReason = `Live price Stoploss (${fmtCurrency(call.stopLoss, call.currency)}) ke neeche aa gaya — auto Closed.`;
    } else if (alreadyHitT1 && feed.currentPrice <= trailedSl) {
      const blendedExit = round2(0.3 * call.target1 + 0.7 * trailedSl);
      status = 'T1_CLOSED_PROFIT';
      isClosed = true;
      outcome = blendedExit >= call.entryPriceRef ? 'WIN' : 'NEUTRAL';
      closedAt = nowIso;
      closedDateLabel = formatShortDate(nowIso);
      closedPrice = blendedExit;
      closedReason = `Target 1 (${fmtCurrency(call.target1, call.currency)}) par 30% book ke baad trailed SL (${fmtCurrency(trailedSl, call.currency)}) hit hua — Gains Locked!`;
    } else if (feed.currentPrice >= call.target2) {
      status = 'TARGET_2_HIT';
      isClosed = true;
      outcome = 'WIN';
      if (!t1HitAt) {
        t1HitAt = nowIso;
        t1HitDateLabel = formatShortDate(nowIso);
      }
      closedAt = nowIso;
      closedDateLabel = formatShortDate(nowIso);
      closedPrice = alreadyHitT1 ? round2(0.3 * call.target1 + 0.7 * call.target2) : call.target2;
      closedReason = `Target 2 (${fmtCurrency(call.target2, call.currency)}) live achieve hua — Full Profit Closed!`;
    } else if (!alreadyHitT1 && feed.currentPrice >= call.target1) {
      status = 'TARGET_1_HIT';
      t1HitAt = nowIso;
      t1HitDateLabel = formatShortDate(nowIso);
    } else if (call.section !== 'long_term' && Number.isFinite(expiryMs) && expiryMs > 0 && nowMs > expiryMs) {
      status = 'EXPIRED';
      isClosed = true;
      closedAt = nowIso;
      closedDateLabel = formatShortDate(nowIso);
      const effectiveExit = alreadyHitT1
        ? round2(0.3 * call.target1 + 0.7 * feed.currentPrice)
        : feed.currentPrice;
      closedPrice = effectiveExit;
      const ret = call.entryPriceRef > 0 ? ((effectiveExit - call.entryPriceRef) / call.entryPriceRef) * 100 : 0;
      outcome = ret >= 2 ? 'WIN' : ret <= -1 ? 'LOSS' : 'NEUTRAL';
      closedReason = `Holding window (${call.expiryDays}d) poora hua — ${fmtCurrency(effectiveExit, call.currency)} par auto Closed.`;
    }
  }

  const refExitPrice = isClosed && closedPrice ? closedPrice : feed.currentPrice;
  const liveReturnPct =
    call.entryPriceRef > 0
      ? round2(((refExitPrice - call.entryPriceRef) / call.entryPriceRef) * 100)
      : 0;

  return {
    ...call,
    status,
    isClosed,
    outcome,
    currentPrice: feed.currentPrice,
    dayChangePct: feed.dayChangePct,
    liveReturnPct,
    highestPriceSinceCall: round2(highest),
    lowestPriceSinceCall: round2(lowest),
    t1HitAt,
    t1HitDateLabel,
    closedAt,
    closedDateLabel,
    closedPrice,
    closedReason,
    daysHeld,
    lastCheckedAt: nowIso,
  };
}

function parseRrRatio(rr: string): number {
  const m = rr.match(/1\s*:\s*(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : 1.5;
}

async function evaluateMarketRegime(
  market: SwingMarket
): Promise<{
  regime: 'BULLISH' | 'NEUTRAL' | 'WEAK';
  benchRet1M: number;
  benchRet3M: number;
  note: string;
}> {
  const benchSym = market === 'BSE' ? '^BSESN' : '^NSEI';
  const benchName = market === 'BSE' ? 'BSE Sensex' : 'Nifty 50';
  const bench = await fetchChartMetrics(benchSym, market, false);

  if (!bench) {
    return {
      regime: 'NEUTRAL',
      benchRet1M: 0,
      benchRet3M: 0,
      note: `${benchName} benchmark live check — strict A+ filter active.`,
    };
  }

  const above50 = bench.currentPrice >= bench.ema50;
  const above200 = bench.currentPrice >= bench.ema200;

  if (!above50 && bench.ret1M <= -3.5) {
    return {
      regime: 'WEAK',
      benchRet1M: bench.ret1M,
      benchRet3M: bench.ret3M,
      note: `${benchName} weak zone me hai (50 EMA ke neeche, 1M ${bench.ret1M}%) — naye calls rok diye gaye hain, cash safe rakhein.`,
    };
  }

  if (above50 && above200 && bench.ret1M >= 0) {
    return {
      regime: 'BULLISH',
      benchRet1M: bench.ret1M,
      benchRet3M: bench.ret3M,
      note: `${benchName} bullish uptrend me hai (1M ${bench.ret1M >= 0 ? '+' : ''}${bench.ret1M}%) — sirf high-conviction A+ setups lock honge.`,
    };
  }

  return {
    regime: 'NEUTRAL',
    benchRet1M: bench.ret1M,
    benchRet3M: bench.ret3M,
    note: `${benchName} selective / consolidation zone me hai (1M ${bench.ret1M >= 0 ? '+' : ''}${bench.ret1M}%) — sirf ultra-strong leaders pass honge.`,
  };
}

async function discoverNewHighConvictionCalls(params: {
  section: LockedCallSection;
  market: SwingMarket;
  language: ResearchLanguage;
  slotsAvailable: number;
  excludedSymbols: Set<string>;
  benchRet1M: number;
  benchRet3M: number;
}): Promise<LockedSystemCall[]> {
  const { section, market, language, slotsAvailable, excludedSymbols, benchRet1M, benchRet3M } = params;
  if (slotsAvailable <= 0) return [];

  // Unified India (NSE + BSE) universe: NSE primary for dual-listed stocks + BSE-exclusive liquid stocks
  type TaggedStock = (typeof NIFTY_500_UNIVERSE)[number] & { stockMarket: SwingMarket };
  const unifiedUniverse: TaggedStock[] = [];
  const seenSyms = new Set<string>();
  for (const s of NIFTY_500_UNIVERSE) {
    const u = s.symbol.toUpperCase();
    if (!seenSyms.has(u) && !excludedSymbols.has(u)) {
      seenSyms.add(u);
      unifiedUniverse.push({ ...s, stockMarket: 'NSE' });
    }
  }
  for (const s of BSE_LIQUID_UNIVERSE) {
    const u = s.symbol.toUpperCase();
    if (!seenSyms.has(u) && !excludedSymbols.has(u)) {
      seenSyms.add(u);
      unifiedUniverse.push({ ...s, stockMarket: 'BSE' });
    }
  }

  // Stage 1: Fetch chart metrics across the entire unified deterministic universe (strict single-exchange feed per stock!)
  const chartResults = await mapWithConcurrency(unifiedUniverse, 8, async (stock) => {
    const m = await fetchChartMetrics(stock.symbol, stock.stockMarket, false);
    if (!m || m.currentPrice <= 0) return null;
    if (m.isMultiYearWeak) return null;

    // BSE exchange-only turnover is typically 5-15% of combined India volume for blue chips
    const minLiq =
      section === 'long_term'
        ? stock.stockMarket === 'BSE'
          ? 2
          : 30
        : stock.stockMarket === 'BSE'
          ? 1.5
          : 20;
    if (m.avgTurnoverCr < minLiq) return null;

    const above20 = m.currentPrice >= m.ema20;
    const above50 = m.currentPrice >= m.ema50;
    const above200 = m.currentPrice >= m.ema200;

    if (section === 'swing') {
      // Ultra-strict Swing (1W–2M) pre-filter: clean uptrend, strict RSI 45–65 & within 3% of 20 EMA, positive momentum
      if (!above20 || !above50 || !above200) return null;
      if (m.ema200SlopePct < 0) return null;
      if (m.rsi14 < 45 || m.rsi14 > 65) return null;
      if (m.macdHist <= 0) return null;
      if (m.atrPct < 1.0 || m.atrPct > 4.6) return null;
      if (m.ret1M < benchRet1M) return null;
      const dist20 = m.ema20 > 0 ? Math.abs((m.currentPrice - m.ema20) / m.ema20) * 100 : 100;
      if (dist20 > 3.0) return null;
    } else {
      // Ultra-strict Long Term (6M–5Y) pre-filter: proven compounder above rising 200 DMA, RSI 45–65 within 3% of 20 EMA
      if (!above200 || m.ema200SlopePct <= 0) return null;
      if (m.ret1Y < 8 || m.ret3Y < 20) return null;
      if (m.drawdownFromHighPct < -22) return null;
      if (m.rsi14 < 45 || m.rsi14 > 65) return null;
      const dist20 = m.ema20 > 0 ? Math.abs((m.currentPrice - m.ema20) / m.ema20) * 100 : 100;
      if (dist20 > 3.0) return null;
    }

    const preScore =
      (m.ret1M - benchRet1M) * 0.4 +
      (m.ret3M - benchRet3M) * 0.35 +
      (m.volumeRatio >= 1.1 ? 8 : 0) +
      (section === 'long_term' ? Math.min(30, m.ret3Y * 0.2) : Math.min(12, m.ret1W * 1.2));

    return { stock, m, preScore };
  });

  const topShortlist = chartResults
    .filter((x): x is { stock: TaggedStock; m: ChartMetrics; preScore: number } => x !== null)
    .sort((a, b) => b.preScore - a.preScore)
    .slice(0, 14);

  if (topShortlist.length === 0) return [];

  // Stage 2: Deep Fundamental + 8-Point Audit on top deterministic shortlist
  const audited = await mapWithConcurrency(topShortlist, 5, async ({ stock, m }) => {
    const fund: LiveFundamentals | null = await fetchLiveFundamentals(stock.symbol, stock.stockMarket);
    const isFin = isFinancialSector(stock.sector, stock.name);
    const evalRes = evaluateCandidate(stock, m, benchRet1M, benchRet3M, section, stock.stockMarket, 'nifty500', fund);
    const risk = buildSectionRiskLevels(m, section, 'nifty500');
    const valuation = computeFundamentalFairValue(m, fund, stock.sector, stock.name);

    const passCount = evalRes.parameters.filter((p) => p.status === 'pass').length;
    const failCount = evalRes.parameters.filter((p) => p.status === 'fail').length;
    const rrNum = parseRrRatio(risk.riskReward);

    // Zero-Fail High-Accuracy Gate + Step 2/5 Strict RSI & Level Validation
    if (failCount > 0) return null;
    if (!risk.levelsValid || !risk.buySignalAllowed) return null;

    if (section === 'swing') {
      if (evalRes.hdRating < 7.8 || passCount < 6 || rrNum < 2.0) return null;
      // Quality safety check: reject loss-making or high-debt non-financial companies even in Swing
      if (!isFin && fund?.debtToEquityRatio !== null && fund?.debtToEquityRatio !== undefined && fund.debtToEquityRatio > 1.5) {
        return null;
      }
      if (fund?.roePct !== null && fund?.roePct !== undefined && fund.roePct < 10) return null;
    } else {
      // Long Term (6M–5Y) Strict Compounder Gate
      if (evalRes.hdRating < 8.0 || passCount < 6 || rrNum < 2.2) return null;
      if (fund?.roePct !== null && fund?.roePct !== undefined && fund.roePct < (isFin ? 13.5 : 15)) {
        return null;
      }
      if (!isFin && fund?.debtToEquityRatio !== null && fund?.debtToEquityRatio !== undefined && fund.debtToEquityRatio > 0.75) {
        return null;
      }
      if (valuation.upsidePct < -12) return null; // Avoid extreme bubble valuation
    }

    // Deterministic final conviction score (no randomness!)
    const convictionScore =
      evalRes.hdRating * 10 +
      passCount * 3 +
      rrNum * 2.5 +
      (fund?.roePct ? Math.min(fund.roePct, 30) * 0.25 : 0) +
      (section === 'long_term' ? Math.max(-5, Math.min(15, valuation.upsidePct * 0.35)) : 0);

    return { stock, m, fund, evalRes, risk, valuation, passCount, convictionScore };
  });

  // Sector diversification: avoid picking 2 stocks from the exact same sector at once
  const ranked = audited
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.convictionScore - a.convictionScore || a.stock.symbol.localeCompare(b.stock.symbol));

  const picked: typeof ranked = [];
  const usedSectors = new Set<string>();
  for (const item of ranked) {
    if (picked.length >= slotsAvailable) break;
    if (usedSectors.has(item.stock.sector) && ranked.length > slotsAvailable) continue;
    usedSectors.add(item.stock.sector);
    picked.push(item);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const isEn = language === 'en';

  return picked.map(({ stock, m, evalRes, risk, valuation, passCount }) => {
    const expiryDate = new Date(now.getTime() + risk.expiryDays * 24 * 60 * 60 * 1000);
    const entryMid = risk.entryMid ?? round2((risk.entryMin + risk.entryMax) / 2);

    const entryRule = isEn
      ? `${risk.actionLabel}: Entry Zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} (RSI ${m.rsi14}, within 3% of 20 EMA ${fmtCurrency(m.ema20, m.currency)}).`
      : `${risk.actionLabel}: Entry Zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} (RSI ${m.rsi14}, 20 EMA ${fmtCurrency(m.ema20, m.currency)} ke 3% ke andar).`;

    const exitRule = `Strict SL ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}). ${KAB_EXIT_RULE_EXACT} Target 1: ${fmtCurrency(risk.target1, m.currency)} · Trailed SL: ${fmtCurrency(risk.trailedSlAfterT1 ?? risk.stopLoss, m.currency)} · Target 2: ${fmtCurrency(risk.target2, m.currency)}.`;

    const rationale =
      section === 'long_term'
        ? isEn
          ? `${stock.name} passed ${passCount}/8 strict compounder checks (HD Rating ${evalRes.hdRating}/10, Fair Value ${fmtCurrency(valuation.fairValue, m.currency)}, 3Y ${m.ret3Y >= 0 ? '+' : ''}${m.ret3Y}%) with rising 200 DMA structure.`
          : `${stock.name} ne ${passCount}/8 strict long-term checks pass kiye hain (HD Rating ${evalRes.hdRating}/10, Fair Value ${fmtCurrency(valuation.fairValue, m.currency)}, 3Y ${m.ret3Y >= 0 ? '+' : ''}${m.ret3Y}%) aur rising 200 DMA ke upar strong hai.`
        : isEn
          ? `${stock.name} passed ${passCount}/8 high-conviction swing checks (HD Rating ${evalRes.hdRating}/10, RSI ${m.rsi14}, above 20/50/200 EMA, R:R ${risk.riskReward}).`
          : `${stock.name} ne ${passCount}/8 high-conviction swing checks pass kiye hain (HD Rating ${evalRes.hdRating}/10, RSI ${m.rsi14}, 20/50/200 EMA ke upar, R:R ${risk.riskReward}).`;

    const rrNum = parseRrRatio(risk.riskReward);
    const accuracyScore = computeCallAccuracyScore({
      hdRating: evalRes.hdRating,
      passCount,
      totalChecks: evalRes.parameters.length,
      rrValue: rrNum,
      volumeRatio: m.volumeRatio,
    });

    return {
      id: `lock_${section}_${stock.stockMarket}_${stock.symbol}_${now.getTime()}`,
      section,
      market: stock.stockMarket,
      symbol: stock.symbol,
      companyName: m.companyName || stock.name,
      exchange: m.exchange,
      sector: stock.sector,
      currency: m.currency,
      calledAt: nowIso,
      callDateLabel: formatShortDate(nowIso, true),
      expiryAt: section === 'long_term' ? '' : expiryDate.toISOString(),
      callExpiryLabel: section === 'long_term' ? '' : formatShortDate(expiryDate, true),
      expiryDays: section === 'long_term' ? 0 : risk.expiryDays,
      holdingWindow: section === 'long_term' ? 'Long Term (1Y+)' : risk.holdingWindow,
      entryPriceRef: entryMid,
      entryMin: risk.entryMin,
      entryMax: risk.entryMax,
      stopLoss: risk.stopLoss,
      target1: risk.target1,
      target2: risk.target2,
      riskReward: risk.riskReward,
      slLogic: risk.slLogic,
      targetLogic: risk.targetLogic,
      expiryLogic: section === 'long_term' ? '' : risk.expiryLogic,
      hdRating: evalRes.hdRating,
      accuracyScore,
      passCount,
      totalChecks: evalRes.parameters.length,
      setupType:
        section === 'long_term'
          ? 'A+ Compounder (1Y+)'
          : `A+ High-Conviction Swing (~${risk.expiryDays}d)`,
      entryRule,
      exitRule,
      rationale,
      parameters: evalRes.parameters,
      sources: [
        {
          index: 1,
          title: `${stock.symbol} Live Exchange Chart`,
          uri: m.chartUrl,
          domain: 'finance.yahoo.com',
        },
      ],
      status: 'ACTIVE',
      isClosed: false,
      currentPrice: m.currentPrice,
      dayChangePct: m.dayChangePct,
      liveReturnPct:
        entryMid > 0 ? round2(((m.currentPrice - entryMid) / entryMid) * 100) : 0,
      highestPriceSinceCall: m.currentPrice,
      lowestPriceSinceCall: m.currentPrice,
      daysHeld: 0,
      lastCheckedAt: nowIso,
    };
  });
}

async function runLockedDeskCore(params: {
  section: LockedCallSection;
  market: SwingMarket;
  language: ResearchLanguage;
  evaluateNew: boolean;
}): Promise<LockedDeskResponse> {
  const { section, market, language, evaluateNew } = params;
  const store = readLockedStore();

  // Flexible High-Accuracy Slots: base 2 live slots, plus up to 2 A+ bonus slots (max 4)
  // ONLY when a strictly stronger A+ setup (hdRating >= 8.4 & higher than existing live calls) appears!
  const baseLiveSlots = 2;
  const maxLiveSlots = 4;
  const retentionDays = section === 'swing' ? 90 : 365;
  const cadenceDays = section === 'long_term' ? 15 : 0;

  // Unified India (NSE + BSE) partition: merge NSE & BSE calls for this section cleanly!
  const otherCalls = store.calls.filter((c) => c.section !== section);
  const rawBucketCalls = store.calls.filter((c) => c.section === section);

  // Deduplicate active calls by symbol (if both NSE & BSE existed before merge, prefer NSE) while keeping full closed history
  const activeDedupMap = new Map<string, LockedSystemCall>();
  const alreadyClosedBucket: LockedSystemCall[] = [];
  for (const c of rawBucketCalls) {
    if (c.isClosed) {
      alreadyClosedBucket.push(c);
    } else {
      const symKey = c.symbol.toUpperCase();
      const prev = activeDedupMap.get(symKey);
      if (!prev || (prev.market === 'BSE' && c.market === 'NSE')) {
        activeDedupMap.set(symKey, c);
      }
    }
  }
  const activeBucket = Array.from(activeDedupMap.values());

  const refreshedActive = await mapWithConcurrency(activeBucket, 4, (c) =>
    refreshActiveCallStatus(c)
  );

  // 2. Retain closed calls within the 3-month (90d) window for Swing or 365d for Long Term
  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const allBucketAfterRefresh = [...refreshedActive, ...alreadyClosedBucket].filter((c) => {
    if (!c.isClosed) return true;
    const closedMs = Date.parse(c.closedAt || c.calledAt);
    return Number.isNaN(closedMs) ? true : closedMs >= cutoffMs;
  });

  let liveCalls = allBucketAfterRefresh.filter((c) => !c.isClosed);
  const closedCalls = allBucketAfterRefresh.filter((c) => c.isClosed);

  // 3. Check Market Regime (NIFTY 50 unified Indian market benchmark)
  const regimeInfo = await evaluateMarketRegime('NSE');
  let newCallIssuedMessage = '';

  // 4. Deterministic New Call Issuance (Base 2 slots + Flexible A+ Bonus up to 4 if strictly stronger!)
  const shouldAttemptNew = evaluateNew || liveCalls.length === 0;
  const baseSlotsOpen = Math.max(0, baseLiveSlots - liveCalls.length);
  const bonusSlotsOpen =
    baseSlotsOpen === 0 && evaluateNew && liveCalls.length < maxLiveSlots
      ? maxLiveSlots - liveCalls.length
      : 0;
  const slotsAvailable = baseSlotsOpen > 0 ? baseSlotsOpen : bonusSlotsOpen;

  if (shouldAttemptNew && slotsAvailable > 0) {
    // Check 15-day cadence for Long Term if at least 1 call was already issued recently (bonus A+ can bypass only if >= 8.6)
    let cadenceBlocked = false;
    let nextCadenceDaysLeft = 0;
    if (cadenceDays > 0 && allBucketAfterRefresh.length > 0 && liveCalls.length > 0 && bonusSlotsOpen === 0) {
      const mostRecentCallMs = Math.max(
        ...allBucketAfterRefresh.map((c) => Date.parse(c.calledAt) || 0)
      );
      const daysSinceLast = (Date.now() - mostRecentCallMs) / (24 * 60 * 60 * 1000);
      if (daysSinceLast < cadenceDays) {
        cadenceBlocked = true;
        nextCadenceDaysLeft = Math.ceil(cadenceDays - daysSinceLast);
      }
    }

    if (regimeInfo.regime === 'WEAK') {
      newCallIssuedMessage =
        language === 'en'
          ? 'Market regime is weak — 0 new calls issued to protect capital.'
          : 'Market weak zone me hai — naya call issue nahi kiya gaya (capital protection).';
    } else if (cadenceBlocked) {
      newCallIssuedMessage =
        language === 'en'
          ? `Long Term cadence active: top compounders every 15–30 days. Next review slot in ~${nextCadenceDaysLeft}d.`
          : `Long Term rule: 15–30 din me top compounders. Agla review ~${nextCadenceDaysLeft} din me khulega.`;
    } else {
      // Exclude currently active symbols AND anything closed in the last 14 days (prevent repeat churn)
      const recentCooldownMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
      const excluded = new Set<string>();
      for (const c of liveCalls) excluded.add(c.symbol.toUpperCase());
      for (const c of closedCalls) {
        const cms = Date.parse(c.closedAt || c.calledAt) || 0;
        if (cms >= recentCooldownMs) excluded.add(c.symbol.toUpperCase());
      }

      let newlyLocked = await discoverNewHighConvictionCalls({
        section,
        market,
        language,
        slotsAvailable,
        excludedSymbols: excluded,
        benchRet1M: regimeInfo.benchRet1M,
        benchRet3M: regimeInfo.benchRet3M,
      });

      // Bonus slots (above base 2) ONLY accept ultra-high A+ calls strictly stronger than current active calls!
      if (bonusSlotsOpen > 0) {
        const maxActiveRating = liveCalls.reduce((mx, c) => Math.max(mx, c.hdRating), 0);
        newlyLocked = newlyLocked.filter(
          (c) => c.hdRating >= 8.4 && c.hdRating > maxActiveRating
        );
      }

      if (newlyLocked.length > 0) {
        liveCalls = [...newlyLocked, ...liveCalls];
        newCallIssuedMessage =
          bonusSlotsOpen > 0
            ? language === 'en'
              ? `Found stronger A+ opportunity (${newlyLocked.map((c) => `${c.symbol} ${c.hdRating}/10`).join(', ')}) — added via flexible A+ slot!`
              : `Chalu calls se bhi stronger A+ opportunity mili (${newlyLocked.map((c) => `${c.symbol} ${c.hdRating}/10`).join(', ')}) — flexible slot me add kiya gaya!`
            : language === 'en'
              ? `System locked ${newlyLocked.length} new A+ ${section === 'swing' ? 'Swing' : 'Long Term'} call${newlyLocked.length > 1 ? 's' : ''}: ${newlyLocked.map((c) => c.symbol).join(', ')}.`
              : `System ne ${newlyLocked.length} naya A+ ${section === 'swing' ? 'Swing' : 'Long Term'} call lock kiya hai: ${newlyLocked.map((c) => c.symbol).join(', ')}.`;
      } else if (evaluateNew) {
        newCallIssuedMessage =
          bonusSlotsOpen > 0
            ? language === 'en'
              ? 'Checked entire market — no stock currently beats your active A+ calls (need Rating >= 8.4 and strictly stronger).'
              : 'Poora market check kiya — abhi koi stock aapke active calls se stronger (8.4+ A+) nahi mila.'
            : language === 'en'
              ? 'No stock passed all strict A+ high-accuracy gates right now — waiting in cash is better than a weak trade.'
              : 'Abhi koi naya stock sabhi strict A+ high-accuracy rules pass nahi kar raha — galat entry se behtar wait karna hai.';
      }
    }
  } else if (evaluateNew && slotsAvailable === 0) {
    newCallIssuedMessage =
      language === 'en'
        ? `Max ${maxLiveSlots} high-conviction calls are already active. New calls open automatically once an active call closes.`
        : `Abhi max ${maxLiveSlots} A+ calls active hain — naya call tabhi aayega jab koi active call T2 ya SL par close ho.`;
  }

  // Backfill accuracyScore & rank live calls highest-accuracy-first (#1 Top Pick -> #2 -> #3...)
  const withAccuracy = (c: LockedSystemCall): LockedSystemCall => ({
    ...c,
    accuracyScore:
      typeof c.accuracyScore === 'number' && Number.isFinite(c.accuracyScore) && c.accuracyScore > 0
        ? Math.round(c.accuracyScore)
        : computeCallAccuracyScore({
            hdRating: c.hdRating,
            passCount: c.passCount,
            totalChecks: c.totalChecks,
            rrValue: parseRrRatio(c.riskReward),
          }),
  });

  liveCalls = liveCalls
    .map(withAccuracy)
    .sort((a, b) => {
      const accDiff = (b.accuracyScore ?? 0) - (a.accuracyScore ?? 0);
      if (accDiff !== 0) return accDiff;
      const ratingDiff = b.hdRating - a.hdRating;
      if (ratingDiff !== 0) return ratingDiff;
      return Date.parse(a.calledAt) - Date.parse(b.calledAt);
    })
    .map((c, idx) => ({ ...c, rank: idx + 1 }));

  const rankedClosedCalls = closedCalls
    .map((c) => ({ ...withAccuracy(c), rank: undefined }))
    .sort(
      (a, b) => Date.parse(b.closedAt || b.calledAt) - Date.parse(a.closedAt || a.calledAt)
    );

  // Persist updated store back to disk so locked calls NEVER disappear or shuffle
  writeLockedStore({
    version: 2,
    updatedAt: new Date().toISOString(),
    calls: [...otherCalls, ...liveCalls, ...rankedClosedCalls],
  });

  // Compute transparent 3-month track record summary
  const winsCount = rankedClosedCalls.filter((c) => c.outcome === 'WIN').length;
  const lossesCount = rankedClosedCalls.filter((c) => c.outcome === 'LOSS').length;
  const decidedCount = winsCount + lossesCount;
  const winRatePct =
    decidedCount > 0 ? round2((winsCount / decidedCount) * 100) : null;
  const avgClosedReturnPct =
    rankedClosedCalls.length > 0
      ? round2(
          rankedClosedCalls.reduce((sum, c) => sum + c.liveReturnPct, 0) / rankedClosedCalls.length
        )
      : null;

  const summary: LockedDeskSummary = {
    liveCount: liveCalls.length,
    closedCount: rankedClosedCalls.length,
    winsCount,
    lossesCount,
    t2HitCount: rankedClosedCalls.filter((c) => c.status === 'TARGET_2_HIT').length,
    t1BookedCount: rankedClosedCalls.filter((c) => c.status === 'T1_CLOSED_PROFIT').length,
    slHitCount: rankedClosedCalls.filter((c) => c.status === 'SL_HIT').length,
    winRatePct,
    avgClosedReturnPct,
    maxLiveSlots,
    cadenceLabel:
      section === 'swing'
        ? 'NSE + BSE · Multi-Angle Dynamic Expiry · Accuracy Ranked #1'
        : 'NSE + BSE · A+ Compounders (6M–5Y) · Accuracy Ranked #1',
    retentionDays,
  };

  return {
    section,
    market,
    language,
    syncedAt: new Date().toISOString(),
    marketRegime: regimeInfo.regime,
    marketNote: regimeInfo.note,
    newCallIssuedMessage: newCallIssuedMessage || undefined,
    summary,
    liveCalls,
    closedCalls: rankedClosedCalls,
  };
}

export async function getLockedDeskCalls(params: {
  section: LockedCallSection;
  market: SwingMarket;
  language: ResearchLanguage;
  evaluateNew?: boolean;
}): Promise<LockedDeskResponse> {
  const key = `${params.section}:INDIA`;
  const existing = activeMutex.get(key);
  if (existing) {
    return existing;
  }

  const job = runLockedDeskCore({
    section: params.section,
    market: params.market,
    language: params.language,
    evaluateNew: Boolean(params.evaluateNew),
  }).finally(() => {
    activeMutex.delete(key);
  });

  activeMutex.set(key, job);
  return job;
}

// ============================================================================
// CORPORATE ACTIONS (BONUS / SPLIT / DIVIDEND) + PRICE-MATCH BUY DATE ENGINE
// ============================================================================
interface HistoricalBar {
  dateIso: string;
  high: number;
  low: number;
  close: number;
}

interface CorporateDividendEvent {
  dateIso: string;
  amount: number;
}

interface CorporateSplitEvent {
  dateIso: string;
  numerator: number;
  denominator: number;
  ratioLabel: string;
}

interface CorporateActionsHistory {
  bars: HistoricalBar[];
  dividends: CorporateDividendEvent[];
  splits: CorporateSplitEvent[];
  fetchedAt: number;
}

const corporateActionsCache = new Map<string, CorporateActionsHistory>();
const CORP_ACTIONS_TTL_MS = 6 * 60 * 60 * 1000;

async function fetchCorporateActionsHistory(
  symbol: string,
  market: SwingMarket
): Promise<CorporateActionsHistory | null> {
  const cleanSym = symbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  const primaryYahoo = market === 'BSE' ? `${cleanSym}.BO` : `${cleanSym}.NS`;
  const altYahoo = market === 'BSE' ? `${cleanSym}.NS` : `${cleanSym}.BO`;
  const cacheKey = `${market}:${cleanSym}`;
  const cached = corporateActionsCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CORP_ACTIONS_TTL_MS) {
    return cached;
  }

  type CorpChartResult = {
    timestamp?: number[];
    indicators?: {
      quote?: Array<{
        high?: Array<number | null>;
        low?: Array<number | null>;
        close?: Array<number | null>;
      }>;
    };
    events?: {
      dividends?: Record<string, { date?: number; amount?: number }>;
      splits?: Record<
        string,
        { date?: number; numerator?: number; denominator?: number; splitRatio?: string }
      >;
    };
  };

  const loadRaw = async (sym: string): Promise<CorpChartResult | null> => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      sym
    )}?range=10y&interval=1d&events=div,split`;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { chart?: { result?: CorpChartResult[] } };
      return json.chart?.result?.[0] || null;
    } catch {
      return null;
    }
  };

  try {
    let r = await loadRaw(primaryYahoo);
    if (!r || (r.timestamp?.length || 0) < 30) {
      const altR = await loadRaw(altYahoo);
      if (altR && (altR.timestamp?.length || 0) >= 30) {
        r = altR;
      }
    }
    if (!r) return null;

    const tsList = r.timestamp || [];
    const q = r.indicators?.quote?.[0] || {};
    const highs = q.high || [];
    const lows = q.low || [];
    const closes = q.close || [];

    const bars: HistoricalBar[] = [];
    for (let i = 0; i < tsList.length; i++) {
      const ts = tsList[i];
      const close = closes[i];
      if (!ts || close === null || close === undefined || !Number.isFinite(close) || close <= 0) {
        continue;
      }
      const high = highs[i] && Number.isFinite(highs[i]) ? Number(highs[i]) : close;
      const low = lows[i] && Number.isFinite(lows[i]) ? Number(lows[i]) : close;
      bars.push({
        dateIso: new Date(ts * 1000).toISOString().slice(0, 10),
        high,
        low,
        close,
      });
    }

    const dividends: CorporateDividendEvent[] = Object.values(r.events?.dividends || {})
      .filter((d) => d && typeof d.date === 'number' && typeof d.amount === 'number' && d.amount > 0)
      .map((d) => ({
        dateIso: new Date(Number(d.date) * 1000).toISOString().slice(0, 10),
        amount: Number(d.amount),
      }))
      .sort((a, b) => a.dateIso.localeCompare(b.dateIso));

    const splits: CorporateSplitEvent[] = Object.values(r.events?.splits || {})
      .filter(
        (s) =>
          s &&
          typeof s.date === 'number' &&
          typeof s.numerator === 'number' &&
          typeof s.denominator === 'number' &&
          s.numerator > 0 &&
          s.denominator > 0
      )
      .map((s) => ({
        dateIso: new Date(Number(s.date) * 1000).toISOString().slice(0, 10),
        numerator: Number(s.numerator),
        denominator: Number(s.denominator),
        ratioLabel: s.splitRatio || `${s.numerator}:${s.denominator}`,
      }))
      .sort((a, b) => a.dateIso.localeCompare(b.dateIso));

    const result: CorporateActionsHistory = {
      bars,
      dividends,
      splits,
      fetchedAt: Date.now(),
    };
    corporateActionsCache.set(cacheKey, result);
    return result;
  } catch {
    return null;
  }
}

function sanitizeBuyDate(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return undefined;
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms) || ms > Date.now() + 24 * 60 * 60 * 1000) return undefined;
  return trimmed;
}

function findMostRecentPriceMatchDate(
  bars: HistoricalBar[],
  targetPrice: number
): string | undefined {
  if (!bars.length || targetPrice <= 0) return undefined;
  // Walk backwards from most recent trading day for exact range hit or <= 3% close match
  for (let i = bars.length - 1; i >= 0; i--) {
    const b = bars[i];
    if (b.low <= targetPrice && targetPrice <= b.high) {
      return b.dateIso;
    }
    if (b.close > 0 && Math.abs(b.close - targetPrice) / targetPrice <= 0.03) {
      return b.dateIso;
    }
  }
  // Fallback: wider 6% band if stock moved quickly past the exact print
  for (let i = bars.length - 1; i >= 0; i--) {
    const b = bars[i];
    if (b.close > 0 && Math.abs(b.close - targetPrice) / targetPrice <= 0.06) {
      return b.dateIso;
    }
  }
  return undefined;
}

// ============================================================================
// PURPOSE-AWARE PERSONAL PORTFOLIO ADVISOR (SWING VS LONG TERM)
// ============================================================================
export async function analyzePortfolioHoldings(
  holdings: PortfolioHolding[],
  language: ResearchLanguage
): Promise<PortfolioAnalyzeResponse> {
  const checkedAt = new Date().toISOString();
  const isEn = language === 'en';

  const items = await mapWithConcurrency(holdings.slice(0, 40), 5, async (h) => {
    const resolved = await resolveSymbolQuery(h.symbol, h.market);
    const symbol = resolved?.symbol || h.symbol.trim().toUpperCase();
    const market = resolved?.market || h.market;
    const cleanBuyDate = sanitizeBuyDate(h.buyDate);

    const [m, fund, corp] = await Promise.all([
      fetchChartMetrics(symbol, market, true),
      fetchLiveFundamentals(symbol, market),
      fetchCorporateActionsHistory(symbol, market),
    ]);

    const currency: '₹' | '$' = '₹';
    const entryPrice = Number(h.entryPrice) > 0 ? Number(h.entryPrice) : m?.currentPrice || 0;
    const quantity = Number(h.quantity) > 0 ? Number(h.quantity) : 1;

    if (!m || m.currentPrice <= 0) {
      const investedValue = round2(entryPrice * quantity);
      return {
        id: h.id,
        symbol,
        companyName: h.companyName || resolved?.companyName || symbol,
        exchange: market === 'BSE' ? 'BSE' : 'NSE',
        sector: resolved?.sector || 'Equities',
        market,
        currency,
        purpose: h.purpose,
        buyDate: cleanBuyDate,
        buyDateSource: cleanBuyDate ? ('user' as const) : ('none' as const),
        entryPrice,
        quantity,
        effectiveEntryPrice: entryPrice,
        effectiveQuantity: quantity,
        splitBonusMultiplier: 1,
        dividendsPerShare: 0,
        dividendsEarned: 0,
        dividendCount: 0,
        totalReturnWithDivValue: 0,
        totalReturnWithDivPct: 0,
        currentPrice: entryPrice,
        dayChangePct: 0,
        asOfDate: checkedAt.slice(0, 10),
        investedValue,
        currentValue: investedValue,
        pnlValue: 0,
        pnlPct: 0,
        action: 'HOLD' as PortfolioAction,
        actionLabel: 'Live Price Unavailable',
        shortReason: isEn
          ? 'Could not fetch live quote right now — retry in a moment.'
          : 'Live price abhi fetch nahi hua — thodi der baad refresh karein.',
        qtyAdvice: 'Verify live LTP on broker',
        supportSl: round2(entryPrice * 0.92),
        targetOrFairValue: round2(entryPrice * 1.15),
        targetLabel: h.purpose === 'long_term' ? 'Fair Value' : 'Target',
        hdRating: 5.0,
        rsi14: 50,
        ema50: entryPrice,
        ema200: entryPrice,
        roePct: null,
        peRatio: null,
        fairValue: null,
        fairValueUpsidePct: null,
        checkedAt,
      };
    }

    // ---- Corporate Actions (Bonus / Split / Dividend + Price-Match Date) ----
    let buyDateSource: 'user' | 'price_match' | 'none' = 'none';
    let matchedBuyDate: string | undefined;
    let referenceDateIso: string | undefined;
    let effectiveEntryPrice = entryPrice;
    let effectiveQuantity = quantity;
    let splitBonusMultiplier = 1;
    let splitBonusNote: string | undefined;
    let dividendsPerShare = 0;
    let dividendsEarned = 0;
    let dividendCount = 0;

    if (cleanBuyDate) {
      buyDateSource = 'user';
      referenceDateIso = cleanBuyDate;

      if (corp) {
        const splitsSince = corp.splits.filter((s) => s.dateIso > cleanBuyDate);
        if (splitsSince.length > 0) {
          const rawMult = splitsSince.reduce(
            (acc, s) => acc * (s.numerator / s.denominator),
            1
          );
          if (Number.isFinite(rawMult) && Math.abs(rawMult - 1) > 0.005) {
            splitBonusMultiplier = Math.round(rawMult * 1000) / 1000;
            const ratiosText = splitsSince.map((s) => s.ratioLabel).join(', ');

            // Find Yahoo's split-adjusted close on/near buyDate to avoid double-adjusting broker averages
            const refBar =
              corp.bars.find((b) => b.dateIso >= cleanBuyDate) ||
              corp.bars[corp.bars.length - 1];
            const histClose = refBar?.close || 0;
            const ratioVsAdjHist = histClose > 0 ? entryPrice / histClose : 1;

            if (
              splitBonusMultiplier > 1 &&
              histClose > 0 &&
              ratioVsAdjHist >= splitBonusMultiplier * 0.72
            ) {
              effectiveEntryPrice = round2(entryPrice / splitBonusMultiplier);
              effectiveQuantity = round2(quantity * splitBonusMultiplier);
              splitBonusNote = `Split/Bonus (${ratiosText}, ${round2(
                splitBonusMultiplier
              )}x): Qty ${quantity} → ${effectiveQuantity}`;
            } else {
              splitBonusNote = `Split/Bonus (${ratiosText}) since ${formatShortDate(
                cleanBuyDate
              )} · Avg already adjusted`;
            }
          }
        }
      }
    } else if (corp && corp.bars.length > 0) {
      const matched = findMostRecentPriceMatchDate(corp.bars, entryPrice);
      if (matched) {
        buyDateSource = 'price_match';
        matchedBuyDate = matched;
        referenceDateIso = matched;
      }
    }

    if (corp && referenceDateIso) {
      const divsSince = corp.dividends.filter((d) => d.dateIso > referenceDateIso);
      if (divsSince.length > 0) {
        dividendCount = divsSince.length;
        dividendsPerShare = round2(divsSince.reduce((sum, d) => sum + d.amount, 0));
        dividendsEarned = round2(dividendsPerShare * effectiveQuantity);
      }
    }

    const companyName = m.companyName || resolved?.companyName || h.companyName || symbol;
    const sector = resolved?.sector || 'Equities';
    const isFin = isFinancialSector(sector, companyName);
    const valuation = computeFundamentalFairValue(m, fund, sector, companyName);
    const risk = buildSectionRiskLevels(m, h.purpose === 'long_term' ? 'long_term' : 'swing', 'nifty500');
    const stockStub = {
      symbol,
      name: companyName,
      sector,
      mtf: false,
      roeHint: '',
      growthHint: '',
    };
    const evalRes = evaluateCandidate(
      stockStub,
      m,
      0,
      0,
      h.purpose === 'long_term' ? 'long_term' : 'swing',
      market,
      'nifty500',
      fund
    );

    const p = m.currentPrice;
    const investedValue = round2(effectiveEntryPrice * effectiveQuantity);
    const currentValue = round2(p * effectiveQuantity);
    const pnlValue = round2(currentValue - investedValue);
    const pnlPct = investedValue > 0 ? round2((pnlValue / investedValue) * 100) : 0;
    const totalReturnWithDivValue = round2(pnlValue + dividendsEarned);
    const totalReturnWithDivPct =
      investedValue > 0 ? round2((totalReturnWithDivValue / investedValue) * 100) : 0;

    const above20 = p >= m.ema20;
    const above50 = p >= m.ema50;
    const above200 = p >= m.ema200;
    const dist20Pct = m.ema20 > 0 ? ((p - m.ema20) / m.ema20) * 100 : 0;

    const roe = fund?.roePct ?? null;
    const pe = fund?.trailingPe ?? null;
    const patG = fund?.earningsGrowthPct ?? null;
    const revG = fund?.revenueGrowthPct ?? null;
    const dte = fund?.debtToEquityRatio ?? null;
    const highDebt = !isFin && dte !== null && dte > 1.5;
    const isChronicLaggard = m.isMultiYearWeak && m.ret3Y <= -10;

    const fundStrong =
      !isChronicLaggard &&
      !highDebt &&
      (roe === null ? m.ret3Y >= 15 : roe >= (isFin ? 12 : 14)) &&
      ((patG !== null && patG >= 5) || (revG !== null && revG >= 8) || (patG === null && m.ret1Y >= 5));

    let action: PortfolioAction = 'HOLD';
    let actionLabel = 'HOLD';
    let shortReason = '';
    let qtyAdvice = '';
    let supportSl = risk.stopLoss;
    let targetOrFairValue = h.purpose === 'long_term' ? valuation.fairValue : risk.target1;
    const targetLabel = h.purpose === 'long_term' ? 'Fair Value' : 'Swing Target';
    let dipBuyZone: string | undefined;

    if (h.purpose === 'swing') {
      // ============================================================
      // SWING (1W–2M) PURPOSE LOGIC — Strict Technical & Capital Protection
      // ============================================================
      const swingTrailSl = round2(
        Math.max(effectiveEntryPrice * 1.005, Math.min(m.ema20 * 0.99, p - m.atr14 * 1.4))
      );
      const hardSwingSl = round2(
        Math.min(effectiveEntryPrice * 0.94, Math.max(effectiveEntryPrice * 0.9, m.ema50 * 0.985))
      );
      supportSl = pnlPct >= 5 ? swingTrailSl : hardSwingSl;

      if (
        pnlPct <= -7.5 ||
        (!above50 && pnlPct <= -3.5) ||
        (!above20 && !above50 && m.macdHist < 0 && pnlPct <= -2) ||
        (m.isMultiYearWeak && !above50)
      ) {
        action = 'SELL_EXIT';
        actionLabel = isEn ? 'SELL / EXIT NOW' : 'SELL / EXIT KAREIN';
        shortReason = isEn
          ? `Swing structure broken (${pnlPct}%, below 50 EMA ${fmtCurrency(m.ema50, currency)}). Do NOT average a losing swing trade.`
          : `Swing trend toot chuka hai (${pnlPct}%, 50 EMA ${fmtCurrency(m.ema50, currency)} ke neeche). Swing me loss par average mat karein — exit best hai.`;
        qtyAdvice = isEn ? 'Exit 100% quantity' : '100% Qty Exit karein';
      } else if (
        pnlPct >= 20 ||
        (pnlPct >= 12 && (m.rsi14 >= 70 || dist20Pct >= 9))
      ) {
        action = 'TRIM_QTY';
        actionLabel = isEn ? 'BOOK PARTIAL / TRIM QTY' : 'QTY KAM KAREIN (PROFIT BOOK)';
        shortReason = isEn
          ? `Strong +${pnlPct}% swing gain (RSI ${m.rsi14}). Lock profit now before pullback.`
          : `Achha +${pnlPct}% swing profit aa chuka hai (RSI ${m.rsi14}). Pullback se pehle partial book karein.`;
        qtyAdvice = isEn
          ? `Sell 40–50% qty · Trail SL ${fmtCurrency(swingTrailSl, currency)}`
          : `40–50% Qty book karein · Baaki SL ${fmtCurrency(swingTrailSl, currency)}`;
      } else if (pnlPct >= 6 && above20 && above50) {
        action = 'TRAIL_SL';
        actionLabel = isEn ? 'HOLD & TRAIL SL' : 'HOLD + SL TRAIL KAREIN';
        shortReason = isEn
          ? `Up +${pnlPct}% in clean uptrend above 20 EMA (${fmtCurrency(m.ema20, currency)}). Protect profit.`
          : `+${pnlPct}% profit me hai aur 20 EMA (${fmtCurrency(m.ema20, currency)}) ke upar strong hai. Profit lock karne ko SL upar shift karein.`;
        qtyAdvice = isEn
          ? `Hold 100% · Move SL to ${fmtCurrency(swingTrailSl, currency)}`
          : `100% Hold · SL ${fmtCurrency(swingTrailSl, currency)} par rakhein`;
      } else if (
        above50 &&
        above200 &&
        !m.isMultiYearWeak &&
        m.macdHist > 0 &&
        m.rsi14 >= 46 &&
        m.rsi14 <= 60 &&
        pnlPct >= -2.5 &&
        pnlPct <= 3 &&
        Math.abs(dist20Pct) <= 3.5
      ) {
        action = 'DIP_BUY';
        actionLabel = isEn ? 'ADD ON SUPPORT DIP' : 'SUPPORT PAR ADD KAR SAKTE HAIN';
        dipBuyZone = `${fmtCurrency(round2(m.ema20 * 0.99), currency)} – ${fmtCurrency(round2(p * 1.005), currency)}`;
        shortReason = isEn
          ? `Strong uptrend resting near 20 EMA (${fmtCurrency(m.ema20, currency)}) with healthy RSI ${m.rsi14}.`
          : `Clean uptrend me 20 EMA (${fmtCurrency(m.ema20, currency)}) support ke paas hai (RSI ${m.rsi14}).`;
        qtyAdvice = isEn
          ? `Optional 20–25% add · Strict SL ${fmtCurrency(supportSl, currency)}`
          : `Chaho to 20–25% Qty add karein · SL ${fmtCurrency(supportSl, currency)}`;
      } else {
        action = 'HOLD';
        actionLabel = isEn ? 'HOLD (SWING INTACT)' : 'HOLD RAKHEIN';
        shortReason = isEn
          ? `Price holding above key support (${above50 ? `50 EMA ${fmtCurrency(m.ema50, currency)}` : 'support zone'}). Keep strict SL.`
          : `Trend abhi intact hai (RSI ${m.rsi14}, 50 EMA ${fmtCurrency(m.ema50, currency)}). Strict SL ke saath hold karein.`;
        qtyAdvice = isEn
          ? `Hold 100% · Strict SL ${fmtCurrency(supportSl, currency)}`
          : `100% Hold · Strict SL ${fmtCurrency(supportSl, currency)}`;
      }
    } else {
      // ============================================================
      // LONG TERM (1Y+) PURPOSE LOGIC — Fundamentals + Valuation + 200 DMA
      // ============================================================
      supportSl = round2(Math.min(m.ema200 * 0.96, risk.stopLoss));
      targetOrFairValue = valuation.fairValue;

      const fundamentalsBroken =
        (roe !== null && roe < 8 && (patG === null || patG < 0)) ||
        (highDebt && roe !== null && roe < 10);

      if (isChronicLaggard || (fundamentalsBroken && !above200 && m.ema200SlopePct < 0)) {
        action = 'SELL_EXIT';
        actionLabel = isEn ? 'EXIT / SWITCH (WEAK)' : 'EXIT / SWITCH KAREIN (TRAP)';
        shortReason = isChronicLaggard
          ? isEn
            ? `Multi-year wealth destroyer (${m.ret3YLabel} ${m.ret3Y}%, ${m.drawdownFromHighPct}% off peak). Do NOT average.`
            : `${m.ret3YLabel} me ${m.ret3Y}% down hai (peak se ${m.drawdownFromHighPct}%). Isme average mat karein — bounce par exit / strong stock me switch karein.`
          : isEn
            ? `Weak fundamentals (ROE ${roe?.toFixed(1) ?? 'low'}%, below falling 200 DMA). Protect long-term capital.`
            : `Fundamentals weak hain (ROE ${roe?.toFixed(1) ?? 'low'}%) aur 200 DMA ke neeche hai — average mat karein, exit plan karein.`;
        qtyAdvice = isEn ? 'Avoid averaging · Exit on bounce' : 'Average NA karein · Exit/Switch karein';
      } else if (
        pnlPct >= 35 &&
        (valuation.upsidePct <= -20 || m.rsi14 >= 76 || (pe !== null && pe > 65))
      ) {
        action = 'TRIM_QTY';
        actionLabel = isEn ? 'TRIM QTY (OVERVALUED)' : 'QTY KAM KAREIN (MEHENGA)';
        shortReason = isEn
          ? `Up +${pnlPct}% and trading well above Fair Value (${fmtCurrency(valuation.fairValue, currency)}, RSI ${m.rsi14}). Trim partial qty.`
          : `+${pnlPct}% profit me hai aur Fair Value (${fmtCurrency(valuation.fairValue, currency)}) se kaafi upar (RSI ${m.rsi14}) hai — thodi quantity kam karke profit lock karein.`;
        qtyAdvice = isEn ? 'Trim 25–30% qty · Hold core 70%' : '25–30% Qty kam karein · 70% Core Hold';
      } else if (
        fundStrong &&
        (valuation.upsidePct >= 6 ||
          (m.drawdownFromHighPct <= -8 && m.drawdownFromHighPct >= -28) ||
          m.rsi14 <= 48 ||
          (pnlPct <= -6 && pnlPct >= -25))
      ) {
        action = 'DIP_BUY';
        actionLabel =
          pnlPct < -3
            ? isEn
              ? 'AVERAGE / DIP BUY'
              : 'DIP BUY / AVERAGE KAREIN'
            : isEn
              ? 'ACCUMULATE ON DIP'
              : 'DIP BUY KAR SAKTE HAIN';
        const dipLow = round2(Math.min(p * 0.96, m.ema200 > 0 && m.ema200 < p ? m.ema200 : p * 0.94));
        dipBuyZone = `${fmtCurrency(dipLow, currency)} – ${fmtCurrency(round2(p * 1.01), currency)}`;
        shortReason = isEn
          ? `Quality compounder (${roe !== null ? `ROE ${roe.toFixed(1)}%, ` : ''}FV ${fmtCurrency(valuation.fairValue, currency)}) available on healthy pullback.`
          : `Strong fundamental company (${roe !== null ? `ROE ${roe.toFixed(1)}%, ` : ''}Fair Value ${fmtCurrency(valuation.fairValue, currency)}) achhe dip par mil rahi hai — staggered average/add kar sakte hain.`;
        qtyAdvice = isEn
          ? `Add in 2–3 tranches in ${dipBuyZone}`
          : `2–3 hisso me Dip Buy karein (${dipBuyZone})`;
      } else {
        action = 'HOLD';
        actionLabel = isEn ? 'HOLD (LONG TERM)' : 'HOLD RAKHEIN (COMPOUNDER)';
        shortReason = isEn
          ? `Business & long-term trend intact (${above200 ? 'above 200 DMA' : 'near 200 DMA'}${roe !== null ? `, ROE ${roe.toFixed(1)}%` : ''}). Stay invested.`
          : `Long-term business aur trend strong hai (${above200 ? '200 DMA ke upar' : '200 DMA zone'}${roe !== null ? `, ROE ${roe.toFixed(1)}%` : ''}) — patience se hold rakhein.`;
        qtyAdvice = isEn
          ? `Hold 100% · Review only if below ${fmtCurrency(m.ema200, currency)}`
          : `100% Hold · 200 DMA (${fmtCurrency(m.ema200, currency)}) thesis watch`;
      }
    }

    return {
      id: h.id,
      symbol,
      companyName,
      exchange: m.exchange,
      sector,
      market,
      currency,
      purpose: h.purpose,
      buyDate: cleanBuyDate,
      matchedBuyDate,
      buyDateSource,
      entryPrice,
      quantity,
      effectiveEntryPrice,
      effectiveQuantity,
      splitBonusMultiplier,
      splitBonusNote,
      dividendsPerShare,
      dividendsEarned,
      dividendCount,
      totalReturnWithDivValue,
      totalReturnWithDivPct,
      currentPrice: p,
      dayChangePct: m.dayChangePct,
      asOfDate: m.asOfDate,
      investedValue,
      currentValue,
      pnlValue,
      pnlPct,
      action,
      actionLabel,
      shortReason,
      qtyAdvice,
      supportSl,
      targetOrFairValue,
      targetLabel,
      dipBuyZone,
      hdRating: evalRes.hdRating,
      rsi14: m.rsi14,
      ema50: m.ema50,
      ema200: m.ema200,
      roePct: roe,
      peRatio: pe,
      fairValue: valuation.fairValue,
      fairValueUpsidePct: valuation.upsidePct,
      checkedAt,
    } satisfies PortfolioHoldingAdvice;
  });

  return {
    checkedAt,
    language,
    items,
  };
}
