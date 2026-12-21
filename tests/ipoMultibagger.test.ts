import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyIpoIssueType,
  evaluateIpoMultibaggerCandidate,
  type IpoDailyBar,
  type IpoFundamentalMetrics,
  type RawIpoListingMeta,
} from '../server/ipoMultibaggerEngine';

function makeMeta(overrides: Partial<RawIpoListingMeta> = {}): RawIpoListingMeta {
  return {
    symbol: 'TESTIPO',
    companyName: 'Test Precision Ltd',
    exchange: 'NSE',
    listingDate: '2026-01-15',
    issuePrice: 100,
    freshPct: 70,
    ofsPct: 30,
    issueType: 'Fresh + OFS',
    ...overrides,
  };
}

function makeBars(count: number, startClose = 110, endClose = 115): IpoDailyBar[] {
  const bars: IpoDailyBar[] = [];
  const startMs = Date.parse('2026-01-15T00:00:00Z');
  for (let i = 0; i < count; i++) {
    const ratio = count > 1 ? i / (count - 1) : 0;
    const close = startClose + (endClose - startClose) * ratio;
    const iso = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
    bars.push({
      iso,
      close,
      high: close * 1.02,
      low: close * 0.98,
    });
  }
  return bars;
}

const GOOD_FUNDAMENTALS: IpoFundamentalMetrics = {
  marketCapCr: 2500,
  cfoToPat: 1.12,
  peRatio: 24.5,
  rocePct: 22.0,
  roePct: 19.5,
  debtToEquity: 0.18,
};

const EMPTY_FUNDAMENTALS: IpoFundamentalMetrics = {
  marketCapCr: null,
  cfoToPat: null,
  peRatio: null,
  rocePct: null,
  roePct: null,
  debtToEquity: null,
};

test('classifyIpoIssueType distinguishes Pure OFS, Fresh Issue, and Fresh + OFS accurately', () => {
  assert.equal(classifyIpoIssueType(0, 100), 'Pure OFS');
  assert.equal(classifyIpoIssueType(0.2, 99.8), 'Pure OFS');
  assert.equal(classifyIpoIssueType(100, 0), 'Fresh Issue');
  assert.equal(classifyIpoIssueType(65, 35), 'Fresh + OFS');
});

test('Rule 1: WAIT 90 DAYS blocks young IPOs (< 90 calendar or < 90 trading days) even with strong fundamentals', () => {
  const youngByCalendar = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-10-15' }),
      bars: makeBars(45, 110, 125),
      currentPrice: 125,
      fundamentals: GOOD_FUNDAMENTALS,
    },
    '2026-12-18'
  );

  assert.equal(youngByCalendar.ipoBadge, 'WAIT 90 DAYS');
  assert.equal(youngByCalendar.isCandidate, false);
  assert.equal(youngByCalendar.sqglpStatus, 'Pending (Wait 90D)');

  // Even if >= 90 calendar days, < 90 trading days must stay WAIT 90 DAYS
  const youngByTradingDays = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-08-01' }),
      bars: makeBars(89, 110, 120),
      currentPrice: 120,
      fundamentals: GOOD_FUNDAMENTALS,
    },
    '2026-12-18'
  );

  assert.equal(youngByTradingDays.ipoBadge, 'WAIT 90 DAYS');
  assert.equal(youngByTradingDays.isCandidate, false);
});

test('Rule 1: 90-Day Return vs D1 Close classifies IPO STABILIZED (PASS), BIG FAILURE RISK, and BELOW -5% BASE', () => {
  // >= -5% -> IPO STABILIZED (PASS)
  const barsPass = makeBars(95, 100, 100);
  barsPass[0] = { iso: '2026-01-15', close: 100, high: 102, low: 98 };
  barsPass[89] = { iso: '2026-05-25', close: 96, high: 98, low: 94 }; // -4.0% vs D1 close
  const stabilized = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-01-15' }),
      bars: barsPass,
      currentPrice: 99,
      fundamentals: GOOD_FUNDAMENTALS,
    },
    '2026-12-18'
  );
  assert.equal(stabilized.ipoBadge, 'IPO STABILIZED (PASS)');
  assert.equal(stabilized.return90dVsD1ClosePct, -4.0);

  // <= -14% -> BIG FAILURE RISK
  const barsFail = makeBars(95, 100, 82);
  barsFail[0] = { iso: '2026-01-15', close: 100, high: 102, low: 98 };
  barsFail[89] = { iso: '2026-05-25', close: 85, high: 88, low: 84 }; // -15.0% vs D1 close
  const failureRisk = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-01-15' }),
      bars: barsFail,
      currentPrice: 82,
      fundamentals: GOOD_FUNDAMENTALS,
    },
    '2026-12-18'
  );
  assert.equal(failureRisk.ipoBadge, 'BIG FAILURE RISK');
  assert.equal(failureRisk.isCandidate, false);
  assert.equal(failureRisk.sqglpStatus, 'Failed 90D Guard');

  // Between -14% and -5% -> BELOW -5% BASE (not passed)
  const barsWeak = makeBars(95, 100, 91);
  barsWeak[0] = { iso: '2026-01-15', close: 100, high: 102, low: 98 };
  barsWeak[89] = { iso: '2026-05-25', close: 90, high: 92, low: 89 }; // -10.0% vs D1 close
  const weakBase = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-01-15' }),
      bars: barsWeak,
      currentPrice: 91,
      fundamentals: GOOD_FUNDAMENTALS,
    },
    '2026-12-18'
  );
  assert.equal(weakBase.ipoBadge, 'BELOW -5% BASE');
  assert.equal(weakBase.isCandidate, false);
});

test('Rule 2: Hype Trap Risk triggers on D1 >= +40% OR (D1 >= +15% AND Pure OFS)', () => {
  // D1 = +42% on Fresh Issue -> Hype Trap
  const spike40 = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ issuePrice: 100, issueType: 'Fresh Issue', freshPct: 100, ofsPct: 0 }),
      bars: makeBars(30, 142, 140),
      currentPrice: 140,
      fundamentals: EMPTY_FUNDAMENTALS,
    },
    '2026-03-01'
  );
  assert.equal(spike40.hypeTrapRisk, true);
  assert.match(spike40.hypeTrapReason ?? '', /listing spike/i);

  // D1 = +16% on Pure OFS -> Hype Trap
  const pureOfsTrap = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ issuePrice: 100, issueType: 'Pure OFS', freshPct: 0, ofsPct: 100 }),
      bars: makeBars(30, 116, 118),
      currentPrice: 118,
      fundamentals: EMPTY_FUNDAMENTALS,
    },
    '2026-03-01'
  );
  assert.equal(pureOfsTrap.hypeTrapRisk, true);
  assert.match(pureOfsTrap.hypeTrapReason ?? '', /Pure OFS/i);

  // D1 = +20% on Fresh + OFS -> NOT a Hype Trap
  const normalMix = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ issuePrice: 100, issueType: 'Fresh + OFS', freshPct: 60, ofsPct: 40 }),
      bars: makeBars(30, 120, 122),
      currentPrice: 122,
      fundamentals: EMPTY_FUNDAMENTALS,
    },
    '2026-03-01'
  );
  assert.equal(normalMix.hypeTrapRisk, false);
});

test('Rule 3: SQGLP Quality Gate requires all 4 thresholds after 90D stabilization', () => {
  const bars = makeBars(110, 105, 118);

  const passAll = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-01-15' }),
      bars,
      currentPrice: 118,
      fundamentals: GOOD_FUNDAMENTALS,
    },
    '2026-12-18'
  );
  assert.equal(passAll.ipoBadge, 'IPO STABILIZED (PASS)');
  assert.equal(passAll.isCandidate, true);
  assert.equal(passAll.sqglpStatus, 'SQGLP PASS (4/4)');
  assert.equal(passAll.sqglpPassedCount, 4);

  const failLowCfo = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-01-15' }),
      bars,
      currentPrice: 118,
      fundamentals: { ...GOOD_FUNDAMENTALS, cfoToPat: 0.72 },
    },
    '2026-12-18'
  );
  assert.equal(failLowCfo.isCandidate, false);
  assert.match(failLowCfo.sqglpStatus, /Miss: CFO \/ PAT/);

  const failHighPe = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-01-15' }),
      bars,
      currentPrice: 118,
      fundamentals: { ...GOOD_FUNDAMENTALS, peRatio: 38.5 },
    },
    '2026-12-18'
  );
  assert.equal(failHighPe.isCandidate, false);
  assert.match(failHighPe.sqglpStatus, /Miss: Live P\/E/);

  const failLowRoce = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-01-15' }),
      bars,
      currentPrice: 118,
      fundamentals: { ...GOOD_FUNDAMENTALS, rocePct: 12.0 },
    },
    '2026-12-18'
  );
  assert.equal(failLowRoce.isCandidate, false);
  assert.match(failLowRoce.sqglpStatus, /Miss: ROCE \/ ROE/);

  const failHighDebt = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-01-15' }),
      bars,
      currentPrice: 118,
      fundamentals: { ...GOOD_FUNDAMENTALS, debtToEquity: 0.65 },
    },
    '2026-12-18'
  );
  assert.equal(failHighDebt.isCandidate, false);
  assert.match(failHighDebt.sqglpStatus, /Miss: Debt \/ Equity/);
});

test('Rule 4: Already-Run Flag warns when stock rallies sharply without base consolidation', () => {
  const bars = makeBars(110, 100, 130);
  // Sharp vertical run over last 20 sessions: from 130 -> 225 (+73% above recent low, +90%+ vs D1/90D)
  for (let i = 90; i < bars.length; i++) {
    const step = i - 89;
    const close = 130 + step * 5;
    bars[i] = {
      ...bars[i],
      close,
      high: close * 1.02,
      low: close * 0.98,
    };
  }
  const latestClose = bars[bars.length - 1].close;

  const res = evaluateIpoMultibaggerCandidate(
    {
      meta: makeMeta({ listingDate: '2026-01-15' }),
      bars,
      currentPrice: latestClose,
      fundamentals: GOOD_FUNDAMENTALS,
    },
    '2026-12-18'
  );

  assert.equal(res.alreadyRunFlag, true);
  assert.match(res.alreadyRunReason ?? '', /Already Run/i);
});
