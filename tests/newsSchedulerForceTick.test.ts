import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import express from 'express';

import { mountAuthGate } from '../server/authGate.ts';
import { parseIstDateTimeToUtcMs } from '../server/newsDeskConfig.ts';
import {
  clearNewsStoreV3ForTest,
  getCallByIdV3,
  getNewsDeskResponseV3,
  listAllCallsV3,
  listRejectsV3,
} from '../server/newsCallsStore.ts';
import {
  resolveAutoTickMode,
  runNewsTickV3,
  verifyCronSecretHeader,
  type InjectedNewsItem,
  type InjectedQuoteSnapshot,
} from '../server/newsScheduler.ts';

describe('Master Spec v3.1.1 — Scheduler, Force-Tick, Security & Section 14 E2E Acceptance Suite', () => {
  beforeEach(() => {
    clearNewsStoreV3ForTest();
  });

  it('enforces Friday night -> Monday tradeDate and skips daytime ticks on NSE holidays', async () => {
    // Fri 2026-04-17 20:00 IST -> tradeDate = Mon 2026-04-20
    const fri2000 = parseIstDateTimeToUtcMs('2026-04-17', 20, 0);
    const res = await runNewsTickV3({
      mode: 'NIGHT_INGEST',
      nowUtcMs: fri2000,
      injectedNews: [
        {
          symbol: 'BEL',
          title: 'BEL wins Rs 4,200 crore defence radar order from Ministry of Defence',
          source: 'NSE India Corporate Filing',
          newsTimeIso: new Date(fri2000).toISOString(),
        },
        {
          symbol: 'CASHSMALL',
          title: 'CASHSMALL Q4 net profit falls 35% YoY on margin collapse',
          source: 'BSE India Filing',
          newsTimeIso: new Date(fri2000).toISOString(),
        },
        {
          symbol: 'INFY',
          title: 'Infosys Q4 net profit falls 18% YoY, cuts FY27 guidance',
          source: 'NSE India Filing',
          newsTimeIso: new Date(fri2000).toISOString(),
        },
        {
          symbol: 'ULTRACEMCO',
          title: 'UltraTech Cement board meeting intimation for quarterly results date',
          source: 'NSE India',
          newsTimeIso: new Date(fri2000).toISOString(),
        },
      ],
    });

    assert.equal(res.summary.ingested, 2); // BEL (BUY) + INFY (F&O SELL)
    assert.equal(res.summary.rejected, 2); // CASHSMALL (cash SELL) + ULTRACEMCO (board meeting)

    const bel = getCallByIdV3('2026-04-20_BEL');
    assert.ok(bel);
    assert.equal(bel.status, 'WATCHLIST');
    assert.equal(bel.rank, 999);
    assert.equal(bel.entry, null);
    assert.equal(bel.sl, null);
    assert.equal(bel.target, null);
    assert.equal(bel.side, 'BUY');

    const infy = getCallByIdV3('2026-04-20_INFY');
    assert.ok(infy);
    assert.equal(infy.side, 'SELL');
    assert.equal(infy.status, 'WATCHLIST');

    // NSE Holiday (2026-01-26 Republic Day) -> PRE_OPEN & MARKET skipped cleanly
    const holiday0912 = parseIstDateTimeToUtcMs('2026-01-26', 9, 12);
    const holidayRes = await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: holiday0912,
    });
    assert.equal(holidayRes.skippedHoliday, true);
    assert.equal(holidayRes.modeExecuted, 'SKIPPED_NON_TRADING_DAY');
  });

  it('runs complete v3.3 morning lock (Stage 1 08:50 -> Wait 09:11-09:19 -> Stage 2 09:20-09:23 5m SL-Limit -> Cleanup 09:23) with NO-DEFAULT guards', async () => {
    const monDate = '2026-04-20';
    const sun2100 = parseIstDateTimeToUtcMs('2026-04-19', 21, 0);

    // Night ingest 4 valid stocks
    const news: InjectedNewsItem[] = [
      {
        symbol: 'BEL',
        title: 'BEL bags Rs 4,500 crore defence order win from Indian Air Force',
        source: 'NSE India Filing',
        newsTimeIso: new Date(sun2100).toISOString(),
        sectorTailwindScore: 1.2,
      },
      {
        symbol: 'HAL',
        title: 'HAL secures Rs 6,000 crore helicopter manufacturing contract',
        source: 'BSE India Filing',
        newsTimeIso: new Date(sun2100).toISOString(),
        sectorTailwindScore: 1.2,
      },
      {
        symbol: 'TCS',
        title: 'TCS Q4 results beat estimates, net profit jumps 22% YoY',
        source: 'NSE India Filing',
        newsTimeIso: new Date(sun2100).toISOString(),
        sectorTailwindScore: 1.0,
      },
      {
        symbol: 'SBIN',
        title: 'SBI Q4 net profit rises 25% YoY with record NII beat',
        source: 'NSE India Filing',
        newsTimeIso: new Date(sun2100).toISOString(),
        sectorTailwindScore: 1.0,
      },
    ];

    await runNewsTickV3({
      mode: 'NIGHT_INGEST',
      nowUtcMs: sun2100,
      injectedNews: news,
    });

    // Stage 1 (08:50 IST): promotes to DRAFT, UI hides DRAFT, and 0 decided trades => STOP FOR TODAY hidden!
    const t0850 = parseIstDateTimeToUtcMs(monDate, 8, 50);
    const s1 = await runNewsTickV3({ mode: 'PRE_OPEN', nowUtcMs: t0850 });
    assert.equal(s1.stage, 'STAGE1_SHORTLIST');
    assert.equal(s1.summary.shortlisted, 4);
    const desk0850 = getNewsDeskResponseV3({ nowUtcMs: t0850 });
    assert.equal(desk0850.today.length, 0); // DRAFT hidden in UI!
    assert.equal(desk0850.dayRisk.stopForToday, false); // 0 decided trades -> banner hidden!
    assert.equal(desk0850.dayRisk.stopReason, undefined);

    // 09:15 IST MUST NOT lock (v3.3 waits for completed 09:15-09:20 5m candle)
    const t0915 = parseIstDateTimeToUtcMs(monDate, 9, 15);
    const s0915 = await runNewsTickV3({ mode: 'PRE_OPEN', nowUtcMs: t0915 });
    assert.equal(s0915.stage, 'WAIT_STAGE2_0920');
    assert.equal(s0915.summary.locked, 0);
    assert.equal(getCallByIdV3(`${monDate}_BEL`)?.status, 'DRAFT');

    // Stage 2 at 09:20:05 IST:
    // - BEL: completed 09:15-09:20 5m candle -> locks PENDING rank 1
    // - HAL: 5m candle still settling at 09:20 -> stays DRAFT until 09:23 retry
    // - TCS: PRICED_IN (+4% gap on 2% ATR) -> moved to news_rejects
    // - SBIN: missing ATR14 -> NO-DEFAULT skip -> moved to news_rejects
    const t0920 = parseIstDateTimeToUtcMs(monDate, 9, 20, 5);
    const quotes0920: Record<string, InjectedQuoteSnapshot> = {
      BEL: {
        symbol: 'BEL',
        prevClose: 300,
        preOpenPrice: 301.5,
        first5mOpen: 301.5,
        first5mHigh: 303.0,
        first5mLow: 300.5,
        first5mClose: 302.5,
        first5mVolume: 400_000,
        atr14: 6, // ATR% = 2.0%
        dailyTurnoverCr: 420,
        prevDayHigh: 320,
        prevDayLow: 292,
        tenDayAgoClose: 298,
        volumeSurgeRatio: 2.2,
      },
      HAL: {
        symbol: 'HAL',
        prevClose: 4000,
        preOpenPrice: 4020,
        first5mOpen: null,
        first5mHigh: null, // delayed 5m candle -> stays DRAFT at 09:20, retries up to 09:23
        first5mLow: null,
        first5mClose: null,
        atr14: 80,
        dailyTurnoverCr: 650,
        prevDayHigh: 4200,
        prevDayLow: 3920,
        tenDayAgoClose: 3960,
        volumeSurgeRatio: 1.8,
      },
      TCS: {
        symbol: 'TCS',
        prevClose: 4000,
        preOpenPrice: 4160,
        first5mOpen: 4160,
        first5mHigh: 4180,
        first5mLow: 4140,
        first5mClose: 4170,
        atr14: 80,
        dailyTurnoverCr: 1200,
        prevDayHigh: 4250,
        prevDayLow: 3950,
        tenDayAgoClose: 3980,
      },
      SBIN: {
        symbol: 'SBIN',
        prevClose: 800,
        preOpenPrice: 804,
        first5mOpen: 804,
        first5mHigh: 808,
        first5mLow: 801,
        first5mClose: 806,
        atr14: null, // MISSING REQUIRED DATA -> MUST SKIP!
        dailyTurnoverCr: 1500,
        prevDayHigh: 830,
        prevDayLow: 785,
        tenDayAgoClose: 795,
      },
    };

    const s2 = await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: t0920,
      injectedMarketRegime: { niftyGapPct: 0.2, indiaVix: 14.5 },
      injectedQuotes: quotes0920,
    });
    assert.equal(s2.stage, 'STAGE2_LOCK_0920');
    assert.equal(s2.summary.locked, 1); // BEL locked
    assert.equal(getCallByIdV3(`${monDate}_BEL`)?.status, 'PENDING');
    assert.equal(getCallByIdV3(`${monDate}_BEL`)?.rank, 1);
    assert.equal(getCallByIdV3(`${monDate}_HAL`)?.status, 'DRAFT'); // deferred until 09:23
    assert.equal(getCallByIdV3(`${monDate}_TCS`), null); // moved to rejects
    assert.equal(getCallByIdV3(`${monDate}_SBIN`), null); // moved to rejects

    // 09:23 IST final grace minute: HAL's completed 5m candle arrives & locks as rank 2; zero unlocked remain!
    const t0923 = parseIstDateTimeToUtcMs(monDate, 9, 23);
    const quotes0923: Record<string, InjectedQuoteSnapshot> = {
      ...quotes0920,
      HAL: {
        ...quotes0920.HAL,
        first5mOpen: 4020,
        first5mHigh: 4040,
        first5mLow: 4010,
        first5mClose: 4035,
      },
    };
    const sFinal = await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: t0923,
      injectedMarketRegime: { niftyGapPct: 0.2, indiaVix: 14.5 },
      injectedQuotes: quotes0923,
    });
    assert.equal(sFinal.stage, 'STAGE2_LOCK_0920');
    assert.equal(sFinal.summary.locked, 1);

    const halLocked = getCallByIdV3(`${monDate}_HAL`);
    assert.ok(halLocked);
    assert.equal(halLocked.status, 'PENDING');
    assert.equal(halLocked.rank, 2);

    // Zero WATCHLIST or DRAFT remain after 09:23 cleanup!
    const remainingUnlocked = listAllCallsV3().filter(
      (c) => c.status === 'WATCHLIST' || c.status === 'DRAFT'
    );
    assert.equal(remainingUnlocked.length, 0);
    assert.ok(listRejectsV3(monDate).length >= 2);
  });

  it('enforces v3.3 09:20-11:30 SL-Limit trigger, no look-ahead, same-bar SL priority (0.12R cost), Live disabled, and 16:05 Audit', async () => {
    const monDate = '2026-04-20';
    const sun2200 = parseIstDateTimeToUtcMs('2026-04-19', 22, 0);

    await runNewsTickV3({
      mode: 'NIGHT_INGEST',
      nowUtcMs: sun2200,
      injectedNews: [
        {
          symbol: 'BEL',
          title: 'BEL bags Rs 4,500 crore defence order from Ministry of Defence',
          source: 'NSE India Filing',
          newsTimeIso: new Date(sun2200).toISOString(),
          sectorTailwindScore: 1.2,
        },
        {
          symbol: 'HAL',
          title: 'HAL secures Rs 6,000 crore defence aerospace contract',
          source: 'BSE India Filing',
          newsTimeIso: new Date(sun2200).toISOString(),
          sectorTailwindScore: 1.2,
        },
      ],
    });
    await runNewsTickV3({ mode: 'PRE_OPEN', nowUtcMs: parseIstDateTimeToUtcMs(monDate, 8, 50) });
    await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 20, 5),
      injectedMarketRegime: { niftyGapPct: 0.1, indiaVix: 14.0 },
      injectedQuotes: {
        BEL: {
          symbol: 'BEL',
          prevClose: 1000,
          preOpenPrice: 1001,
          first5mOpen: 1001,
          first5mHigh: 1005, // Trigger 1005.1, Limit 1006.7, SL 995.0 (risk 10.1), Target 1021.2
          first5mLow: 999,
          first5mClose: 1004,
          atr14: 20,
          dailyTurnoverCr: 500,
          prevDayHigh: 1050,
          prevDayLow: 960,
          tenDayAgoClose: 995,
          volumeSurgeRatio: 2.0,
        },
        HAL: {
          symbol: 'HAL',
          prevClose: 4000,
          preOpenPrice: 4005,
          first5mOpen: 4005,
          first5mHigh: 4020,
          first5mLow: 3995,
          first5mClose: 4015,
          atr14: 80,
          dailyTurnoverCr: 650,
          prevDayHigh: 4200,
          prevDayLow: 3900,
          tenDayAgoClose: 3980,
          volumeSurgeRatio: 1.6,
        },
      },
    });

    const belLocked = getCallByIdV3(`${monDate}_BEL`);
    assert.ok(belLocked);
    assert.equal(belLocked.entry, 1005.1);
    assert.equal(belLocked.entryMin, 1005.1);
    assert.equal(belLocked.entryMax, 1006.7);
    assert.equal(belLocked.sl, 995);
    assert.equal(belLocked.target, 1021.2);

    // Step 1 at 09:25 IST: 09:20-09:25 bar crosses Trigger 1005.1 (open 1004) -> fills at 1005.1 * 1.001 = 1006.11; HAL stays PENDING while quote missing
    const t0925 = parseIstDateTimeToUtcMs(monDate, 9, 25);
    await runNewsTickV3({
      mode: 'MARKET',
      nowUtcMs: t0925,
      injectedQuotes: {
        BEL: { symbol: 'BEL', ltp: 1008 },
      },
      injected5mBars: {
        BEL: [
          { startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 15), open: 1001, high: 1005, low: 999, close: 1004 },
          { startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 20), open: 1004, high: 1010, low: 1003, close: 1008 },
        ],
      },
    });
    const belTriggered = getCallByIdV3(`${monDate}_BEL`);
    assert.equal(belTriggered?.status, 'TRIGGERED');
    assert.equal(belTriggered?.triggerPrice, 1006.11);
    assert.equal(belTriggered?.entry, 1005.1);
    assert.equal(belTriggered?.sl, 995);
    assert.equal(belTriggered?.target, 1021.2);
    assert.equal(getCallByIdV3(`${monDate}_HAL`)?.status, 'PENDING');

    // Step 2 at 09:35 IST:
    // 1. 09:30 bar breaches BOTH SL (995) and Target (1021.2) -> MUST resolve conservatively as SL_HIT (-1.12R with 0.12R liquid cost)!
    // 2. Live Breaking News is disabled (LIVE_NEWS_ENABLED=false) -> liveCreated === 0!
    const t0935 = parseIstDateTimeToUtcMs(monDate, 9, 35);
    const mkt = await runNewsTickV3({
      mode: 'MARKET',
      nowUtcMs: t0935,
      injectedMarketRegime: { niftyGapPct: 0.1, indiaVix: 14.0 },
      injectedNews: [
        {
          symbol: 'LT',
          title: 'L&T wins Rs 7,500 crore EPC metro infrastructure contract',
          source: 'BSE India Filing',
          newsTimeIso: new Date(t0925).toISOString(),
          sectorTailwindScore: 1.2,
        },
      ],
      injectedQuotes: {
        BEL: { symbol: 'BEL', ltp: 1010 },
        LT: {
          symbol: 'LT',
          prevClose: 3500,
          ltp: 3512,
          atr14: 60,
          dailyTurnoverCr: 900,
          prevDayHigh: 3700,
          prevDayLow: 3400,
          tenDayAgoClose: 3480,
          priceAtNews: 3505,
        },
      },
      injected5mBars: {
        BEL: [
          { startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 20), open: 1004, high: 1010, low: 1003, close: 1008 },
          { startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 30), open: 1008, high: 1025, low: 993, close: 1010 },
        ],
        LT: [
          { startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 25), open: 3505, high: 3515, low: 3495, close: 3512 },
        ],
      },
    });

    const belAfter = getCallByIdV3(`${monDate}_BEL`);
    assert.ok(belAfter);
    assert.equal(belAfter.status, 'SL_HIT');
    // Actual fill 1006.11 -> static SL 995 = -1.00R - 0.12R liquid cost = -1.12R
    assert.equal(belAfter.netR, -1.12);
    // 09:20 static levels remain immutable after TRIGGERED & SL_HIT!
    assert.equal(belAfter.triggerPrice, 1006.11);
    assert.equal(belAfter.entry, 1005.1);
    assert.equal(belAfter.sl, 995);
    assert.equal(belAfter.target, 1021.2);

    // Live Breaking News disabled in v3.3
    assert.equal(mkt.summary.liveCreated, 0);
    assert.equal(getCallByIdV3(`${monDate}_LT_LIVE`), null);

    // At 11:30 entry window cutoff, HAL with no quote/bar data resolves to DATA_MISSING_AT_ENTRY!
    const t1130 = parseIstDateTimeToUtcMs(monDate, 11, 30);
    await runNewsTickV3({
      mode: 'MARKET',
      nowUtcMs: t1130,
      injectedQuotes: {},
      injected5mBars: {},
    });
    assert.equal(getCallByIdV3(`${monDate}_HAL`)?.status, 'DATA_MISSING_AT_ENTRY');

    // Ledger honesty check: <20 decided => "Insufficient data"
    const desk = getNewsDeskResponseV3({ nowUtcMs: t1130 });
    assert.equal(desk.accuracyLabel, 'Insufficient data');
    assert.equal(desk.winRate, null);
    assert.equal(desk.metrics.skipCounts?.dataMissingAtEntry, 1);

    // Auto tick mode at 16:05 on a trading day resolves cleanly to AUDIT (not shadowed by 15:30 NIGHT_INGEST)
    assert.deepEqual(resolveAutoTickMode(parseIstDateTimeToUtcMs(monDate, 16, 5)), {
      mode: 'AUDIT',
      stage: 'AUDIT_1605',
    });

    // 16:05 Audit completes cleanly with 0 stale PENDING calls left
    const audit = await runNewsTickV3({
      mode: 'AUDIT',
      nowUtcMs: parseIstDateTimeToUtcMs(monDate, 16, 5),
    });
    assert.equal(audit.summary.auditClosed, 0);
  });

  it('enforces v3.3 P0 Fail-Closed Gemini AI Gate (AI_UNVERIFIED at 09:23) and Server-Enforced STOP FOR TODAY Kill Switch (SKIPPED_KILL_SWITCH)', async () => {
    const monDate = '2026-04-20';
    const sun2200 = parseIstDateTimeToUtcMs('2026-04-19', 22, 0);

    // 1) Fail-Closed AI Gate: unverified draft is held at 09:20 and rejected as AI_UNVERIFIED at 09:23 (NEVER locked!)
    await runNewsTickV3({
      mode: 'NIGHT_INGEST',
      nowUtcMs: sun2200,
      injectedNews: [
        {
          symbol: 'BEL',
          title: 'BEL bags Rs 4,500 crore defence radar order from Indian Air Force',
          source: 'NSE India Filing',
          newsTimeIso: new Date(sun2200).toISOString(),
          sectorTailwindScore: 1.2,
        },
      ],
    });
    await runNewsTickV3({ mode: 'PRE_OPEN', nowUtcMs: parseIstDateTimeToUtcMs(monDate, 8, 50) });

    const quoteBel: Record<string, InjectedQuoteSnapshot> = {
      BEL: {
        symbol: 'BEL',
        prevClose: 300,
        preOpenPrice: 301.5,
        first5mOpen: 301.5,
        first5mHigh: 303,
        first5mLow: 300.5,
        first5mClose: 302.5,
        atr14: 6,
        dailyTurnoverCr: 420,
        prevDayHigh: 320,
        prevDayLow: 292,
        tenDayAgoClose: 298,
      },
    };

    // At 09:20 with AI unavailable -> fail-closed hold (0 locked, stays DRAFT)
    const hold0920 = await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 20),
      injectedMarketRegime: { niftyGapPct: 0.1, indiaVix: 14 },
      injectedQuotes: quoteBel,
      enforceFailClosedAiGate: true,
    });
    assert.equal(hold0920.summary.locked, 0);
    assert.equal(getCallByIdV3(`${monDate}_BEL`)?.status, 'DRAFT');

    // At 09:23 final lock minute -> rejected as AI_UNVERIFIED into news_rejects
    const rej0923 = await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 23),
      injectedMarketRegime: { niftyGapPct: 0.1, indiaVix: 14 },
      injectedQuotes: quoteBel,
      enforceFailClosedAiGate: true,
    });
    assert.equal(rej0923.summary.locked, 0);
    assert.equal(getCallByIdV3(`${monDate}_BEL`), null);
    assert.ok(listRejectsV3(monDate).some((r) => /AI_UNVERIFIED/i.test(r.reason)));

    // 2) Server-Enforced STOP FOR TODAY Kill Switch: 2 SL hits (-2.24R <= -2.0R) cancels remaining PENDING as SKIPPED_KILL_SWITCH
    clearNewsStoreV3ForTest();
    await runNewsTickV3({
      mode: 'NIGHT_INGEST',
      nowUtcMs: sun2200,
      injectedNews: [
        {
          symbol: 'BEL',
          title: 'BEL bags Rs 4,500 crore defence radar order win',
          source: 'NSE India Filing',
          newsTimeIso: new Date(sun2200).toISOString(),
          sectorTailwindScore: 1.2,
        },
        {
          symbol: 'LT',
          title: 'L&T bags Rs 7,200 crore railway electrification contract',
          source: 'NSE India Filing',
          newsTimeIso: new Date(sun2200).toISOString(),
          sectorTailwindScore: 1.2,
        },
        {
          symbol: 'TCS',
          title: 'TCS Q4 results beat estimates, net profit jumps 24% YoY',
          source: 'NSE India Filing',
          newsTimeIso: new Date(sun2200).toISOString(),
          sectorTailwindScore: 1.2,
        },
      ],
    });
    await runNewsTickV3({ mode: 'PRE_OPEN', nowUtcMs: parseIstDateTimeToUtcMs(monDate, 8, 50) });
    await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 20),
      injectedMarketRegime: { niftyGapPct: 0.1, indiaVix: 14 },
      injectedQuotes: {
        BEL: { symbol: 'BEL', prevClose: 300, preOpenPrice: 301, first5mOpen: 301, first5mHigh: 303, first5mLow: 300, first5mClose: 302, atr14: 6, dailyTurnoverCr: 400, prevDayHigh: 320, prevDayLow: 290, tenDayAgoClose: 298 },
        LT: { symbol: 'LT', prevClose: 3500, preOpenPrice: 3510, first5mOpen: 3510, first5mHigh: 3530, first5mLow: 3500, first5mClose: 3525, atr14: 70, dailyTurnoverCr: 900, prevDayHigh: 3700, prevDayLow: 3400, tenDayAgoClose: 3480 },
        TCS: { symbol: 'TCS', prevClose: 4000, preOpenPrice: 4010, first5mOpen: 4010, first5mHigh: 4030, first5mLow: 4000, first5mClose: 4020, atr14: 80, dailyTurnoverCr: 1200, prevDayHigh: 4200, prevDayLow: 3900, tenDayAgoClose: 3980 },
      },
    });

    // Trigger BEL & LT at 09:25 (both fill), TCS stays below trigger
    await runNewsTickV3({
      mode: 'MARKET',
      nowUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 25),
      injectedQuotes: {
        BEL: { symbol: 'BEL', ltp: 304 },
        LT: { symbol: 'LT', ltp: 3540 },
        TCS: { symbol: 'TCS', ltp: 4015 },
      },
      injected5mBars: {
        BEL: [{ startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 20), open: 302, high: 304.5, low: 301.5, close: 304 }],
        LT: [{ startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 20), open: 3525, high: 3545, low: 3520, close: 3540 }],
        TCS: [{ startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 20), open: 4018, high: 4025, low: 4010, close: 4015 }],
      },
    });

    // Both BEL & LT hit SL on 09:30 bar -> Net R = -2.24R <= -2.0R!
    await runNewsTickV3({
      mode: 'MARKET',
      nowUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 35),
      injectedQuotes: {
        BEL: { symbol: 'BEL', ltp: 295 },
        LT: { symbol: 'LT', ltp: 3470 },
        TCS: { symbol: 'TCS', ltp: 4015 },
      },
      injected5mBars: {
        BEL: [{ startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 30), open: 303, high: 303.5, low: 295, close: 296 }],
        LT: [{ startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 30), open: 3535, high: 3538, low: 3470, close: 3475 }],
        TCS: [{ startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 30), open: 4015, high: 4025, low: 4010, close: 4015 }],
      },
    });

    // Next MARKET tick at 09:40: even though TCS crosses its trigger, Server Kill Switch marks it SKIPPED_KILL_SWITCH!
    await runNewsTickV3({
      mode: 'MARKET',
      nowUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 40),
      injectedQuotes: {
        TCS: { symbol: 'TCS', ltp: 4040 },
      },
      injected5mBars: {
        TCS: [{ startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 35), open: 4020, high: 4045, low: 4018, close: 4040 }],
      },
    });
    assert.equal(getCallByIdV3(`${monDate}_TCS`)?.status, 'SKIPPED_KILL_SWITCH');
    const deskAfterKs = getNewsDeskResponseV3({ nowUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 40) });
    assert.equal(deskAfterKs.dayRisk.stopForToday, true);
    assert.equal(deskAfterKs.metrics.skipCounts?.skippedKillSwitch, 1);
  });

  it('enforces x-cron-secret on POST /api/tick and Password-2 owner-only on POST /api/owner/news/force-tick', async () => {
    const authFile = path.resolve(process.cwd(), 'data', 'app-auth.json');
    const hadAuthFile = fs.existsSync(authFile);
    const prevAuthContent = hadAuthFile ? fs.readFileSync(authFile, 'utf-8') : null;
    const prevOwnerEnv = process.env.APP_ACCESS_PASSWORD;
    const prevUserEnv = process.env.APP_USER_PASSWORD;
    const prevCron = process.env.CRON_SECRET;

    process.env.APP_ACCESS_PASSWORD = 'OwnerPass#V311';
    process.env.APP_USER_PASSWORD = 'UserPass#V311';
    process.env.CRON_SECRET = 'super-secret-cron-token-v311';

    const app = express();
    app.use(express.json());
    mountAuthGate(app);

    app.post('/api/owner/news/force-tick', async (req, res) => {
      const result = await runNewsTickV3(req.body || {});
      res.json(result);
    });

    app.post('/api/tick', async (req, res) => {
      const check = verifyCronSecretHeader(req.headers['x-cron-secret'], process.env.CRON_SECRET);
      if (!check.ok) {
        res.status(check.status).json({ error: check.error });
        return;
      }
      const result = await runNewsTickV3({
        mode: 'AUDIT',
        nowUtcMs: parseIstDateTimeToUtcMs('2026-01-26', 16, 5), // holiday -> instant skip
      });
      res.json(result);
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 0. /api/tick when CRON_SECRET is unset -> 503
      delete process.env.CRON_SECRET;
      const unsetSecret = await fetch(`${baseUrl}/api/tick`, {
        method: 'POST',
        headers: { 'x-cron-secret': 'anything' },
      });
      assert.equal(unsetSecret.status, 503);
      process.env.CRON_SECRET = 'super-secret-cron-token-v311';

      // 1. /api/tick without header -> 401
      const noSecret = await fetch(`${baseUrl}/api/tick`, { method: 'POST' });
      assert.equal(noSecret.status, 401);

      // 2. /api/tick with wrong header -> 401
      const badSecret = await fetch(`${baseUrl}/api/tick`, {
        method: 'POST',
        headers: { 'x-cron-secret': 'wrong-token' },
      });
      assert.equal(badSecret.status, 401);

      // 3. /api/tick with valid x-cron-secret -> 200 (bypasses user cookie gate cleanly)
      const goodSecret = await fetch(`${baseUrl}/api/tick`, {
        method: 'POST',
        headers: { 'x-cron-secret': 'super-secret-cron-token-v311' },
      });
      assert.equal(goodSecret.status, 200);
      const tickJson = (await goodSecret.json()) as { ok: boolean; skippedHoliday: boolean };
      assert.equal(tickJson.ok, true);
      assert.equal(tickJson.skippedHoliday, true);

      // 4. Normal user (Password 1) CANNOT call /api/owner/news/force-tick (403)
      const userLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HDResearch' },
        body: JSON.stringify({ password: 'UserPass#V311' }),
      });
      const userToken = ((await userLogin.json()) as { token: string }).token;
      const userForce = await fetch(`${baseUrl}/api/owner/news/force-tick`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userToken}`,
        },
        body: JSON.stringify({ mode: 'AUDIT', nowUtcMs: parseIstDateTimeToUtcMs('2026-01-26', 16, 5) }),
      });
      assert.equal(userForce.status, 403);

      // 5. Owner (Password 2) CAN call /api/owner/news/force-tick (200)
      const ownerLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HDResearch' },
        body: JSON.stringify({ password: 'OwnerPass#V311' }),
      });
      const ownerToken = ((await ownerLogin.json()) as { token: string }).token;
      const ownerForce = await fetch(`${baseUrl}/api/owner/news/force-tick`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ mode: 'AUDIT', nowUtcMs: parseIstDateTimeToUtcMs('2026-01-26', 16, 5) }),
      });
      assert.equal(ownerForce.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (prevOwnerEnv === undefined) delete process.env.APP_ACCESS_PASSWORD;
      else process.env.APP_ACCESS_PASSWORD = prevOwnerEnv;
      if (prevUserEnv === undefined) delete process.env.APP_USER_PASSWORD;
      else process.env.APP_USER_PASSWORD = prevUserEnv;
      if (prevCron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCron;
      if (hadAuthFile && prevAuthContent !== null) {
        fs.writeFileSync(authFile, prevAuthContent, 'utf-8');
      } else if (!hadAuthFile && fs.existsSync(authFile)) {
        fs.unlinkSync(authFile);
      }
    }
  });
});
