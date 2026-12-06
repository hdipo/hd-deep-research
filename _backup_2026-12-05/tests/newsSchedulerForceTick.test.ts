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

  it('runs complete 2-stage morning lock (Stage 1 08:50 -> Stage 2 09:13 -> Fallback+Cleanup 09:16) with NO-DEFAULT guards', async () => {
    const monDate = '2026-04-20';
    const sun2100 = parseIstDateTimeToUtcMs('2026-04-19', 21, 0);

    // Night ingest 4 valid stocks
    const news: InjectedNewsItem[] = [
      {
        symbol: 'BEL',
        title: 'BEL bags Rs 4,500 crore defence order win from Indian Air Force',
        source: 'NSE India Filing',
        newsTimeIso: new Date(sun2100).toISOString(),
        sectorTailwindScore: 2,
      },
      {
        symbol: 'HAL',
        title: 'HAL secures Rs 6,000 crore helicopter manufacturing contract',
        source: 'BSE India Filing',
        newsTimeIso: new Date(sun2100).toISOString(),
        sectorTailwindScore: 2,
      },
      {
        symbol: 'TCS',
        title: 'TCS Q4 results beat estimates, net profit jumps 22% YoY',
        source: 'NSE India Filing',
        newsTimeIso: new Date(sun2100).toISOString(),
      },
      {
        symbol: 'SBIN',
        title: 'SBI Q4 net profit rises 25% YoY with record NII beat',
        source: 'NSE India Filing',
        newsTimeIso: new Date(sun2100).toISOString(),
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

    // 09:11 IST MUST NOT lock (NSE pre-open matching ends at 09:12)
    const t0911 = parseIstDateTimeToUtcMs(monDate, 9, 11);
    const s0911 = await runNewsTickV3({ mode: 'PRE_OPEN', nowUtcMs: t0911 });
    assert.equal(s0911.stage, 'WAIT_STAGE2_0912');
    assert.equal(s0911.summary.locked, 0);
    assert.equal(getCallByIdV3(`${monDate}_BEL`)?.status, 'DRAFT');

    // Stage 2 (09:13 IST):
    // - BEL: full clean data -> locks PENDING rank 1
    // - HAL: missing preOpenPrice at 09:13 -> stays DRAFT until 09:16 fallback
    // - TCS: PRICED_IN (+4% gap on 2% ATR) -> moved to news_rejects
    // - SBIN: missing ATR14 -> NO-DEFAULT skip -> moved to news_rejects
    const t0913 = parseIstDateTimeToUtcMs(monDate, 9, 13);
    const quotes0913: Record<string, InjectedQuoteSnapshot> = {
      BEL: {
        symbol: 'BEL',
        prevClose: 300,
        preOpenPrice: 301.5, // +0.5% gap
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
        preOpenPrice: null, // delayed pre-open feed -> defers to 09:16
        open0915Price: 4020,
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
        preOpenPrice: 4160, // +4.0% gap >= 1.2 * 2% = 2.4% => PRICED_IN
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
        atr14: null, // MISSING REQUIRED DATA -> MUST SKIP!
        dailyTurnoverCr: 1500,
        prevDayHigh: 830,
        prevDayLow: 785,
        tenDayAgoClose: 795,
      },
    };

    const s2 = await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: t0913,
      injectedMarketRegime: { niftyGapPct: 0.2, indiaVix: 14.5 },
      injectedQuotes: quotes0913,
    });
    assert.equal(s2.stage, 'STAGE2_LOCK_0912');
    assert.equal(s2.summary.locked, 1); // BEL locked
    assert.equal(getCallByIdV3(`${monDate}_BEL`)?.status, 'PENDING');
    assert.equal(getCallByIdV3(`${monDate}_BEL`)?.rank, 1);
    assert.equal(getCallByIdV3(`${monDate}_HAL`)?.status, 'DRAFT'); // deferred
    assert.equal(getCallByIdV3(`${monDate}_TCS`), null); // moved to rejects
    assert.equal(getCallByIdV3(`${monDate}_SBIN`), null); // moved to rejects

    // 09:15 IST MUST NOT run Stage 2 lock or 09:16 fallback early
    const t0915 = parseIstDateTimeToUtcMs(monDate, 9, 15);
    const s0915 = await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: t0915,
      injectedMarketRegime: { niftyGapPct: 0.2, indiaVix: 14.5 },
      injectedQuotes: quotes0913,
    });
    assert.equal(s0915.stage, 'WAIT_FALLBACK_0916');
    assert.equal(s0915.summary.locked, 0);
    assert.equal(s0915.summary.fallbackLocked, 0);
    assert.equal(getCallByIdV3(`${monDate}_HAL`)?.status, 'DRAFT');

    // Fallback & Cleanup (09:16 IST): HAL locks using 09:15 confirmed open price!
    const t0916 = parseIstDateTimeToUtcMs(monDate, 9, 16);
    const sFallback = await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: t0916,
      injectedMarketRegime: { niftyGapPct: 0.2, indiaVix: 14.5 },
      injectedQuotes: quotes0913,
    });
    assert.equal(sFallback.stage, 'FALLBACK_AND_CLEANUP_0916');
    assert.equal(sFallback.summary.fallbackLocked, 1);

    const halLocked = getCallByIdV3(`${monDate}_HAL`);
    assert.ok(halLocked);
    assert.equal(halLocked.status, 'PENDING');
    assert.equal(halLocked.rank, 2);

    // Zero WATCHLIST or DRAFT remain after 09:16 cleanup!
    const remainingUnlocked = listAllCallsV3().filter(
      (c) => c.status === 'WATCHLIST' || c.status === 'DRAFT'
    );
    assert.equal(remainingUnlocked.length, 0);
    assert.ok(listRejectsV3(monDate).length >= 2);
  });

  it('enforces 09:15-09:20 ignore, same-bar SL priority, Live cross-tab guard, max 2/day, and 16:05 Audit', async () => {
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
          sectorTailwindScore: 2,
        },
      ],
    });
    await runNewsTickV3({ mode: 'PRE_OPEN', nowUtcMs: parseIstDateTimeToUtcMs(monDate, 8, 50) });
    await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 13),
      injectedMarketRegime: { niftyGapPct: 0.1, indiaVix: 14.0 },
      injectedQuotes: {
        BEL: {
          symbol: 'BEL',
          prevClose: 1000,
          preOpenPrice: 1000,
          atr14: 20, // Entry = 1002.00, Risk = 8.00, SL = 994.00, Target = 1014.80
          dailyTurnoverCr: 500,
          prevDayHigh: 1050,
          prevDayLow: 960,
          tenDayAgoClose: 995,
          volumeSurgeRatio: 2.0,
        },
      },
    });

    const belLocked = getCallByIdV3(`${monDate}_BEL`);
    assert.ok(belLocked);
    assert.equal(belLocked.entry, 1002);
    assert.equal(belLocked.sl, 994);
    assert.equal(belLocked.target, 1014.8);

    // Step 1 at 09:25 IST: 09:15 bar ignored, 09:25 bar triggers BEL cleanly (ltp=1002.5 within 0.1*ATR=2.0)
    const t0925 = parseIstDateTimeToUtcMs(monDate, 9, 25);
    await runNewsTickV3({
      mode: 'MARKET',
      nowUtcMs: t0925,
      injectedQuotes: {
        BEL: { symbol: 'BEL', ltp: 1002.5 },
      },
      injected5mBars: {
        BEL: [
          { startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 15), high: 1004, low: 999, close: 1001 },
          { startUtcMs: t0925, high: 1003, low: 1000, close: 1002.5 },
        ],
      },
    });
    assert.equal(getCallByIdV3(`${monDate}_BEL`)?.status, 'TRIGGERED');

    // Step 2 at 09:35 IST:
    // 1. 09:30 bar breaches BOTH SL (993) and Target (1016) -> MUST resolve conservatively as SL_HIT!
    // 2. Live News tries LT, RELIANCE, HDFCBANK -> max 2 created (LT + RELIANCE, HDFCBANK capped)!
    const t0935 = parseIstDateTimeToUtcMs(monDate, 9, 35);

    const mkt = await runNewsTickV3({
      mode: 'MARKET',
      nowUtcMs: t0935,
      injectedMarketRegime: { niftyGapPct: 0.1, indiaVix: 14.0 },
      injectedNews: [
        {
          // BEL is already in today's Morning desk (SL_HIT on 09:30 bar) -> MUST be blocked by cross-tab guard!
          symbol: 'BEL',
          title: 'BEL bags another Rs 3,500 crore radar upgrade order win',
          source: 'NSE India Filing',
          newsTimeIso: new Date(t0925).toISOString(),
          sectorTailwindScore: 2,
        },
        {
          symbol: 'LT',
          title: 'L&T wins Rs 7,500 crore EPC metro infrastructure contract',
          source: 'BSE India Filing',
          newsTimeIso: new Date(t0925).toISOString(),
          sectorTailwindScore: 2,
        },
        {
          symbol: 'RELIANCE',
          title: 'Reliance Industries secures Rs 20,000 crore strategic refinery expansion contract',
          source: 'NSE India Filing',
          newsTimeIso: new Date(t0925).toISOString(),
          sectorTailwindScore: 2,
        },
        {
          symbol: 'HDFCBANK',
          title: 'HDFC Bank Q4 net profit jumps 24% YoY beating estimates',
          source: 'NSE India Filing',
          newsTimeIso: new Date(t0925).toISOString(),
          sectorTailwindScore: 2,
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
        RELIANCE: {
          symbol: 'RELIANCE',
          prevClose: 2900,
          ltp: 2910,
          atr14: 50,
          dailyTurnoverCr: 2200,
          prevDayHigh: 3050,
          prevDayLow: 2820,
          tenDayAgoClose: 2880,
          priceAtNews: 2905,
        },
        HDFCBANK: {
          symbol: 'HDFCBANK',
          prevClose: 1700,
          ltp: 1706,
          atr14: 30,
          dailyTurnoverCr: 1800,
          prevDayHigh: 1780,
          prevDayLow: 1650,
          tenDayAgoClose: 1690,
          priceAtNews: 1703,
        },
      },
      injected5mBars: {
        BEL: [
          { startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 15), high: 1004, low: 999, close: 1001 },
          { startUtcMs: t0925, high: 1003, low: 1000, close: 1002.5 },
          { startUtcMs: parseIstDateTimeToUtcMs(monDate, 9, 30), high: 1016, low: 993, close: 1010 },
        ],
        LT: [
          { startUtcMs: t0925, high: 3515, low: 3495, close: 3512 },
        ],
        RELIANCE: [
          { startUtcMs: t0925, high: 2914, low: 2898, close: 2910 },
        ],
        HDFCBANK: [
          { startUtcMs: t0925, high: 1708, low: 1698, close: 1706 },
        ],
      },
    });

    const belAfter = getCallByIdV3(`${monDate}_BEL`);
    assert.ok(belAfter);
    assert.equal(belAfter.status, 'SL_HIT');
    assert.equal(belAfter.netR, -1.1); // -1.0 gross - 0.1 cost
    // Immutable locked levels never shifted!
    assert.equal(belAfter.entry, 1002);
    assert.equal(belAfter.sl, 994);
    assert.equal(belAfter.target, 1014.8);

    // Live tab capped at 2 calls/day AND BEL blocked by Morning cross-tab guard!
    assert.equal(mkt.summary.liveCreated, 2);
    assert.equal(getCallByIdV3(`${monDate}_BEL_LIVE`), null);
    assert.ok(getCallByIdV3(`${monDate}_LT_LIVE`));
    assert.ok(getCallByIdV3(`${monDate}_RELIANCE_LIVE`));
    assert.equal(getCallByIdV3(`${monDate}_HDFCBANK_LIVE`), null);

    // Ledger honesty check: <20 decided => "Insufficient data"
    const desk = getNewsDeskResponseV3({ nowUtcMs: t0935 });
    assert.equal(desk.accuracyLabel, 'Insufficient data');
    assert.equal(desk.winRate, null);

    // Auto tick mode at 16:05 on a trading day resolves cleanly to AUDIT (not shadowed by 15:30 NIGHT_INGEST)
    assert.deepEqual(resolveAutoTickMode(parseIstDateTimeToUtcMs(monDate, 16, 5)), {
      mode: 'AUDIT',
      stage: 'AUDIT_1605',
    });

    // 16:05 Audit closes remaining untriggered LIVE calls cleanly
    const audit = await runNewsTickV3({
      mode: 'AUDIT',
      nowUtcMs: parseIstDateTimeToUtcMs(monDate, 16, 5),
    });
    assert.equal(audit.summary.auditClosed, 2);
    assert.equal(getCallByIdV3(`${monDate}_LT_LIVE`)?.status, 'NOT_TRIGGERED');
    assert.equal(getCallByIdV3(`${monDate}_RELIANCE_LIVE`)?.status, 'NOT_TRIGGERED');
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
