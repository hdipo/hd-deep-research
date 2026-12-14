import assert from 'node:assert/strict';
import type { LockedDeskSummary, LockedSystemCall } from '../src/types.ts';
import { DEFAULT_LOCKED_CALLS_CONFIG } from '../server/lockedCallsConfig.ts';
import {
  buildRiskPointsV2,
  buildSelectionReasonV2,
  computeEnteredLivePnlV2,
  computeEntryBadgeV2,
  computeFairValueComparisonV2,
  computeNextReviewDateV2,
  computeQtyGuideV2,
  DATA_NOT_AVAILABLE,
  formatFundamentalsGridV2,
  formatMarketLineV2,
  formatMarketSessionLabelV2,
  formatRiskRewardWithBaseV2,
  formatTargetLogicV2,
  formatTrackRecordSummaryV2,
  isReportV2ServerEnabled,
  isReportV2UiEnabled,
  REPORT_V2_DISCLAIMER,
  resolveEffectiveHealthLabelV2,
} from '../src/utils/longReportV2.ts';

function makeLongCall(overrides: Partial<LockedSystemCall> = {}): LockedSystemCall {
  return {
    id: 'lock_long_term_NSE_INFY_1700000000000',
    section: 'long_term',
    market: 'NSE',
    symbol: 'INFY',
    companyName: 'Infosys Ltd',
    exchange: 'NSE',
    sector: 'IT Services',
    currency: '₹',
    calledAt: '2026-11-15T04:00:00.000Z',
    callDateLabel: '15 NOV 2026',
    expiryAt: '',
    callExpiryLabel: '',
    expiryDays: 0,
    holdingWindow: 'Long Term (1Y+)',
    entryPriceRef: 1500,
    entryMin: 1480,
    entryMax: 1520,
    stopLoss: 1350,
    target1: 1725,
    target2: 1950,
    riskReward: '1 : 3.0',
    slLogic: 'Below 200 DMA support',
    targetLogic: 'Measured breakout resistance',
    expiryLogic: '',
    hdRating: 8.6,
    accuracyScore: 88,
    passCount: 8,
    totalChecks: 8,
    setupType: 'A+ Compounder (1Y+)',
    entryRule: 'Buy in 1480-1520',
    exitRule: 'SL 1350 / T2 1950',
    rationale: 'Infosys Ltd passed 8/8 checks',
    parameters: [],
    sources: [],
    status: 'ACTIVE',
    isClosed: false,
    currentPrice: 1500,
    dayChangePct: 0.6,
    liveReturnPct: 0,
    highestPriceSinceCall: 1510,
    lowestPriceSinceCall: 1490,
    daysHeld: 10,
    lastCheckedAt: '2026-12-01T10:30:00.000Z',
    retentionUntil: '2027-11-15T04:00:00.000Z',
    reportMetaV2: {
      fairValue: 1700,
      ema200: 1363.64,
      ema200SlopePct: 1.8,
      ret3Y: 48.5,
      ret1Y: 18.2,
      ret3M: 9.4,
      fundamentals: {
        roePct: 31.2,
        trailingPe: 24.5,
        debtToEquityRatio: 0.08,
        revenueGrowthPct: 9.8,
        profitMarginPct: 16.4,
        marketCapCr: 625000,
      },
    },
    ...overrides,
  };
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running PART 7 Long Report/Card Display tests...');

test('7.1: Feature flags default ON (explicit false disables) & central config numbers exist', () => {
  assert.equal(isReportV2ServerEnabled(undefined, {}), true);
  assert.equal(isReportV2ServerEnabled(undefined, { REPORT_V2_ENABLED: 'false' }), false);
  assert.equal(isReportV2ServerEnabled(undefined, { REPORT_V2_ENABLED: 'true' }), true);
  assert.equal(isReportV2UiEnabled(undefined), true);
  assert.equal(isReportV2UiEnabled(false), false);
  assert.equal(DEFAULT_LOCKED_CALLS_CONFIG.REPORT_V2_CHASE_LIMIT_PCT_ABOVE_MAX, 2.0);
  assert.equal(DEFAULT_LOCKED_CALLS_CONFIG.REPORT_V2_QTY_DEFAULT_CAPITAL_INR, 100000);
  assert.equal(DEFAULT_LOCKED_CALLS_CONFIG.REPORT_V2_QTY_DEFAULT_RISK_PCT, 1.0);
});

test('7.2: Entry badge maps ENTRY ZONE, ENTRY MISSED (> chase limit), and ENTERED (Bought)', () => {
  const inZone = computeEntryBadgeV2({
    currentPrice: 1500,
    entryMin: 1480,
    entryMax: 1520,
    isEntered: false,
  });
  assert.equal(inZone.label, 'ENTRY ZONE');

  // Chase limit = 1520 * 1.02 = 1550.40 => 1560 is ENTRY MISSED
  const missed = computeEntryBadgeV2({
    currentPrice: 1560,
    entryMin: 1480,
    entryMax: 1520,
    isEntered: false,
  });
  assert.equal(missed.label, 'ENTRY MISSED');

  // Once Bought is pressed, badge becomes ENTERED regardless of current price
  const entered = computeEntryBadgeV2({
    currentPrice: 1560,
    entryMin: 1480,
    entryMax: 1520,
    isEntered: true,
  });
  assert.equal(entered.label, 'ENTERED');
});

test('7.3: Live P&L shows ONLY when ENTERED, from actual entry price, with base label', () => {
  const notEntered = computeEnteredLivePnlV2({
    isEntered: false,
    actualEntryPrice: 1500,
    currentPrice: 1620,
  });
  assert.equal(notEntered.visible, false);
  assert.equal(notEntered.pnlPct, null);

  const entered = computeEnteredLivePnlV2({
    isEntered: true,
    actualEntryPrice: 1495,
    currentPrice: 1644.5,
  });
  assert.equal(entered.visible, true);
  assert.equal(entered.pnlPct, 10);
  assert.equal(entered.formattedPct, '+10.00%');
  assert.match(entered.baseLabel, /Base: Asli Entry ₹1,495/);
});

test('7.4: Fair Value comparison ("FV se X% upar/neeche"), Technical Targets note, and R:R with base price', () => {
  const cheaper = computeFairValueComparisonV2(1500, 1700);
  assert.equal(cheaper.available, true);
  assert.equal(cheaper.label, 'FV se 11.8% neeche');
  assert.equal(cheaper.keematWord, 'sasta');

  const pricier = computeFairValueComparisonV2(1870, 1700);
  assert.equal(pricier.available, true);
  assert.equal(pricier.label, 'FV se 10.0% upar');
  assert.equal(pricier.keematWord, 'mehenga');

  const missingFv = computeFairValueComparisonV2(1500, null);
  assert.equal(missingFv.available, false);
  assert.equal(missingFv.label, DATA_NOT_AVAILABLE);

  const targetText = formatTargetLogicV2('Measured breakout resistance');
  assert.match(targetText, /targets technical hain/i);

  const rrText = formatRiskRewardWithBaseV2('1 : 3.0', 1500);
  assert.equal(rrText, 'R:R 1 : 3.0 (Base ₹1,500)');
});

test('7.5: Selection Reason matches exact PART 7 Hinglish template with real numbers & DATA NOT AVAILABLE fallback', () => {
  const call = makeLongCall();
  const reason = buildSelectionReasonV2(call);
  assert.match(reason, /^Kyu chuna: Infosys Ltd ne 8\/8 checks pass kiye \(HD 8\.6\/10\)\./);
  assert.match(reason, /Trend: price rising 200 DMA ke upar \(10\.0% upar\)\./);
  assert.match(reason, /3 saal \+48\.5%\./);
  assert.match(reason, /Keemat: Fair value ~Rs 1,700, abhi Rs 1,500 \(11\.8% sasta\)\./);
  assert.match(reason, /Risk: Entry Rs 1,480-1,520, SL Rs 1,350 \(10\.0% neeche\)\./);

  // Missing optional metadata MUST show DATA NOT AVAILABLE (zero mock numbers!)
  const bareCall = makeLongCall({ reportMetaV2: undefined, rationale: 'Passed checks' });
  const bareReason = buildSelectionReasonV2(bareCall);
  assert.match(bareReason, /200 DMA DATA NOT AVAILABLE/);
  assert.match(bareReason, /3 saal DATA NOT AVAILABLE/);
  assert.match(bareReason, /Fair value DATA NOT AVAILABLE/);
});

test('7.6: End sections — 2-3 risk points, Qty guide (capital x risk% / SL distance), Health, Next review, Fundamentals, Track record, Disclaimer', () => {
  const call = makeLongCall();
  const fvComp = computeFairValueComparisonV2(call.currentPrice, call.reportMetaV2?.fairValue);
  const risks = buildRiskPointsV2({ call, fvComp, benchRet1M: -2.3 });
  assert.ok(risks.length >= 2 && risks.length <= 3);

  // Qty Guide: 100,000 * 1% = 1,000 risk; SL distance = 1500 - 1350 = 150 => floor(1000 / 150) = 6
  const qty = computeQtyGuideV2({
    capitalInr: 100000,
    riskPct: 1.0,
    entryPrice: 1500,
    stopLoss: 1350,
  });
  assert.equal(qty.available, true);
  assert.equal(qty.qty, 6);
  assert.equal(qty.riskAmountInr, 1000);
  assert.equal(qty.slDistance, 150);

  const health = resolveEffectiveHealthLabelV2(call);
  assert.equal(health.label, 'HOLD');

  const nextRev = computeNextReviewDateV2(call);
  assert.notEqual(nextRev, DATA_NOT_AVAILABLE);

  const fundGrid = formatFundamentalsGridV2(call.reportMetaV2?.fundamentals);
  assert.equal(fundGrid.find((x) => x.label === 'ROE')?.value, '31.2%');
  assert.equal(fundGrid.find((x) => x.label === 'Market Cap')?.value, '₹6,25,000 Cr');

  const missingGrid = formatFundamentalsGridV2(undefined);
  assert.ok(missingGrid.every((x) => x.value === DATA_NOT_AVAILABLE));

  const mockSummary: LockedDeskSummary = {
    liveCount: 3,
    closedCount: 5,
    winsCount: 4,
    lossesCount: 1,
    t2HitCount: 3,
    t1BookedCount: 1,
    slHitCount: 1,
    winRatePct: 80,
    avgClosedReturnPct: 12.4,
    maxLiveSlots: 10,
    cadenceLabel: 'Long Term',
    retentionDays: 365,
  };
  assert.match(formatTrackRecordSummaryV2(mockSummary), /80% accuracy/);
  assert.match(REPORT_V2_DISCLAIMER, /educational/i);
});

test('7.7: Market 1M line exact copy (strong vs weak) & closed market replaces "LIVE" with "Last session / Friday close"', () => {
  const strongLine = formatMarketLineV2(3.4);
  assert.equal(
    strongLine,
    'Market abhi majboot hai (Nifty 1 mahine mein +3.4%). Sirf sabse achhi calls hi lengi.'
  );

  const weakLine = formatMarketLineV2(-2.1);
  assert.equal(
    weakLine,
    'Market kamzor hai (Nifty 1 mahine mein -2.1%). Nayi calls kam ya band.'
  );

  const missingLine = formatMarketLineV2(null);
  assert.match(missingLine, /DATA NOT AVAILABLE/);

  const openLabel = formatMarketSessionLabelV2({
    isOpen: true,
    statusLabel: 'LIVE',
    sessionWord: 'Aaj',
    lastTradingDate: '2026-12-04',
  });
  assert.equal(openLabel, 'LIVE');

  const closedLabel = formatMarketSessionLabelV2({
    isOpen: false,
    statusLabel: 'Friday close',
    sessionWord: 'Last session',
    lastTradingDate: '2026-12-04',
  });
  assert.equal(closedLabel, 'Last session / Friday close');
});

console.log(`ALL PART 7 TESTS PASSED (${passed}/7 test groups).`);
