import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import express from 'express';

import { mountAuthGate } from '../server/authGate.ts';
import { isNoiseTickerHeadline } from '../server/marketEngine.ts';
import { NEWS_DESK_CONFIG } from '../server/newsDeskConfig.ts';
import {
  classifyNewsEventV2,
  classifyNewsTradeHorizon,
  computeBtstWindowDates,
  computeSampleAdjustedWinRateScore,
  computeShortTerm2to5dWindowDates,
  type DeduplicatableNewsItem,
  deduplicateNewsStories,
  evaluateCallParameterHealth,
  evaluateConfirmEntry15Min,
  evaluateIntradayFeasibilityGate,
  evaluateLiveEntryAvailability,
  evaluateMarketFilterSnapshot,
  evaluatePricedInGuardV2,
  evaluateStockSafetyFilter,
  formatChecksLabel,
  formatHonestWinRateLabel,
  getNewsSourceTier,
  resolveCallOutcomeFromOhlcBars,
} from '../server/newsQuantEngine.ts';
import {
  buildSectorFundamentals,
  computeNewsMarketWindow,
  computeProRiskLevels,
  convertMarketCapToCrores,
  DATA_NOT_AVAILABLE,
  getNewsCollectionWindowState,
  isIndianTradingDay,
} from '../server/proAnalysisRules.ts';
import type { SectionRiskSnapshot } from '../src/types.ts';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function istUtcMs(year: number, month: number, day: number, hour: number, minute: number): number {
  return Date.UTC(year, month - 1, day, hour, minute, 0, 0) - IST_OFFSET_MS;
}

describe('HD Deep Research — News Desk Quant & Accuracy Suite (Tests 1–9)', () => {
  // ==========================================================================
  // TEST 1: ULTRACEMCO "Board Meeting Date" => BLOCKED, no call
  // ==========================================================================
  it('Test 1: blocks ULTRACEMCO Board Meeting Date, schedules, filler, and numberless/negative results', () => {
    const ultra = classifyNewsEventV2(
      'UltraTech Cement Q3 FY27 Board Meeting Date announced to consider financial results'
    );
    assert.equal(ultra.eventType, 'BOARD_MEETING_INTIMATION');
    assert.equal(ultra.blocked, true);
    assert.equal(
      isNoiseTickerHeadline('UltraTech Cement Q3 FY27 Board Meeting Date'),
      true
    );

    const tradingWindow = classifyNewsEventV2(
      'Company announces trading window closure ahead of Q4 FY27 results schedule'
    );
    assert.equal(tradingWindow.eventType, 'BOARD_MEETING_INTIMATION');
    assert.equal(tradingWindow.blocked, true);

    const noNumbersResults = classifyNewsEventV2(
      'UltraTech Cement announces Q3 FY27 quarterly results'
    );
    assert.equal(noNumbersResults.eventType, 'RESULTS');
    assert.equal(noNumbersResults.blocked, true);
    assert.equal(noNumbersResults.hasConcreteNumbers, false);

    const negResults = classifyNewsEventV2(
      'ABC Corp Q3 results: Net profit falls 18% YoY on weak margin'
    );
    assert.equal(negResults.blocked, true);
    assert.equal(negResults.sentiment, 'NEGATIVE');

    // Source tiers & deduplication keep earliest publish timestamp and highest tier
    assert.equal(getNewsSourceTier('NSE India', 'https://www.nseindia.com/filing').tier, 'EXCHANGE_FILING');
    assert.equal(getNewsSourceTier('Economic Times', 'https://economictimes.indiatimes.com/a').tier, 'TIER1_MEDIA');
    assert.equal(getNewsSourceTier('Unknown Blog', 'https://example.com/a').tier, 'AGGREGATOR');

    const tEarly = Date.parse('2026-04-14T11:00:00.000Z');
    const tLate = Date.parse('2026-04-14T13:30:00.000Z');
    const dedupInput: DeduplicatableNewsItem[] = [
      {
        title: 'Larsen & Toubro wins Rs 4500 crore EPC infrastructure order',
        sourceName: 'Random Aggregator',
        link: 'https://news.google.com/rss/articles/abc',
        publishedAt: new Date(tLate).toISOString(),
        publishedMs: tLate,
        ageHours: 1,
      },
      {
        title: 'Larsen & Toubro wins Rs 4500 crore EPC infrastructure order',
        sourceName: 'NSE India Corporate Announcement',
        link: 'https://www.nseindia.com/corporates/order',
        publishedAt: new Date(tEarly).toISOString(),
        publishedMs: tEarly,
        ageHours: 3.5,
      },
    ];
    const deduped = deduplicateNewsStories(dedupInput);
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0].publishedMs, tEarly);
    assert.equal(deduped[0].sourceTier, 'EXCHANGE_FILING');
  });

  // ==========================================================================
  // TEST 2: Results with real PAT growth, stock flat at pre-open => FRESH
  // ==========================================================================
  it('Test 2: allows RESULTS with real YoY PAT growth when stock is flat at pre-open (FRESH)', () => {
    const cls = classifyNewsEventV2(
      'HDFC Bank Q3 FY27 results: Net profit jumps 24% YoY, revenue rises 16% YoY'
    );
    assert.equal(cls.eventType, 'RESULTS');
    assert.equal(cls.blocked, false);
    assert.equal(cls.sentiment, 'POSITIVE');
    assert.equal(cls.yoyPatGrowthPct, 24);
    assert.equal(cls.yoyRevenueGrowthPct, 16);

    const pricedIn = evaluatePricedInGuardV2({
      priceAtNewsP0: 1000,
      latestOrPreOpenP1: 1002, // +0.2% < 0.3 * 2% (0.6%)
      prevClose: 1000,
      dayMovePct: 0.2,
      atr14: 20, // ATR% = 2.0%
      publishedAtIso: new Date(istUtcMs(2026, 4, 14, 18, 0)).toISOString(), // after close
    });
    assert.equal(pricedIn.verdict, 'FRESH');
    assert.equal(pricedIn.allowed, true);
    assert.equal(pricedIn.pullbackOnly, false);
  });

  // ==========================================================================
  // TEST 3: Same news but stock already +2% (ATR% 2) => PRICED_IN, rejected
  // ==========================================================================
  it('Test 3: rejects PRICED_IN when stock already moved +2% with ATR% 2 (and marks PARTIAL cleanly)', () => {
    const pricedIn = evaluatePricedInGuardV2({
      priceAtNewsP0: 1000,
      latestOrPreOpenP1: 1020, // +2.0% >= 0.6 * 2% (1.2%)
      prevClose: 1000,
      dayMovePct: 2.0,
      atr14: 20, // ATR% = 2.0%
      publishedAtIso: new Date(istUtcMs(2026, 4, 14, 11, 0)).toISOString(),
    });
    assert.equal(pricedIn.verdict, 'PRICED_IN');
    assert.equal(pricedIn.allowed, false);

    // PARTIAL band: between 0.3 * 2% (0.6%) and 0.6 * 2% (1.2%) => pullback entry only
    const partial = evaluatePricedInGuardV2({
      priceAtNewsP0: 1000,
      latestOrPreOpenP1: 1009, // +0.9%
      prevClose: 1000,
      dayMovePct: 0.9,
      atr14: 20,
      publishedAtIso: new Date(istUtcMs(2026, 4, 14, 18, 0)).toISOString(),
    });
    assert.equal(partial.verdict, 'PARTIAL');
    assert.equal(partial.allowed, true);
    assert.equal(partial.pullbackOnly, true);

    // Gap >= 1.2 * ATR% (+2.6% on 2% ATR) => PRICED_IN
    const bigGap = evaluatePricedInGuardV2({
      priceAtNewsP0: null,
      latestOrPreOpenP1: 1026,
      prevClose: 1000,
      dayMovePct: 2.6,
      atr14: 20,
      publishedAtIso: new Date(istUtcMs(2026, 4, 14, 18, 0)).toISOString(),
    });
    assert.equal(bigGap.verdict, 'PRICED_IN');
    assert.equal(bigGap.allowed, false);
  });

  // ==========================================================================
  // TEST 4: Positive news but stock -1.5% => NEWS_IGNORED, rejected
  // ==========================================================================
  it('Test 4: rejects NEWS_IGNORED when stock drops -1.5% or -1.65% against positive news', () => {
    const ignored = evaluatePricedInGuardV2({
      priceAtNewsP0: 1000,
      latestOrPreOpenP1: 985,
      prevClose: 1000,
      dayMovePct: -1.5,
      atr14: 20,
      publishedAtIso: new Date(istUtcMs(2026, 4, 14, 18, 0)).toISOString(),
    });
    assert.equal(ignored.verdict, 'NEWS_IGNORED');
    assert.equal(ignored.allowed, false);

    const ultraDrop = evaluatePricedInGuardV2({
      priceAtNewsP0: 11200,
      latestOrPreOpenP1: 11015.2,
      prevClose: 11200,
      dayMovePct: -1.65,
      atr14: 224,
      publishedAtIso: new Date(istUtcMs(2026, 4, 14, 18, 0)).toISOString(),
    });
    assert.equal(ultraDrop.verdict, 'NEWS_IGNORED');
    assert.equal(ultraDrop.allowed, false);
  });

  // ==========================================================================
  // TEST 5: Intraday T1 at +6.8% with ATR% 2 => fails gate, not INTRADAY
  // ==========================================================================
  it('Test 5: blocks swing-sized T1 (+6.8% on 2% ATR) from INTRADAY, re-tags SWING only if valid, preserves Swing formulas', () => {
    const swingSizedRisk: SectionRiskSnapshot = {
      entryMin: 995,
      entryMax: 1005,
      entryMid: 1000,
      stopLoss: 954, // -4.6% (ULTRACEMCO case)
      target1: 1068, // +6.8% (> 1.0 * ATR14 = 20)
      target2: 1137, // +13.7%
      riskReward: '1 : 2.5',
      holdingWindow: '~24 Days (~3.5W)',
      expiryDays: 24,
      slLogic: '10D Swing Low × 0.985',
      targetLogic: 'T1: Entry_Mid + 1.5×Risk · T2: Entry_Mid + 3×Risk',
      expiryLogic: 'Balanced Swing → 24d',
      actionLabel: 'CMP Entry Allowed',
      rsiEntryStatus: 'CMP_ENTRY_ALLOWED',
      buySignalAllowed: true,
      levelsValid: true,
      atrRs: 20,
      trailedSlAfterT1: 977,
    };

    // Case A: passes swing rules => re-tagged SWING (NOT INTRADAY), swing formulas unchanged
    const retagged = evaluateIntradayFeasibilityGate({
      swingRisk: swingSizedRisk,
      atr14: 20, // ATR% = 2.0%
      passesSwingRules: true,
    });
    assert.notEqual(retagged.callHorizonType, 'INTRADAY');
    assert.equal(retagged.callHorizonType, 'SWING');
    assert.equal(retagged.accepted, true);
    assert.equal(retagged.retaggedFromIntraday, true);
    assert.equal(retagged.stopLoss, 954);
    assert.equal(retagged.target1, 1068);
    assert.equal(retagged.target2, 1137);
    assert.ok(retagged.expiryDays >= 10 && retagged.expiryDays <= 48);

    // Case B: fails swing rules => REJECTED cleanly (not silently kept as INTRADAY)
    const rejected = evaluateIntradayFeasibilityGate({
      swingRisk: swingSizedRisk,
      atr14: 20,
      passesSwingRules: false,
    });
    assert.equal(rejected.accepted, false);
    assert.equal(rejected.callHorizonType, 'REJECTED');

    // Case C: ATR-feasible setup passes as INTRADAY with tight caps and R:R >= 1.5
    const tightRisk: SectionRiskSnapshot = {
      ...swingSizedRisk,
      entryMin: 998,
      entryMax: 1002,
      entryMid: 1000,
      stopLoss: 990, // dist 10 <= 1.2*20 (24), tighter than 1000-20=980
      target1: 1015, // dist 15 <= 1.0*20 (20)
      target2: 1040, // capped to Entry + 1.5*20 = 1030
      expiryDays: 14,
    };
    const intradayOk = evaluateIntradayFeasibilityGate({
      swingRisk: tightRisk,
      atr14: 20,
      passesSwingRules: true,
    });
    assert.equal(intradayOk.accepted, true);
    assert.equal(intradayOk.callHorizonType, 'INTRADAY');
    assert.equal(intradayOk.stopLoss, 990);
    assert.equal(intradayOk.target2, 1030);
    assert.ok(intradayOk.rrValue >= NEWS_DESK_CONFIG.INTRADAY_MIN_RR_AFTER_CAPS);

    // Regression check: Pro Analysis Swing formulas remain untouched
    const proSwing = computeProRiskLevels(
      {
        currency: '₹',
        currentPrice: 1000,
        ema20: 990,
        ema50: 960,
        ema200: 900,
        rsi14: 58,
        macdHist: 2.5,
        atr14: 20,
        atrPct: 2.0,
        avgWeeklyMovePct: 3.5,
        volumeRatio: 1.4,
        low10: 965,
        pivotLows: [975],
        fiftyTwoWeekHigh: 1050,
        ret1Y: 25,
        ema200SlopePct: 1.8,
      },
      'swing'
    );
    assert.equal(proSwing.levelsValid, true);
    assert.equal(proSwing.buySignalAllowed, true);
    assert.ok(proSwing.stopLoss < proSwing.entryMin);
    assert.ok(proSwing.entryMin <= proSwing.entryMax);
    assert.ok(proSwing.entryMax < proSwing.target1);
    assert.ok(proSwing.target1 < proSwing.target2);
    assert.ok(proSwing.expiryDays >= 10 && proSwing.expiryDays <= 48);
  });

  // ==========================================================================
  // TEST 6: Time boundaries with fake clock (15:30, 09:00, 09:15, holiday/weekend)
  // ==========================================================================
  it('Test 6: enforces IST fake-clock boundaries (09:00 freeze, 09:15 open, 15:30 batch, weekend/holiday, 15m VWAP)', () => {
    // Tuesday, 14 Apr 2026 (regular trading day)
    assert.equal(isIndianTradingDay(2026, 4, 14), true);

    const t0859 = istUtcMs(2026, 4, 14, 8, 59);
    const t0900 = istUtcMs(2026, 4, 14, 9, 0);
    const t0915 = istUtcMs(2026, 4, 14, 9, 15);
    const t1529 = istUtcMs(2026, 4, 14, 15, 29);
    const t1530 = istUtcMs(2026, 4, 14, 15, 30);

    assert.equal(getNewsCollectionWindowState(t0859).isCollectionOpen, true);
    assert.equal(getNewsCollectionWindowState(t0859).isMarketOpenNow, false);

    // 09:00 AM IST freeze starts strictly
    assert.equal(getNewsCollectionWindowState(t0900).isCollectionOpen, false);
    assert.equal(getNewsCollectionWindowState(t0900).isMarketOpenNow, false);

    // 09:15 AM IST market opens
    assert.equal(getNewsCollectionWindowState(t0915).isCollectionOpen, false);
    assert.equal(getNewsCollectionWindowState(t0915).isMarketOpenNow, true);

    // 15:29 PM still frozen & open
    assert.equal(getNewsCollectionWindowState(t1529).isCollectionOpen, false);
    assert.equal(getNewsCollectionWindowState(t1529).isMarketOpenNow, true);

    // 15:30 PM after-close collection batch opens!
    assert.equal(getNewsCollectionWindowState(t1530).isCollectionOpen, true);
    assert.equal(getNewsCollectionWindowState(t1530).isMarketOpenNow, false);

    // Market-hours news (11:00 AM Tue) schedules to NEXT morning (Wed 15 Apr), never same-day live
    const midDayWin = computeNewsMarketWindow(
      new Date(istUtcMs(2026, 4, 14, 11, 0)).toISOString(),
      istUtcMs(2026, 4, 14, 12, 0)
    );
    assert.equal(midDayWin.tradingDateLabel, 'Wed, 15 Apr');
    assert.equal(midDayWin.marketSessionStatus, 'NEXT_MARKET_OPEN');

    // Weekend (Sat 18 Apr 2026 & Sun 19 Apr 2026) -> non-trading, scheduled to Mon 20 Apr
    assert.equal(isIndianTradingDay(2026, 4, 18), false);
    assert.equal(isIndianTradingDay(2026, 4, 19), false);
    const satWindow = computeNewsMarketWindow(
      new Date(istUtcMs(2026, 4, 18, 12, 0)).toISOString(),
      istUtcMs(2026, 4, 18, 14, 0)
    );
    assert.equal(satWindow.tradingDateLabel, 'Mon, 20 Apr');
    assert.equal(satWindow.isCollectionWindowOpen, true);

    // Fixed NSE National Holidays (26 Jan, 15 Aug, 02 Oct)
    assert.equal(isIndianTradingDay(2026, 1, 26), false); // Mon Republic Day
    assert.equal(isIndianTradingDay(2026, 10, 2), false); // Fri Gandhi Jayanti
    const holidayWin = computeNewsMarketWindow(
      new Date(istUtcMs(2026, 1, 26, 10, 0)).toISOString(),
      istUtcMs(2026, 1, 26, 11, 0)
    );
    assert.equal(holidayWin.tradingDateLabel, 'Tue, 27 Jan');

    // CONFIRM_ENTRY 15-min candle check (09:15–09:30 above pre-open & VWAP)
    const waitingBefore930 = evaluateConfirmEntry15Min({
      bars1m: [],
      preOpenPrice: 1000,
      sessionDateIso: '2026-04-14',
      nowMs: istUtcMs(2026, 4, 14, 9, 25),
      confirmEntryEnabled: true,
    });
    assert.equal(waitingBefore930.status, 'WAITING');

    const confirmedBars = [
      { timestampMs: istUtcMs(2026, 4, 14, 9, 15), open: 1000, high: 1004, low: 999, close: 1002, volume: 10000 },
      { timestampMs: istUtcMs(2026, 4, 14, 9, 29), open: 1002, high: 1009, low: 1001, close: 1008, volume: 15000 },
    ];
    const confirmed = evaluateConfirmEntry15Min({
      bars1m: confirmedBars,
      preOpenPrice: 1000,
      sessionDateIso: '2026-04-14',
      nowMs: istUtcMs(2026, 4, 14, 9, 31),
      confirmEntryEnabled: true,
    });
    assert.equal(confirmed.status, 'CONFIRMED');

    const weakBars = [
      { timestampMs: istUtcMs(2026, 4, 14, 9, 15), open: 1000, high: 1002, low: 996, close: 997, volume: 12000 },
      { timestampMs: istUtcMs(2026, 4, 14, 9, 29), open: 997, high: 998, low: 993, close: 994, volume: 15000 },
    ];
    const skipped = evaluateConfirmEntry15Min({
      bars1m: weakBars,
      preOpenPrice: 1000,
      sessionDateIso: '2026-04-14',
      nowMs: istUtcMs(2026, 4, 14, 9, 31),
      confirmEntryEnabled: true,
    });
    assert.equal(skipped.status, 'SKIPPED');

    const noPreOpen = evaluateConfirmEntry15Min({
      bars1m: confirmedBars,
      preOpenPrice: null,
      sessionDateIso: '2026-04-14',
      nowMs: istUtcMs(2026, 4, 14, 9, 31),
      confirmEntryEnabled: true,
    });
    assert.equal(noPreOpen.status, 'DATA_NOT_AVAILABLE');
  });

  // ==========================================================================
  // TEST 7: Dual-password Auth (normal password cannot open admin routes; 24h session works)
  // ==========================================================================
  it('Test 7: preserves dual-password auth (normal password blocked from /api/owner/*, 24h session works)', async () => {
    const authFile = path.resolve(process.cwd(), 'data', 'app-auth.json');
    const hadAuthFile = fs.existsSync(authFile);
    const prevAuthContent = hadAuthFile ? fs.readFileSync(authFile, 'utf-8') : null;
    const prevOwnerEnv = process.env.APP_ACCESS_PASSWORD;
    const prevUserEnv = process.env.APP_USER_PASSWORD;

    process.env.APP_ACCESS_PASSWORD = 'OwnerMasterTest#2026';
    process.env.APP_USER_PASSWORD = 'NormalUserTest#2026';

    const app = express();
    app.use(express.json());
    mountAuthGate(app);
    app.get('/api/test-protected', (_req, res) => res.json({ ok: true, scope: 'user' }));
    app.get('/api/owner/test-admin', (_req, res) => res.json({ ok: true, scope: 'owner' }));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      // 1. Unauthenticated blocked
      const unauth = await fetch(`${baseUrl}/api/test-protected`);
      assert.equal(unauth.status, 401);

      // 2. Login with Password 1 (Normal User) -> 24h session
      const userLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HDResearch' },
        body: JSON.stringify({ password: 'NormalUserTest#2026' }),
      });
      assert.equal(userLoginRes.status, 200);
      const userLoginJson = (await userLoginRes.json()) as {
        ok: boolean;
        role: string;
        token: string;
        expiresAt: string;
      };
      assert.equal(userLoginJson.ok, true);
      assert.equal(userLoginJson.role, 'user');
      const ttlMs = Date.parse(userLoginJson.expiresAt) - Date.now();
      assert.ok(ttlMs > 23.5 * 3600 * 1000 && ttlMs <= 24.1 * 3600 * 1000, 'Expected ~24h session TTL');

      const setCookie = userLoginRes.headers.get('set-cookie') || '';
      assert.ok(setCookie.includes('hd_session=') && setCookie.includes('Max-Age=86400'));
      const cookiePair = setCookie.split(';')[0];

      // 3. Normal user session CAN access normal routes
      const userOk = await fetch(`${baseUrl}/api/test-protected`, {
        headers: { Cookie: cookiePair },
      });
      assert.equal(userOk.status, 200);

      // 4. Normal user session CANNOT access /api/owner/* admin routes (403)
      const ownerSettingsDenied = await fetch(`${baseUrl}/api/owner/settings`, {
        headers: { Cookie: cookiePair },
      });
      assert.equal(ownerSettingsDenied.status, 403);

      const ownerAdminDenied = await fetch(`${baseUrl}/api/owner/test-admin`, {
        headers: { Authorization: `Bearer ${userLoginJson.token}` },
      });
      assert.equal(ownerAdminDenied.status, 403);

      // 5. Login with Password 2 (Owner) -> CAN access /api/owner/*
      const ownerLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HDResearch' },
        body: JSON.stringify({ password: 'OwnerMasterTest#2026' }),
      });
      assert.equal(ownerLoginRes.status, 200);
      const ownerJson = (await ownerLoginRes.json()) as { role: string; token: string };
      assert.equal(ownerJson.role, 'owner');

      const ownerAllowed = await fetch(`${baseUrl}/api/owner/test-admin`, {
        headers: { Authorization: `Bearer ${ownerJson.token}` },
      });
      assert.equal(ownerAllowed.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (prevOwnerEnv === undefined) delete process.env.APP_ACCESS_PASSWORD;
      else process.env.APP_ACCESS_PASSWORD = prevOwnerEnv;
      if (prevUserEnv === undefined) delete process.env.APP_USER_PASSWORD;
      else process.env.APP_USER_PASSWORD = prevUserEnv;
      if (hadAuthFile && prevAuthContent !== null) {
        fs.writeFileSync(authFile, prevAuthContent, 'utf-8');
      } else if (!hadAuthFile && fs.existsSync(authFile)) {
        fs.unlinkSync(authFile);
      }
    }
  });

  // ==========================================================================
  // TEST 8: Market Cap /1e7 once; missing data => DATA NOT AVAILABLE; honest win-rate & filters
  // ==========================================================================
  it('Test 8: converts Market Cap via /1e7 once, outputs DATA NOT AVAILABLE, honest win-rate, OHLC tie-break & market filters', () => {
    // Market Cap divided by 1e7 ONCE (Rs 3,50,000 Cr = 3.5e12 INR)
    const mc = convertMarketCapToCrores({
      rawMarketCap: 3_500_000_000_000,
      currency: 'INR',
    });
    assert.equal(mc.marketCapCr, 350000);

    // Missing market cap returns null (never fake number)
    const missingMc = convertMarketCapToCrores({ rawMarketCap: null, currency: 'INR' });
    assert.equal(missingMc.marketCapCr, null);

    // Missing fundamentals strictly show DATA NOT AVAILABLE
    const missingFund = buildSectorFundamentals(false, null);
    assert.ok(missingFund.items.length > 0);
    for (const item of missingFund.items) {
      assert.equal(item.value, DATA_NOT_AVAILABLE);
    }

    // Honest Accuracy: "Checks 6/8" and "Insufficient data" when n < 20
    assert.equal(formatChecksLabel(6, 8), 'Checks 6/8');
    const smallSample = formatHonestWinRateLabel(12, 5); // n = 17 < 20
    assert.equal(smallSample.label, 'Insufficient data');
    assert.equal(smallSample.winRatePct, null);

    const realSample = formatHonestWinRateLabel(21, 13); // n = 34 >= 20 -> 62%
    assert.equal(realSample.label, 'Win-rate 62% (n=34)');
    assert.equal(realSample.hasSufficientData, true);

    // Sample-size-adjusted ranking: 20 wins / 25 beats 1 win / 1 (prevents 1/1 = 100% noise)
    assert.ok(
      computeSampleAdjustedWinRateScore(20, 5) > computeSampleAdjustedWinRateScore(1, 0)
    );

    // Nightly 1-min OHLC closer: same-candle SL + T1 hit counts as LOSS
    const tieOutcome = resolveCallOutcomeFromOhlcBars({
      call: {
        entryMin: 998,
        entryMax: 1002,
        entryPriceRef: 1000,
        stopLoss: 990,
        target1: 1015,
        target2: 1030,
        callHorizonType: 'INTRADAY',
        currency: '₹',
      },
      bars1m: [
        { timestampMs: istUtcMs(2026, 4, 14, 9, 30), open: 1000, high: 1018, low: 988, close: 1010, volume: 5000 },
      ],
      sessionEnded: true,
    });
    assert.equal(tieOutcome.shouldClose, true);
    assert.equal(tieOutcome.outcome, 'LOSS');
    assert.equal(tieOutcome.callStatus, 'SL_HIT');

    // Market Filter (Nifty < -0.8% or India VIX > 20)
    const mfOk = evaluateMarketFilterSnapshot({ niftyGapPct: 0.25, indiaVix: 14.5 });
    assert.equal(mfOk.statusLabel, 'Market filter: ON');
    assert.equal(mfOk.blocked, false);

    const mfNiftyDrop = evaluateMarketFilterSnapshot({ niftyGapPct: -0.95, indiaVix: 14.5 });
    assert.equal(mfNiftyDrop.blocked, true);

    const mfHighVix = evaluateMarketFilterSnapshot({ niftyGapPct: 0.1, indiaVix: 21.4 });
    assert.equal(mfHighVix.blocked, true);

    // Stock Safety Filter: Turnover < 50 Cr, ASM/GSM, Circuit Lock
    const lowTurn = evaluateStockSafetyFilter({
      symbol: 'SMALLCAP',
      avgTurnoverCr: 32,
      dayChangePct: 1.2,
      dayHigh: 102,
      dayLow: 99,
      asmGsmSymbols: new Set<string>(),
      asmGsmFeedAvailable: true,
    });
    assert.equal(lowTurn.passed, false);

    const asmBlocked = evaluateStockSafetyFilter({
      symbol: 'SURVSTOCK',
      avgTurnoverCr: 150,
      dayChangePct: 1.0,
      dayHigh: 102,
      dayLow: 99,
      asmGsmSymbols: new Set(['SURVSTOCK']),
      asmGsmFeedAvailable: true,
    });
    assert.equal(asmBlocked.passed, false);
    assert.equal(asmBlocked.asmGsmStatus, 'RESTRICTED');

    const circuitBlocked = evaluateStockSafetyFilter({
      symbol: 'LOCKED',
      avgTurnoverCr: 120,
      dayChangePct: 5.0,
      dayHigh: 105,
      dayLow: 105,
      asmGsmSymbols: new Set<string>(),
      asmGsmFeedAvailable: true,
    });
    assert.equal(circuitBlocked.passed, false);
    assert.equal(circuitBlocked.isCircuitLocked, true);
  });

  // ==========================================================================
  // TEST 9: `node server.ts` starts cleanly on Node 22 with zero import errors
  // ==========================================================================
  it('Test 9: `node server.ts` starts cleanly on Node 22 with zero ESM/type-import errors', async () => {
    const testPort = 3198;
    const child = spawn(process.execPath, ['server.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(testPort),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    try {
      let healthy = false;
      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`node server.ts exited early (${child.exitCode}): ${stderr}`);
        }
        try {
          const res = await fetch(`http://127.0.0.1:${testPort}/api/health`);
          if (res.ok) {
            const json = (await res.json()) as { ok?: boolean };
            if (json.ok === true) {
              healthy = true;
              break;
            }
          }
        } catch {
          // Wait for server listen
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.equal(healthy, true, `Server failed to answer /api/health. stderr=${stderr}`);
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 2000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  });
});



