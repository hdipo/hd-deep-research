import fs from 'fs';
import path from 'path';
import type {
  NewsCallStatus,
  NewsCallsRecordSummary,
  NewsCatalystSetup,
  NewsDeskScanResponse,
  NewsRecheckUpdate,
  ResearchLanguage,
  SwingMarket,
} from '../src/types.ts';
import {
  computeCallAccuracyScore,
  computeNewsMarketWindow,
  computeTrailingSlAfterT1,
  fetchChartMetrics,
  fmtCurrency,
  getNewsCollectionWindowState,
  isNoiseTickerHeadline,
  KAB_EXIT_RULE_EXACT,
  mapWithConcurrency,
  recheckNewsSetupsLive,
  round2,
  scanBreakingNewsLive,
} from './marketEngine.ts';

const NEWS_CALLS_FILE = path.resolve(process.cwd(), 'data', 'news-calls.json');
const RETENTION_DAYS = 90;

interface NewsCallsStore {
  version: number;
  updatedAt: string;
  calls: NewsCatalystSetup[];
}

function readNewsStore(): NewsCallsStore {
  try {
    if (fs.existsSync(NEWS_CALLS_FILE)) {
      const raw = fs.readFileSync(NEWS_CALLS_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as NewsCallsStore;
      if (parsed && Array.isArray(parsed.calls)) {
        const cleaned = parsed.calls.filter((c) => {
          if (!c || !c.symbol) return false;
          // Drop legacy filler/market-wrap active calls that slipped in before strict corporate catalyst filter
          if (!c.isClosed && isNoiseTickerHeadline(c.newsHeadline || '')) return false;
          return true;
        });
        return { ...parsed, calls: cleaned };
      }
    }
  } catch {
    // Fall back cleanly to empty store
  }
  return { version: 2, updatedAt: new Date().toISOString(), calls: [] };
}

function writeNewsStore(store: NewsCallsStore): void {
  try {
    const dir = path.dirname(NEWS_CALLS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${NEWS_CALLS_FILE}.tmp`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ ...store, updatedAt: new Date().toISOString() }, null, 2),
      'utf-8'
    );
    fs.renameSync(tmpPath, NEWS_CALLS_FILE);
  } catch (err) {
    console.error('Failed to persist news-calls.json:', err);
  }
}

function normalizeMarket(exchange?: string): SwingMarket {
  return String(exchange || '').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
}

function parseRrNum(rr?: string): number {
  const m = String(rr || '').match(/1\s*:\s*([0-9.]+)/);
  return m ? Number(m[1]) || 0 : 0;
}

function ensureNewsAccuracy(call: NewsCatalystSetup): number {
  if (typeof call.accuracyScore === 'number' && Number.isFinite(call.accuracyScore) && call.accuracyScore > 0) {
    return Math.round(call.accuracyScore);
  }
  return computeCallAccuracyScore({
    hdRating: call.hdRating,
    passCount: call.passCount,
    totalChecks: call.totalChecks,
    rrValue: parseRrNum(call.riskReward),
    catalystBoost: call.catalystType && call.catalystType !== 'Market Catalyst' ? 3 : 1,
  });
}

// Static lock key: ONE locked call per stock per trading session (NEVER swapped/duplicated by new headlines!)
function sessionLockKey(setup: Pick<NewsCatalystSetup, 'symbol' | 'tradingSessionDate' | 'newsPublishedAt'>): string {
  const sessionDate =
    setup.tradingSessionDate || computeNewsMarketWindow(setup.newsPublishedAt).tradingDateLabel;
  return `${setup.symbol.trim().toUpperCase()}:${sessionDate}`;
}

export function refreshNewsCallWithPrice(
  call: NewsCatalystSetup,
  livePrice: number | null,
  prevClose: number | null,
  dayChangePct: number | null,
  nowMs: number = Date.now()
): NewsCatalystSetup {
  const nowIso = new Date(nowMs).toISOString();
  const marketWindow = computeNewsMarketWindow(call.newsPublishedAt, nowMs);
  const pubMs = Date.parse(call.newsPublishedAt);
  const newsAgeHours = Number.isNaN(pubMs)
    ? call.newsAgeHours
    : Math.max(0, round2((nowMs - pubMs) / (60 * 60 * 1000)));

  const entryRef =
    call.entryPriceRef && call.entryPriceRef > 0
      ? call.entryPriceRef
      : round2((call.entryMin + call.entryMax) / 2);

  if (call.isClosed) {
    const refClose = call.closedPrice && call.closedPrice > 0 ? call.closedPrice : call.currentPrice;
    return {
      ...call,
      newsAgeHours,
      marketSessionStatus: marketWindow.marketSessionStatus,
      entryWindowStartAt: marketWindow.entryWindowStartAt,
      entryWindowEndAt: marketWindow.entryWindowEndAt,
      autoCloseAt: marketWindow.autoCloseAt,
      entryWindowLabel: call.entryWindowLabel || marketWindow.entryWindowLabel,
      liveReturnPct: entryRef > 0 ? round2(((refClose - entryRef) / entryRef) * 100) : call.liveReturnPct ?? 0,
      liveCheckedAt: nowIso,
    };
  }

  const p = livePrice && livePrice > 0 ? livePrice : call.currentPrice;
  const pc = prevClose && prevClose > 0 ? prevClose : call.prevClose;
  const dc = typeof dayChangePct === 'number' && Number.isFinite(dayChangePct) ? dayChangePct : call.dayChangePct;

  // STRICT PRE-OPEN GUARD: Before the session's 09:15 AM Market Open, NEVER trigger T1, T2, SL, or fake +% call profit!
  const entryStartMs = Date.parse(marketWindow.entryWindowStartAt);
  if (!Number.isNaN(entryStartMs) && nowMs < entryStartMs) {
    return {
      ...call,
      accuracyScore: ensureNewsAccuracy(call),
      tradingSessionDate: call.tradingSessionDate || marketWindow.tradingDateLabel,
      currentPrice: p,
      prevClose: pc,
      dayChangePct: dc,
      newsAgeHours,
      impactStatus: 'STRONG_BUY_ACTIVE',
      noEntryReason: '',
      impactWindowLabel: marketWindow.statusHeadline,
      marketSessionStatus: 'NEXT_MARKET_OPEN',
      entryWindowStartAt: marketWindow.entryWindowStartAt,
      entryWindowEndAt: marketWindow.entryWindowEndAt,
      autoCloseAt: marketWindow.autoCloseAt,
      entryWindowLabel: call.entryWindowLabel || marketWindow.entryWindowLabel,
      callStatus: 'UPCOMING_OPEN',
      isClosed: false,
      entryPriceRef: entryRef,
      t1HitAt: undefined,
      t1HitDateLabel: undefined,
      trailedSl: undefined,
      closedAt: undefined,
      closedPrice: undefined,
      closedReason: undefined,
      outcome: undefined,
      liveReturnPct: 0,
      liveCheckedAt: nowIso,
    };
  }

  let callStatus: NewsCallStatus = call.callStatus || 'ACTIVE';
  let isClosed = false;
  let impactStatus = call.impactStatus;
  let noEntryReason = call.noEntryReason;
  let impactWindowLabel = marketWindow.statusHeadline;
  let t1HitAt = call.t1HitAt;
  let trailedSl = call.trailedSl;
  let closedAt = call.closedAt;
  let closedPrice = call.closedPrice;
  let closedReason = call.closedReason;
  let outcome = call.outcome;

  const alreadyHitT1 = Boolean(t1HitAt) || callStatus === 'TARGET_1_HIT';

  if (!alreadyHitT1) {
    if (call.stopLoss > 0 && p <= call.stopLoss) {
      callStatus = 'SL_HIT';
      isClosed = true;
      impactStatus = 'NO_ENTRY_EFFECT_OVER';
      outcome = 'LOSS';
      closedAt = nowIso;
      closedPrice = call.stopLoss;
      closedReason = `Closed (SL Hit) — Stoploss ${fmtCurrency(call.stopLoss, call.currency)} hit hua.`;
      noEntryReason = closedReason;
      impactWindowLabel = 'Closed · SL Hit';
    } else if (call.target2 > 0 && p >= call.target2) {
      callStatus = 'TARGET_2_HIT';
      isClosed = true;
      impactStatus = 'NO_ENTRY_EFFECT_OVER';
      outcome = 'WIN';
      t1HitAt = t1HitAt || nowIso;
      trailedSl = computeTrailingSlAfterT1(entryRef, call.stopLoss, call.trailedSl);
      closedAt = nowIso;
      closedPrice = call.target2;
      closedReason = `Closed (T2 Hit) — Target 2 (${fmtCurrency(call.target2, call.currency)}) achieve hua!`;
      noEntryReason = closedReason;
      impactWindowLabel = 'Closed · Target 2 Hit';
    } else if (call.target1 > 0 && p >= call.target1) {
      // Apply T1 rule ONCE: book 30%, trail SL up by 50% towards Entry for remaining 70%
      callStatus = 'TARGET_1_HIT';
      isClosed = false;
      t1HitAt = nowIso;
      trailedSl = computeTrailingSlAfterT1(entryRef, call.stopLoss, call.trailedSl);
      impactWindowLabel = `T1 Hit · 30% Booked · Trail SL ${fmtCurrency(trailedSl, call.currency)}`;
      noEntryReason = `${KAB_EXIT_RULE_EXACT} Trailed SL: ${fmtCurrency(trailedSl, call.currency)}.`;
    } else if (marketWindow.isExpiredClosed) {
      // Next trading morning (09:15 AM) auto-closes the news session cleanly as CLOSED (not "NO ENTRY")
      callStatus = 'CLOSED';
      isClosed = true;
      impactStatus = 'NO_ENTRY_EFFECT_OVER';
      closedAt = nowIso;
      closedPrice = p;
      const retPct = entryRef > 0 ? round2(((p - entryRef) / entryRef) * 100) : 0;
      outcome = retPct >= 1.5 ? 'WIN' : retPct <= -1.0 ? 'LOSS' : 'NEUTRAL';
      closedReason = `Closed — ${marketWindow.tradingDateLabel} trading session complete (${fmtCurrency(p, call.currency)}).`;
      noEntryReason = closedReason;
      impactWindowLabel = `Closed · ${marketWindow.tradingDateLabel} session ended`;
    } else {
      callStatus = marketWindow.marketSessionStatus === 'NEXT_MARKET_OPEN' ? 'UPCOMING_OPEN' : 'ACTIVE';
      impactStatus = 'STRONG_BUY_ACTIVE';
      impactWindowLabel = marketWindow.statusHeadline;
    }
  } else {
    // T1 already achieved -> SL trailed up by 50% towards Entry (never moved down)
    const activeTrailedSl = computeTrailingSlAfterT1(entryRef, call.stopLoss, call.trailedSl);
    trailedSl = activeTrailedSl;

    if (call.target2 > 0 && p >= call.target2) {
      callStatus = 'TARGET_2_HIT';
      isClosed = true;
      impactStatus = 'NO_ENTRY_EFFECT_OVER';
      outcome = 'WIN';
      closedAt = nowIso;
      closedPrice = round2(0.3 * call.target1 + 0.7 * call.target2);
      closedReason = `Closed (T2 Hit) — 30% T1 (${fmtCurrency(call.target1, call.currency)}) + 70% T2 (${fmtCurrency(call.target2, call.currency)}) achieved!`;
      noEntryReason = closedReason;
      impactWindowLabel = 'Closed · Target 2 Hit';
    } else if (p <= activeTrailedSl) {
      callStatus = 'T1_CLOSED_PROFIT';
      isClosed = true;
      impactStatus = 'NO_ENTRY_EFFECT_OVER';
      const blended = round2(0.3 * call.target1 + 0.7 * activeTrailedSl);
      closedAt = nowIso;
      closedPrice = blended;
      const retPct = entryRef > 0 ? round2(((blended - entryRef) / entryRef) * 100) : 0;
      outcome = retPct >= 0 ? 'WIN' : 'NEUTRAL';
      closedReason = `Closed (T1 Profit Locked) — 30% T1 par book + 70% trailed SL (${fmtCurrency(activeTrailedSl, call.currency)}) par closed.`;
      noEntryReason = closedReason;
      impactWindowLabel = 'Closed · T1 Profit Locked';
    } else if (marketWindow.isExpiredClosed) {
      callStatus = 'T1_CLOSED_PROFIT';
      isClosed = true;
      impactStatus = 'NO_ENTRY_EFFECT_OVER';
      const blended = round2(0.3 * call.target1 + 0.7 * p);
      closedAt = nowIso;
      closedPrice = blended;
      const retPct = entryRef > 0 ? round2(((blended - entryRef) / entryRef) * 100) : 0;
      outcome = retPct >= 0 ? 'WIN' : 'NEUTRAL';
      closedReason = `Closed — T1 30% book ke baad session complete (${fmtCurrency(blended, call.currency)} blended).`;
      noEntryReason = closedReason;
      impactWindowLabel = 'Closed · T1 Booked';
    } else {
      callStatus = 'TARGET_1_HIT';
      impactWindowLabel = `T1 Hit · 30% Booked · Trail SL ${fmtCurrency(activeTrailedSl, call.currency)}`;
    }
  }

  const refPrice = isClosed && closedPrice && closedPrice > 0 ? closedPrice : p;
  const liveReturnPct = entryRef > 0 ? round2(((refPrice - entryRef) / entryRef) * 100) : 0;

  return {
    ...call,
    accuracyScore: ensureNewsAccuracy(call),
    tradingSessionDate: call.tradingSessionDate || marketWindow.tradingDateLabel,
    currentPrice: p,
    prevClose: pc,
    dayChangePct: dc,
    newsAgeHours,
    impactStatus,
    noEntryReason,
    impactWindowLabel,
    marketSessionStatus: marketWindow.marketSessionStatus,
    entryWindowStartAt: marketWindow.entryWindowStartAt,
    entryWindowEndAt: marketWindow.entryWindowEndAt,
    autoCloseAt: marketWindow.autoCloseAt,
    entryWindowLabel: call.entryWindowLabel || marketWindow.entryWindowLabel,
    callStatus,
    isClosed,
    entryPriceRef: entryRef,
    t1HitAt,
    trailedSl,
    closedAt,
    closedPrice,
    closedReason,
    liveReturnPct,
    outcome,
    liveCheckedAt: nowIso,
  };
}

function buildRecordSummary(
  liveCalls: NewsCatalystSetup[],
  closedCalls: NewsCatalystSetup[]
): NewsCallsRecordSummary {
  const winsCount = closedCalls.filter((c) => c.outcome === 'WIN').length;
  const lossesCount = closedCalls.filter((c) => c.outcome === 'LOSS').length;
  const decided = winsCount + lossesCount;
  const winRatePct = decided > 0 ? round2((winsCount / decided) * 100) : null;
  const returns = closedCalls
    .map((c) => c.liveReturnPct)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const avgClosedReturnPct =
    returns.length > 0 ? round2(returns.reduce((a, b) => a + b, 0) / returns.length) : null;

  return {
    liveCount: liveCalls.length,
    closedCount: closedCalls.length,
    winsCount,
    lossesCount,
    t2HitCount: closedCalls.filter((c) => c.callStatus === 'TARGET_2_HIT').length,
    t1BookedCount: closedCalls.filter((c) => c.callStatus === 'T1_CLOSED_PROFIT').length,
    slHitCount: closedCalls.filter((c) => c.callStatus === 'SL_HIT').length,
    winRatePct,
    avgClosedReturnPct,
    retentionDays: RETENTION_DAYS,
  };
}

async function refreshMarketCalls(
  _market: SwingMarket,
  incomingSetups: NewsCatalystSetup[] = []
): Promise<{
  liveCalls: NewsCatalystSetup[];
  closedCalls: NewsCatalystSetup[];
  recordSummary: NewsCallsRecordSummary;
}> {
  const store = readNewsStore();
  // Unified India (NSE + BSE) News ledger — all calls merged cleanly without splitting NSE & BSE!
  const mergedMap = new Map<string, NewsCatalystSetup>();
  const activeSymbolsLocked = new Set<string>();

  for (const existing of store.calls) {
    const key = sessionLockKey(existing);
    const prev = mergedMap.get(key);
    // If both NSE & BSE existed for the same symbol+session from before merge, prefer NSE
    if (!prev || (normalizeMarket(prev.exchange) === 'BSE' && normalizeMarket(existing.exchange) === 'NSE')) {
      mergedMap.set(key, existing);
    }
    if (!existing.isClosed) {
      activeSymbolsLocked.add(existing.symbol.trim().toUpperCase());
    }
  }

  for (const fresh of incomingSetups) {
    const symUpper = fresh.symbol.trim().toUpperCase();
    const key = sessionLockKey(fresh);
    const prev = mergedMap.get(key);
    if (!prev) {
      // Strictly Static Rule: if this stock ALREADY has a live locked call active, NEVER add a duplicate or swap it!
      if (!fresh.isClosed && activeSymbolsLocked.has(symUpper)) {
        continue;
      }
      mergedMap.set(key, {
        ...fresh,
        accuracyScore: ensureNewsAccuracy(fresh),
        tradingSessionDate:
          fresh.tradingSessionDate || computeNewsMarketWindow(fresh.newsPublishedAt).tradingDateLabel,
      });
      if (!fresh.isClosed) {
        activeSymbolsLocked.add(symUpper);
      }
    } else if (!prev.isClosed) {
      // Strictly Static Rule: keep original locked Entry/SL/T1/T2, Headline, Session, Accuracy & calledAt UNCHANGED!
      // Only refresh live quote prices.
      mergedMap.set(key, {
        ...prev,
        currentPrice: fresh.currentPrice,
        prevClose: fresh.prevClose,
        dayChangePct: fresh.dayChangePct,
        newsAgeHours: fresh.newsAgeHours,
        liveCheckedAt: fresh.liveCheckedAt,
      });
    }
  }

  const allUnifiedCalls = Array.from(mergedMap.values());
  const activeCalls = allUnifiedCalls.filter((c) => !c.isClosed);
  const closedExisting = allUnifiedCalls.filter((c) => c.isClosed);

  const refreshedActive = await mapWithConcurrency(activeCalls, 5, async (call) => {
    // Preserve strict exchange data integrity: fetch each stock on its OWN exchange (.NS or .BO)
    const callMarket = normalizeMarket(call.exchange);
    const m = await fetchChartMetrics(call.symbol, callMarket, true);
    return refreshNewsCallWithPrice(
      call,
      m?.currentPrice ?? null,
      m?.prevClose ?? null,
      m?.dayChangePct ?? null
    );
  });

  const cutoffMs = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const retained = [...refreshedActive, ...closedExisting].filter((c) => {
    if (!c.isClosed) return true;
    const ms = Date.parse(c.closedAt || c.calledAt || c.newsPublishedAt);
    return Number.isNaN(ms) ? true : ms >= cutoffMs;
  });

  // Rank live calls highest-accuracy-first (#1 Top Pick -> #2 -> #3...) with stable tie-breaking!
  const liveCalls = retained
    .filter((c) => !c.isClosed)
    .map((c) => ({ ...c, accuracyScore: ensureNewsAccuracy(c) }))
    .sort((a, b) => {
      const accDiff = (b.accuracyScore ?? 0) - (a.accuracyScore ?? 0);
      if (accDiff !== 0) return accDiff;
      const ratingDiff = b.hdRating - a.hdRating;
      if (ratingDiff !== 0) return ratingDiff;
      return Date.parse(a.calledAt || a.newsPublishedAt) - Date.parse(b.calledAt || b.newsPublishedAt);
    })
    .map((c, idx) => ({ ...c, rank: idx + 1 }));

  const closedCalls = retained
    .filter((c) => c.isClosed)
    .map((c) => ({ ...c, accuracyScore: ensureNewsAccuracy(c), rank: undefined }))
    .sort(
      (a, b) =>
        Date.parse(b.closedAt || b.calledAt || b.newsPublishedAt) -
        Date.parse(a.closedAt || a.calledAt || a.newsPublishedAt)
    );

  writeNewsStore({
    version: 2,
    updatedAt: new Date().toISOString(),
    calls: [...liveCalls, ...closedCalls],
  });

  return {
    liveCalls,
    closedCalls,
    recordSummary: buildRecordSummary(liveCalls, closedCalls),
  };
}

export async function getNewsCallsLedger(params: {
  market: SwingMarket;
  language: ResearchLanguage;
}): Promise<NewsDeskScanResponse> {
  const { market, language } = params;
  const { liveCalls, closedCalls, recordSummary } = await refreshMarketCalls(market, []);
  const setups = [...liveCalls, ...closedCalls];
  const isEn = language === 'en';
  const windowState = getNewsCollectionWindowState();

  const marketNote =
    !windowState.isCollectionOpen
      ? isEn
        ? `09:00 AM Freeze Active (NSE + BSE) · ${liveCalls.length} locked Intraday call${liveCalls.length === 1 ? '' : 's'} tracking live (Entry 09:15 AM → Exit 03:30 PM). Next after-close news batch opens at ${windowState.nextCollectionLabel}.`
        : `09:00 AM Freeze Active (NSE + BSE) · Market open me naye News calls band hain. ${liveCalls.length} subah ke static Intraday call${liveCalls.length === 1 ? '' : 's'} live track ho rahe hain (agla batch ${windowState.nextCollectionLabel} close ke baad).`
      : liveCalls.length > 0
        ? isEn
          ? `After-Close Batch Open (03:30 PM → 09:00 AM) · ${liveCalls.length} ranked Intraday call${liveCalls.length === 1 ? '' : 's'} locked for ${windowState.targetSessionDateLabel} (#1 Top Pick first) · ${closedCalls.length} in Closed Record.`
          : `After-Close Batch Open (03:30 PM → 09:00 AM) · ${windowState.targetSessionDateLabel} ke liye ${liveCalls.length} ranked Intraday call${liveCalls.length === 1 ? '' : 's'} lock hain (#1 Top Pick sabse upar) · ${closedCalls.length} Closed Record me.`
        : isEn
          ? `After-Close Batch Open (NSE + BSE · 03:30 PM → 09:00 AM) · 0 locked calls for ${windowState.targetSessionDateLabel} (${closedCalls.length} in Closed Record). Tap Scan to lock verified corporate news.`
          : `After-Close Batch Open (NSE + BSE · 03:30 PM → 09:00 AM) · ${windowState.targetSessionDateLabel} ke liye abhi 0 calls lock hain (${closedCalls.length} Closed Record me). Verified news lock karne ke liye Scan dabaiye.`;

  return {
    scannedAt: new Date().toISOString(),
    market,
    language,
    totalHeadlinesScanned: 0,
    matchedStocksEvaluated: setups.length,
    activeStrongBuyCount: liveCalls.length,
    expiredNoEntryCount: closedCalls.length,
    marketNote,
    setups,
    liveCalls,
    closedCalls,
    recordSummary,
  };
}

export async function scanAndPersistNewsCalls(params: {
  market: SwingMarket;
  language: ResearchLanguage;
  symbolQuery?: string;
}): Promise<NewsDeskScanResponse> {
  const windowState = getNewsCollectionWindowState();
  const isEn = params.language === 'en';
  const hasTargetedSymbol = Boolean((params.symbolQuery || '').trim());

  // STRICT 09:00 AM FREEZE: Between 09:00 AM and 03:30 PM on trading days, DO NOT add new broad News calls!
  // Only track the morning's already-locked static Intraday calls live until 03:30 PM close.
  if (!hasTargetedSymbol && !windowState.isCollectionOpen) {
    const { liveCalls, closedCalls, recordSummary } = await refreshMarketCalls(params.market, []);
    const freezeNote = isEn
      ? `09:00 AM Freeze Active — No new News calls are added during live market (09:00 AM – 03:30 PM). ${liveCalls.length} morning locked Intraday call${liveCalls.length === 1 ? '' : 's'} tracking live; next after-close batch starts after 03:30 PM.`
      : `09:00 AM Freeze Active — Market open hone ke baad (09:00 AM – 03:30 PM) koi naya News call nahi liya jata. Subah ke ${liveCalls.length} static Intraday call${liveCalls.length === 1 ? '' : 's'} live track ho rahe hain; agla batch 03:30 PM market close ke baad shuru hoga.`;

    return {
      scannedAt: new Date().toISOString(),
      market: params.market,
      language: params.language,
      totalHeadlinesScanned: 0,
      matchedStocksEvaluated: liveCalls.length + closedCalls.length,
      activeStrongBuyCount: liveCalls.length,
      expiredNoEntryCount: closedCalls.length,
      marketNote: freezeNote,
      setups: [...liveCalls, ...closedCalls],
      liveCalls,
      closedCalls,
      recordSummary,
    };
  }

  const scanRes = await scanBreakingNewsLive(params);

  // Persist only genuine fresh Strong Buy calls where Target 1 is strictly ABOVE currentPrice and levels are valid!
  // Never persist pre-hit T1 or already-closed noise into the active morning batch.
  const recordable = scanRes.setups.filter(
    (s) =>
      !s.isClosed &&
      !isNoiseTickerHeadline(s.newsHeadline || '') &&
      s.catalystType !== 'Market Catalyst' &&
      s.impactStatus === 'STRONG_BUY_ACTIVE' &&
      s.hdRating >= 7.0 &&
      s.passCount >= 5 &&
      s.levelsValid !== false &&
      s.target1 > s.currentPrice &&
      s.stopLoss < s.entryMin &&
      s.entryMin <= s.entryMax &&
      s.entryMax < s.target1 &&
      s.target1 < s.target2
  );

  // During 09:00 AM–03:30 PM freeze, even a targeted manual symbol check only shows preview without mutating locked ledger
  const toPersist = windowState.isCollectionOpen ? recordable : [];
  const { liveCalls, closedCalls, recordSummary } = await refreshMarketCalls(params.market, toPersist);

  const combinedSetups = hasTargetedSymbol
    ? [
        ...scanRes.setups,
        ...liveCalls.filter((c) => !scanRes.setups.some((s) => s.symbol === c.symbol)),
      ]
    : [...liveCalls, ...closedCalls];

  return {
    ...scanRes,
    activeStrongBuyCount: liveCalls.length,
    expiredNoEntryCount: closedCalls.length,
    setups: combinedSetups,
    liveCalls,
    closedCalls,
    recordSummary,
  };
}

export async function recheckAndPersistNewsCalls(params: {
  setups: Array<{
    id: string;
    symbol: string;
    exchange?: string;
    currency?: '₹' | '$';
    entryMax: number;
    stopLoss: number;
    target1: number;
    newsPublishedAt: string;
    hdRating?: number;
    passCount?: number;
  }>;
  market?: SwingMarket;
  language: ResearchLanguage;
}): Promise<{
  updates: NewsRecheckUpdate[];
  liveCalls: NewsCatalystSetup[];
  closedCalls: NewsCatalystSetup[];
  recordSummary: NewsCallsRecordSummary;
  checkedAt: string;
}> {
  const market: SwingMarket =
    params.market || normalizeMarket(params.setups[0]?.exchange);

  const [updates, ledger] = await Promise.all([
    params.setups.length > 0 ? recheckNewsSetupsLive(params.setups, params.language) : Promise.resolve([]),
    refreshMarketCalls(market, []),
  ]);

  return {
    updates,
    liveCalls: ledger.liveCalls,
    closedCalls: ledger.closedCalls,
    recordSummary: ledger.recordSummary,
    checkedAt: new Date().toISOString(),
  };
}
