import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  readJsonSafe,
  writeJsonAtomic,
  writeJsonAtomicSync,
} from '../server/safeJsonStore.ts';
import {
  evaluateSlLimitEntry,
  evaluateSingleShotEntry0920V32,
} from '../server/newsIntradayEngine.ts';
import { parseIstDateTimeToUtcMs } from '../server/newsDeskConfig.ts';
import {
  clearNewsStoreV3ForTest,
  getCallByIdV3,
  upsertNewsCallV3,
} from '../server/newsCallsStore.ts';
import { runNewsTickV3 } from '../server/newsScheduler.ts';
import {
  computeBuybackDualExitVerdict,
  getBuybackVerdict,
} from '../src/events/engine.ts';
import {
  canAttemptSourceRequest,
  computeRetryBackoffMs,
  getSourceHealthSnapshot,
  isCriticalNewsLockWindowIst,
  recordSourceFailure,
  recordSourceSuccess,
  resetSourceHealthForTest,
} from '../server/sourceHealthTracker.ts';
import {
  evaluateNoticeToMeetingTrade,
  type DailyOhlcBar,
} from '../server/noticeToMeetingEngine.ts';
import {
  isAllowedOwnerOrigin,
  mountAuthGate,
  verifyOwnerCronSecretRequest,
} from '../server/authGate.ts';
import {
  fetchNseJson,
  getNseSessionCookie,
  isNseAkamaiBlocked,
  resetNseSessionForTest,
} from '../server/nseSession.ts';
import type { NewsIntradayCall } from '../src/types.ts';

function makePendingBuyCall(overrides: Partial<NewsIntradayCall> = {}): NewsIntradayCall {
  return {
    id: overrides.id ?? '2026-07-06_RELIANCE',
    tradeDate: overrides.tradeDate ?? '2026-07-06',
    symbol: overrides.symbol ?? 'RELIANCE',
    companyName: 'Reliance Industries',
    exchange: 'NSE',
    side: overrides.side ?? 'BUY',
    category: 'ORDER_WIN',
    newsTitle: 'Reliance order win',
    newsSource: 'NSE Filing',
    newsTime: '2026-07-06T02:00:00.000Z',
    filterTime: '2026-07-06T03:50:00.000Z',
    score: 8.3,
    scoreBreakdown: { freshness: 2.2, surprise: 2.3, earningsImpact: 2.6, sectorTailwind: 1.2, total: 8.3 },
    impactTag: 'IMPACT_LEFT',
    entry: 1000,
    entryMin: 1000,
    entryMax: 1004,
    sl: 990,
    target: 1020,
    risk: 10,
    rr: 2.0,
    atr14: 20,
    prevClose: 998,
    dailyTurnoverCr: 500,
    tag: 'LIQUID',
    qtyMultiplier: 1,
    status: 'PENDING',
    rank: 1,
    rankScore: 85,
    source: 'MORNING',
    storyHash: 'hash_rel',
    createdAt: '2026-07-06T03:50:00.000Z',
    expiresAt: '2026-10-04T03:50:00.000Z',
    updatedAt: '2026-07-06T03:50:00.000Z',
    ...overrides,
  };
}

test('1. safeJsonStore serializes concurrent atomic writes with zero leftover temp files and safe corruption fallback', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-safe-json-'));
  try {
    const file = path.join(dir, 'ledger.json');
    // Missing and malformed JSON read fallbacks
    assert.deepEqual(readJsonSafe(file, { ok: false }), { ok: false });
    fs.writeFileSync(file, '{ broken json !!!', 'utf8');
    assert.deepEqual(readJsonSafe(file, { recovered: true }), { recovered: true });

    // Concurrent queued writes
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        writeJsonAtomic(file, { seq: i + 1, items: Array(20).fill(`item_${i}`) })
      )
    );
    const readBack = readJsonSafe<{ seq: number; items: string[] } | null>(file, null);
    assert.ok(readBack);
    assert.equal(readBack.seq, 12);
    assert.equal(readBack.items.length, 20);

    // Sync atomic write also cleans up temp files
    writeJsonAtomicSync(file, { seq: 99, items: ['sync'] });
    assert.equal(readJsonSafe<{ seq: number }>(file, { seq: 0 }).seq, 99);
    const filesLeft = fs.readdirSync(dir);
    assert.deepEqual(filesLeft, ['ledger.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2. News Desk v3.3 SL-Limit Gap & Slippage Guard (BUY/SELL) + 16:05 Audit MISSED_GAP_PAST_LIMIT', async () => {
  // Pure BUY checks
  assert.deepEqual(
    evaluateSlLimitEntry({
      side: 'BUY',
      candleOpen: 1005.5,
      candleHigh: 1012,
      candleLow: 1004,
      triggerPrice: 1000,
      limitPrice: 1004,
    }),
    { status: 'MISSED_GAP_PAST_LIMIT', fillPrice: null }
  );
  assert.deepEqual(
    evaluateSlLimitEntry({
      side: 'BUY',
      candleOpen: 996,
      candleHigh: 999.5,
      candleLow: 995,
      triggerPrice: 1000,
      limitPrice: 1004,
    }),
    { status: 'NOT_TRIGGERED', fillPrice: null }
  );
  assert.deepEqual(
    evaluateSlLimitEntry({
      side: 'BUY',
      candleOpen: 998,
      candleHigh: 1006,
      candleLow: 997,
      triggerPrice: 1000,
      limitPrice: 1004,
    }),
    { status: 'FILLED', fillPrice: 1001 }
  );
  assert.deepEqual(
    evaluateSlLimitEntry({
      side: 'BUY',
      candleOpen: 1003.5,
      candleHigh: 1008,
      candleLow: 1002,
      triggerPrice: 1000,
      limitPrice: 1004,
    }),
    { status: 'FILLED', fillPrice: 1004 }
  );

  // Pure SELL checks
  assert.deepEqual(
    evaluateSlLimitEntry({
      side: 'SELL',
      candleOpen: 994,
      candleHigh: 996,
      candleLow: 988,
      triggerPrice: 1000,
      limitPrice: 996,
    }),
    { status: 'MISSED_GAP_PAST_LIMIT', fillPrice: null }
  );
  assert.deepEqual(
    evaluateSlLimitEntry({
      side: 'SELL',
      candleOpen: 1002,
      candleHigh: 1004,
      candleLow: 994,
      triggerPrice: 1000,
      limitPrice: 996,
    }),
    { status: 'FILLED', fillPrice: 999 }
  );

  // Integration in evaluateSingleShotEntry0920V32
  const tradeDate = '2026-07-06';
  const call = makePendingBuyCall({ tradeDate });
  const gapRes = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 25),
    interval5mBars: [
      {
        startUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 20),
        open: 1006, // gaps strictly above limit 1004!
        high: 1012,
        low: 1003,
        close: 1010,
      },
    ],
    ltp: 1010,
  });
  assert.equal(gapRes.status, 'MISSED_GAP_PAST_LIMIT');

  // 16:05 AUDIT reconciles stale PENDING call whose 09:20 candle gapped past limit into MISSED_GAP_PAST_LIMIT
  clearNewsStoreV3ForTest();
  upsertNewsCallV3(call);
  const auditRes = await runNewsTickV3({
    mode: 'AUDIT',
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 16, 5),
    injected5mBars: {
      RELIANCE: [
        {
          startUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 20),
          open: 1005.5,
          high: 1011,
          low: 1004.5,
          close: 1008,
        },
      ],
    },
    injectedQuotes: { RELIANCE: { symbol: 'RELIANCE', ltp: 1008 } },
  });
  assert.equal(auditRes.summary.auditClosed, 1);
  assert.equal(getCallByIdV3(call.id)?.status, 'MISSED_GAP_PAST_LIMIT');
});

test('3. Events Buyback Acceptance Ratio Dual-Exit Verdict enforces -8% post-drop + 0.35% cost & retail cap guard', () => {
  // High AR (55%) & +30% premium -> HOLD_FOR_FULL_TENDER_BUYBACK
  // EV = 0.55*30 + 0.45*(-8) - 0.35 = 16.5 - 3.6 - 0.35 = +12.55%
  const highAr = getBuybackVerdict({
    entryPrice: 1000,
    offerPrice: 1300,
    estimatedAcceptanceRatio: 0.55,
    expectedPostDropPct: -0.08,
    retailCapRs: 180000,
  });
  assert.equal(highAr.action, 'HOLD_FOR_FULL_TENDER_BUYBACK');
  assert.equal(highAr.netExpectedReturnPct, 12.55);

  // Low AR (20%) & +18% premium -> EV = 0.2*18 + 0.8*(-8) - 0.35 = 3.6 - 6.4 - 0.35 = -3.15% < 6% -> BOOK_PROFIT_AT_T_MINUS_1
  const lowAr = getBuybackVerdict({
    entryPrice: 1000,
    offerPrice: 1180,
    estimatedAcceptanceRatio: 0.20,
    expectedPostDropPct: -0.08,
    retailCapRs: 150000,
  });
  assert.equal(lowAr.action, 'BOOK_PROFIT_AT_T_MINUS_1');
  assert.equal(lowAr.netExpectedReturnPct, -3.15);

  // Remaining premium < 18% -> BOOK_PROFIT_AT_T_MINUS_1 even with high AR
  const lowPrem = getBuybackVerdict({
    entryPrice: 1000,
    offerPrice: 1150,
    estimatedAcceptanceRatio: 0.65,
    retailCapRs: 150000,
  });
  assert.equal(lowPrem.action, 'BOOK_PROFIT_AT_T_MINUS_1');

  // Retail cap > ₹2,00,000 -> BOOK_PROFIT_AT_T_MINUS_1
  const aboveCap = getBuybackVerdict({
    entryPrice: 1000,
    offerPrice: 1400,
    estimatedAcceptanceRatio: 0.70,
    retailCapRs: 225000,
  });
  assert.equal(aboveCap.action, 'BOOK_PROFIT_AT_T_MINUS_1');

  // Dual exit helper alignment check
  const dual = computeBuybackDualExitVerdict({
    currentPrice: 1000,
    buybackPrice: 1300,
    estAcceptanceRatio: 55,
  });
  assert.equal(dual.mode, 'HOLD_FOR_FULL_TENDER');
  assert.equal(dual.remainingPremiumPct, 30);
});

test('4. sourceHealthTracker isolates Yahoo/NSE/BSE health and fast-fails throttled feeds in 09:15-09:25 IST lock window', () => {
  resetSourceHealthForTest();

  const lockUtc = parseIstDateTimeToUtcMs('2026-07-06', 9, 20, 5); // Monday 09:20:05 IST
  assert.equal(isCriticalNewsLockWindowIst(lockUtc), true);
  assert.equal(computeRetryBackoffMs(0, 429, lockUtc), 0);

  // Single 403/429 on NSE during 09:15-09:25 IST opens NSE circuit immediately without affecting Yahoo/BSE
  assert.equal(canAttemptSourceRequest('nse', lockUtc), true);
  recordSourceFailure('nse', 403, 'Akamai WAF 403', 120, lockUtc);

  assert.equal(canAttemptSourceRequest('nse', lockUtc + 5000), false);
  assert.equal(canAttemptSourceRequest('yahoo', lockUtc + 5000), true);
  assert.equal(canAttemptSourceRequest('bse', lockUtc + 5000), true);

  const snap = getSourceHealthSnapshot(lockUtc + 5000);
  assert.equal(snap.sources.nse.circuitState, 'OPEN');
  assert.equal(snap.sources.nse.rateLimitCount, 1);
  assert.equal(snap.sources.yahoo.circuitState, 'CLOSED');

  // After cooldown -> transitions OPEN -> HALF_OPEN -> CLOSED on success
  const afterCooldown = lockUtc + 65_000;
  assert.equal(canAttemptSourceRequest('nse', afterCooldown), true);
  assert.equal(getSourceHealthSnapshot(afterCooldown).sources.nse.circuitState, 'HALF_OPEN');
  recordSourceSuccess('nse', 200, 95, afterCooldown + 100);
  assert.equal(getSourceHealthSnapshot(afterCooldown + 100).sources.nse.circuitState, 'CLOSED');
});

test('5. Notice-to-Meeting Holiday & After-Hours Guard anchors weekends/holidays to last completed session and same-day post-close to liveLtp', () => {
  const bars: DailyOhlcBar[] = [
    { date: '2026-01-23', open: 980, high: 1005, low: 975, close: 1000 }, // Friday before Republic Day (Mon 2026-01-26)
    { date: '2026-01-26', open: 999, high: 999, low: 999, close: 999 }, // Spurious holiday bar MUST be ignored
  ];

  // Republic Day NSE holiday notice -> anchors strictly to Friday 2026-01-23 close (1000), ignoring holiday bar 999 & intradayNoticePrice
  const holidayRes = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-01-26',
    noticeTimeLabel: '02:00 PM IST',
    intradayNoticePrice: 995,
    meetingDate: '2026-01-30',
    todayIst: '2026-01-26',
    istMinutesOfDay: 16 * 60,
    bars,
  });
  assert.equal(holidayRes.noticePrice, 1000);
  assert.equal(holidayRes.noticePriceSource, 'PREV_CLOSE');
  assert.equal(holidayRes.entryDate, '2026-01-27');

  // Weekend Sunday notice (2026-12-13) -> anchors to Friday 2026-12-11 close (950)
  const weekendBars: DailyOhlcBar[] = [
    { date: '2026-12-11', open: 940, high: 955, low: 935, close: 950 },
  ];
  const weekendRes = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-13',
    noticeTimeLabel: '09:49 PM IST',
    meetingDate: '2026-12-18',
    todayIst: '2026-12-14',
    istMinutesOfDay: 8 * 60,
    bars: weekendBars,
  });
  assert.equal(weekendRes.noticePrice, 950);
  assert.equal(weekendRes.noticePriceSource, 'PREV_CLOSE');
  assert.equal(weekendRes.entryDate, '2026-12-14');

  // Same-day after-hours (16:00 IST on 2026-12-14) when Yahoo daily candle hasn't settled yet -> anchors to liveLtp (1025), NOT Friday's 950!
  const afterHoursRes = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-14',
    noticeTimeLabel: '04:00 PM IST',
    meetingDate: '2026-12-18',
    todayIst: '2026-12-14',
    istMinutesOfDay: 16 * 60,
    bars: weekendBars,
    liveLtp: 1025,
  });
  assert.equal(afterHoursRes.noticePrice, 1025);
  assert.equal(afterHoursRes.noticeClose, 1025);
  assert.equal(afterHoursRes.noticePriceSource, 'NOTICE_CLOSE');
});

test('6. Auth Cookie (SameSite=Lax + HttpOnly) & strict /api/owner/* CORS whitelist cover Web PWA and Capacitor Android APK', async () => {
  assert.equal(isAllowedOwnerOrigin('https://localhost', 'localhost'), true);
  assert.equal(isAllowedOwnerOrigin('http://localhost', 'localhost'), true);
  assert.equal(isAllowedOwnerOrigin('capacitor://localhost', 'localhost'), true);
  assert.equal(isAllowedOwnerOrigin('https://myapp.run.app', 'myapp.run.app'), true);
  assert.equal(
    isAllowedOwnerOrigin('https://pwa.example.com', 'myapp.run.app', 'https://pwa.example.com'),
    true
  );
  assert.equal(isAllowedOwnerOrigin('https://evil-attacker.com', 'myapp.run.app', ''), false);

  const prevOwnerPwd = process.env.APP_ACCESS_PASSWORD;
  process.env.APP_ACCESS_PASSWORD = 'OwnerTestPassword123!';
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const hostHeader = String(req.headers.host || '');
    const isOwnerRoute =
      req.path.startsWith('/api/owner/') || req.path === '/api/auth/change-password';
    const originAllowed = origin ? isAllowedOwnerOrigin(origin, hostHeader) : true;
    if (isOwnerRoute && origin && !originAllowed) {
      res.status(403).json({ error: 'CORS origin not allowed for owner endpoint.' });
      return;
    }
    if (origin && originAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    next();
  });
  mountAuthGate(app);

  const server = app.listen(0);
  try {
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    // Login sets HttpOnly + SameSite=Lax cookie
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: process.env.APP_ACCESS_PASSWORD }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie') || '';
    assert.match(setCookie, /hd_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);

    const cookiePair = setCookie.split(';')[0];

    // Disallowed evil origin on POST /api/owner/settings -> 403 without ACAO
    const evilPost = await fetch(`${base}/api/owner/settings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-attacker.com',
        Cookie: cookiePair,
      },
      body: JSON.stringify({ lockEnabled: false }),
    });
    assert.equal(evilPost.status, 403);
    assert.equal(evilPost.headers.get('access-control-allow-origin'), null);

    // Allowed Capacitor origin echoes exact ACAO + credentials
    const capSettings = await fetch(`${base}/api/owner/settings`, {
      method: 'GET',
      headers: {
        Origin: 'capacitor://localhost',
        Cookie: cookiePair,
      },
    });
    assert.equal(capSettings.status, 200);
    assert.equal(capSettings.headers.get('access-control-allow-origin'), 'capacitor://localhost');
    assert.equal(capSettings.headers.get('access-control-allow-credentials'), 'true');
  } finally {
    server.close();
    if (prevOwnerPwd === undefined) {
      delete process.env.APP_ACCESS_PASSWORD;
    } else {
      process.env.APP_ACCESS_PASSWORD = prevOwnerPwd;
    }
  }
});

test('8. nseSession ignores AKA_A2 cookie on HTTP 403, cools down across callers, and stops /api/* cascade', async () => {
  resetSourceHealthForTest();
  resetNseSessionForTest();
  const prevFetch = globalThis.fetch;
  const requestedUrls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    requestedUrls.push(url);
    return new Response('Access Denied', {
      status: 403,
      headers: {
        'Set-Cookie': 'AKA_A2=A; path=/; domain=nseindia.in; secure; HttpOnly',
      },
    });
  }) as typeof fetch;

  try {
    // Even though Akamai sent AKA_A2=A on HTTP 403, cookie MUST be rejected and /api/* MUST NOT fire
    const [r1, r2, cookie] = await Promise.all([
      fetchNseJson('https://www.nseindia.com/api/reportASM?index=longterm'),
      fetchNseJson('https://www.nseindia.com/api/corporate-board-meetings?index=equities'),
      getNseSessionCookie(),
    ]);
    assert.equal(r1, null);
    assert.equal(r2, null);
    assert.equal(cookie, '');
    assert.equal(isNseAkamaiBlocked(), true);
    // Single-flight deduplication means homepage was hit at most ONCE and /api/* ZERO times
    assert.equal(requestedUrls.length, 1);
    assert.equal(requestedUrls[0], 'https://www.nseindia.com/');

    // Subsequent calls during Akamai cooldown short-circuit with zero additional network requests
    const r3 = await fetchNseJson('https://www.nseindia.com/api/allIndices');
    assert.equal(r3, null);
    assert.equal(requestedUrls.length, 1);
  } finally {
    globalThis.fetch = prevFetch;
    resetNseSessionForTest();
    resetSourceHealthForTest();
  }
});

test('9. verifyOwnerCronSecretRequest enforces env CRON_SECRET timing-safely and never leaks secret', () => {
  const prevCron = process.env.CRON_SECRET;
  try {
    process.env.CRON_SECRET = 'audit-cron-secret-test-123456';
    assert.equal(verifyOwnerCronSecretRequest('audit-cron-secret-test-123456').ok, true);

    const missing = verifyOwnerCronSecretRequest(undefined);
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.status, 401);

    const wrong = verifyOwnerCronSecretRequest('wrong-secret');
    assert.equal(wrong.ok, false);
    if (!wrong.ok) {
      assert.equal(wrong.status, 401);
      assert.ok(!wrong.error.includes('audit-cron-secret-test-123456'));
    }

    delete process.env.CRON_SECRET;
    const unsetRes = verifyOwnerCronSecretRequest('anything');
    if (!unsetRes.ok) {
      assert.ok(unsetRes.status === 503 || unsetRes.status === 401);
    }
  } finally {
    if (prevCron === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = prevCron;
    }
  }
});

