import test from 'node:test';
import assert from 'node:assert/strict';
import { extractScheduledBoardMeetingDateIso } from '../server/eventsEngine';
import {
  BROKERAGE_SLIPPAGE_RATE,
  STCG_TAX_RATE,
  buildEventV2DecisionJson,
  computeBuybackDualExitVerdict,
  evaluateCorporateEvent,
  runUniversalSafetyGate,
} from '../src/events/engine';
import { DEFAULT_STRATEGY_CONFIG } from '../src/events/dataset';
import {
  archiveAndPruneClosedRadarItems,
  computeRealizedExitOutcome,
  dedupeWatchlistRadarItems,
  evaluateRadarItem,
} from '../src/events/radarEngine';
import type { CorporateEventRecord } from '../src/events/types';
import type { FutureRadarItem } from '../src/events/radarTypes';

function makeBaseRecord(overrides: Partial<CorporateEventRecord> = {}): CorporateEventRecord {
  return {
    id: 'evt_test_1',
    stockName: 'Test Precision Ltd',
    symbol: 'TESTPREC',
    bseScripCode: '532706',
    exchange: 'BSE',
    eventType: 'BONUS',
    eventStage: 'INTIMATION_ONLY',
    strictAllIndiaV2: true,
    announceDate: '2026-12-12',
    boardMeetingDate: '2026-12-12',
    buyDate: '2026-12-12',
    recordOrExDate: '2027-01-05',
    tMinus1ExitDate: '2027-01-04',
    entryPrice: 1250,
    upperCircuitLocked: false,
    priceBandPct: 20,
    entryDayGapUpPct: 1.2,
    avgDailyValueCr: 18,
    aboveEma50: true,
    aboveEma200: true,
    rsi14: 56,
    promoterPledgePct: 0,
    netProfitPositive: true,
    operatingCashflowPositive: true,
    asmGsmFlag: false,
    isTradeToTrade: false,
    combinedDilutionRedFlag: false,
    marketCapCr: 2200,
    avgDelivery5dPct: 52,
    preAnnounce15dReturnPct: 6.4,
    roePct: 16.5,
    announcementVolumeMultiple: 2.1,
    ...overrides,
  };
}

function makeRadarItem(
  overrides: Partial<FutureRadarItem> = {},
  recordOverrides: Partial<CorporateEventRecord> = {}
): FutureRadarItem {
  const record = makeBaseRecord(recordOverrides);
  return {
    id: overrides.id || record.id,
    record,
    lifecycle: 'WATCHLIST',
    recordDateConfirmed: record.eventStage === 'RECORD_DATE_DECLARED',
    createdAt: '2026-12-11T09:00:00.000Z',
    ...overrides,
  };
}

test('extractScheduledBoardMeetingDateIso parses official BSE Board Meeting date patterns', () => {
  assert.equal(
    extractScheduledBoardMeetingDateIso(
      'Board Meeting Intimation for Bonus Issue scheduled on 12/12/2026',
      '2026-12-09'
    ),
    '2026-12-12'
  );
  assert.equal(
    extractScheduledBoardMeetingDateIso(
      'Meeting of the Board of Directors to be held on December 14, 2026 to consider Buyback',
      '2026-12-10'
    ),
    '2026-12-14'
  );
  assert.equal(
    extractScheduledBoardMeetingDateIso(
      'Prior Intimation — Board Meeting on 18 Dec 2026 for Sub-division / Split',
      '2026-12-11'
    ),
    '2026-12-18'
  );
  // Implausible old historical date (>2 days before filing) is rejected
  assert.equal(
    extractScheduledBoardMeetingDateIso(
      'Reference to earlier meeting held on 15/06/2024',
      '2026-12-11'
    ),
    null
  );
});

test('Upcoming Pre-Screening: clean Bonus/Split/Buyback INTIMATION_ONLY passes into PRE_WATCHLIST', () => {
  const cleanBonus = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BONUS',
      eventStage: 'INTIMATION_ONLY',
      entryPrice: 1200,
      roePct: 18,
      bonusRatioLabel: undefined,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(cleanBonus.status, 'PRE_WATCHLIST');

  const cleanSplit = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'SPLIT',
      eventStage: 'INTIMATION_ONLY',
      entryPrice: 1450,
      roePct: 8,
      splitRatioLabel: undefined,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(cleanSplit.status, 'PRE_WATCHLIST');

  const cleanBuyback = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BUYBACK',
      eventStage: 'INTIMATION_ONLY',
      entryPrice: 2800,
      avgDailyValueCr: 4.2,
      offerType: 'TENDER',
      buybackPrice: 0,
      announcementVolumeMultiple: 0.9,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(cleanBuyback.status, 'PRE_WATCHLIST');
});

test('runUniversalSafetyGate enforces ASM/GSM/IRP/T2T, circuit/band <10%, liquidity, market cap, dilution, and gap-up across ALL stages', () => {
  for (const stage of ['INTIMATION_ONLY', 'BOARD_APPROVED', 'RECORD_DATE_DECLARED'] as const) {
    // ASM Stage 1 blocked across all stages
    const asm1 = runUniversalSafetyGate(
      makeBaseRecord({ eventStage: stage, asmStageLabel: 'ASM Stage 1' })
    );
    assert.equal(asm1.passed, false);
    assert.equal(asm1.asmGsmPass, false);

    // GSM blocked
    const gsm = runUniversalSafetyGate(
      makeBaseRecord({ eventStage: stage, gsmStageLabel: 'GSM Stage 2' })
    );
    assert.equal(gsm.passed, false);
    assert.equal(gsm.asmGsmPass, false);

    // IRP blocked
    const irp = runUniversalSafetyGate(makeBaseRecord({ eventStage: stage, irpFlag: true }));
    assert.equal(irp.passed, false);
    assert.equal(irp.asmGsmPass, false);

    // Trade-to-Trade (BE / BSE T group) blocked
    const t2t = runUniversalSafetyGate(makeBaseRecord({ eventStage: stage, tradingSeries: 'BE' }));
    assert.equal(t2t.passed, false);
    assert.equal(t2t.asmGsmPass, false);

    const bseT = runUniversalSafetyGate(makeBaseRecord({ eventStage: stage, bseGroup: 'T' }));
    assert.equal(bseT.passed, false);
    assert.equal(bseT.asmGsmPass, false);

    // Price band < 10% (5% or 2% circuit stock) blocked
    const band5 = runUniversalSafetyGate(makeBaseRecord({ eventStage: stage, priceBandPct: 5 }));
    assert.equal(band5.passed, false);
    assert.equal(band5.circuitPass, false);

    // Upper circuit locked blocked
    const uc = runUniversalSafetyGate(
      makeBaseRecord({ eventStage: stage, upperCircuitLocked: true })
    );
    assert.equal(uc.passed, false);
    assert.equal(uc.circuitPass, false);

    // Liquidity < ₹5 Cr blocked for Split/Bonus
    const illiquidSplit = runUniversalSafetyGate(
      makeBaseRecord({ eventStage: stage, eventType: 'SPLIT', avgDailyValueCr: 1.8 })
    );
    assert.equal(illiquidSplit.passed, false);
    assert.equal(illiquidSplit.liquidityPass, false);

    // Liquidity ₹3.5 Cr passes Buyback (>= ₹3 Cr) but fails Split (< ₹5 Cr)
    const buybackLiq = runUniversalSafetyGate(
      makeBaseRecord({ eventStage: stage, eventType: 'BUYBACK', avgDailyValueCr: 3.5 })
    );
    assert.equal(buybackLiq.liquidityPass, true);
    const buybackIlliq = runUniversalSafetyGate(
      makeBaseRecord({ eventStage: stage, eventType: 'BUYBACK', avgDailyValueCr: 2.4 })
    );
    assert.equal(buybackIlliq.liquidityPass, false);

    // Market Cap < ₹1,000 Cr blocked
    const smallMcap = runUniversalSafetyGate(
      makeBaseRecord({ eventStage: stage, marketCapCr: 650 })
    );
    assert.equal(smallMcap.passed, false);
    assert.equal(smallMcap.marketCapPass, false);

    // Combined Dilution Flag (±60d QIP/Rights/Warrants) blocked for Split/Bonus
    const dilution = runUniversalSafetyGate(
      makeBaseRecord({
        eventStage: stage,
        eventType: 'BONUS',
        combinedDilutionRedFlag: true,
        combinedDilutionDetail: 'QIP + Preferential Warrants within 30d',
      })
    );
    assert.equal(dilution.passed, false);
    assert.equal(dilution.dilutionPass, false);
  }

  // Gap-Up Exhaustion hard block (> +5% T+1 gap-up OR CMP > +6% above announcement close)
  const gapExhausted = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'SPLIT',
      eventStage: 'RECORD_DATE_DECLARED',
      splitRatioLabel: '1:5',
      splitFactor: 5,
      entryPrice: 1200,
      entryDayGapUpPct: 6.4,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(gapExhausted.status, 'SKIP');
  assert.ok(gapExhausted.rejectionTags.some((t) => t.includes('Gap-Up')));

  const cmpJumpExhausted = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'SPLIT',
      eventStage: 'RECORD_DATE_DECLARED',
      splitRatioLabel: '1:5',
      splitFactor: 5,
      entryPrice: 1080,
      boardMeetingPrice: 1000, // +8.0% above announce close (> +6%)
      entryDayGapUpPct: 1.5,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(cmpJumpExhausted.status, 'SKIP');
  assert.ok(cmpJumpExhausted.rejectionTags.some((t) => t.includes('CMP +8.0%')));
});

test('FY 2026-27 Strategy 1 — Buyback: UNKNOWN route goes to PENDING_VERIFICATION, ₹6,000 ticket & ₹1.9L buffer & Dual-Exit', () => {
  // Ambiguous/missing route -> UNKNOWN -> PENDING_VERIFICATION (never defaults to TENDER)
  const unknownRoute = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BUYBACK',
      eventStage: 'RECORD_DATE_DECLARED',
      offerType: 'UNKNOWN',
      entryPrice: 3200,
      buybackPrice: 4100,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(unknownRoute.status, 'PENDING_VERIFICATION');

  // Open Market -> SKIP
  const openMarket = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BUYBACK',
      eventStage: 'RECORD_DATE_DECLARED',
      offerType: 'OPEN_MARKET',
      entryPrice: 3200,
      buybackPrice: 4100,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(openMarket.status, 'SKIP');

  // Confirmed TENDER up to ₹6,000 with >= 5 affordable shares passes & trims using ₹1.9L buffer
  const tenderPass = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BUYBACK',
      eventStage: 'RECORD_DATE_DECLARED',
      offerType: 'TENDER',
      entryPrice: 4000,
      buybackPrice: 5200, // +30% spread
      estAcceptanceRatio: 55,
      sebiRetailQuotaApplicable: true,
    }),
    { ...DEFAULT_STRATEGY_CONFIG, tradingCapital: 500_000, maxInvestPerTrade: 250_000 }
  );
  assert.equal(tenderPass.status, 'PASS');
  // floor(190000 / Math.max(5200, 4000 * 1.05)) = floor(190000 / 5200) = 36 shares
  assert.equal(tenderPass.quantity, 36);
  assert.equal(tenderPass.buybackDualExitMode, 'HOLD_FOR_FULL_TENDER');

  // Price > ₹6,000 fails ticket price filter
  const tooExpensive = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BUYBACK',
      eventStage: 'RECORD_DATE_DECLARED',
      offerType: 'TENDER',
      entryPrice: 6500,
      buybackPrice: 8200,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(tooExpensive.status, 'SKIP');

  // Dual-Exit Verdict: Hold ONLY IF remaining premium >= 15% AND estAcceptanceRatio >= 40%
  const lowAccVerdict = computeBuybackDualExitVerdict({
    buybackPrice: 5000,
    currentPrice: 4000, // +25% rem premium
    estAcceptanceRatio: 30, // < 40% conservative default
  });
  assert.equal(lowAccVerdict.mode, 'BOOK_PROFIT_T_MINUS_1');
  assert.equal(lowAccVerdict.badge, 'BOOK PROFIT AT T-1 (3:15 PM IST)');

  const holdTenderVerdict = computeBuybackDualExitVerdict({
    buybackPrice: 5000,
    currentPrice: 4000, // +25% rem premium
    estAcceptanceRatio: 45, // >= 40%
  });
  assert.equal(holdTenderVerdict.mode, 'HOLD_FOR_FULL_TENDER');
});

test('FY 2026-27 Strategy 2 — Stock Split: >= 2:1 passes, ₹250–₹5,000 range, rejects penny <₹250 & reverse split', () => {
  // Valid 1:2 Split @ ₹1,200 passes
  const validSplit = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'SPLIT',
      eventStage: 'RECORD_DATE_DECLARED',
      entryPrice: 1200,
      splitRatioLabel: '1:2',
      splitFactor: 2,
      roePct: 14,
      announcementVolumeMultiple: 2.0,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(validSplit.status, 'PASS');

  // Penny trap ₹85 < ₹250 min -> SKIP with clear reason
  const pennySplit = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'SPLIT',
      eventStage: 'RECORD_DATE_DECLARED',
      entryPrice: 85,
      splitRatioLabel: '1:5',
      splitFactor: 5,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(pennySplit.status, 'SKIP');
  assert.ok(pennySplit.rejectionTags.some((t) => t.includes('Split Price ₹85 < ₹250 Min')));

  // Overpriced ₹5,400 > ₹5,000 max -> SKIP
  const expensiveSplit = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'SPLIT',
      eventStage: 'RECORD_DATE_DECLARED',
      entryPrice: 5400,
      splitRatioLabel: '1:5',
      splitFactor: 5,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(expensiveSplit.status, 'SKIP');

  // Reverse split (factor < 2) -> SKIP
  const reverseSplit = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'SPLIT',
      eventStage: 'RECORD_DATE_DECLARED',
      entryPrice: 800,
      splitRatioLabel: 'Reverse 10:1',
      splitFactor: 0.1,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(reverseSplit.status, 'SKIP');
});

test('FY 2026-27 Strategy 3 — Bonus Issue: >= 1:1, ₹300–₹6,000, ROE >= 12% + positive PAT & OCF', () => {
  const validBonus = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BONUS',
      eventStage: 'RECORD_DATE_DECLARED',
      entryPrice: 1500,
      bonusRatioLabel: '1:1',
      bonusRatioValue: 1,
      roePct: 18,
      netProfitPositive: true,
      operatingCashflowPositive: true,
      announcementVolumeMultiple: 2.1,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(validBonus.status, 'PASS');

  // ROE 9% (< 12%) -> SKIP
  const lowRoeBonus = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BONUS',
      eventStage: 'RECORD_DATE_DECLARED',
      entryPrice: 1500,
      bonusRatioLabel: '1:1',
      bonusRatioValue: 1,
      roePct: 9.5,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(lowRoeBonus.status, 'SKIP');

  // Negative Operating Cash Flow -> SKIP
  const negOcfBonus = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BONUS',
      eventStage: 'RECORD_DATE_DECLARED',
      entryPrice: 1500,
      bonusRatioLabel: '1:1',
      bonusRatioValue: 1,
      roePct: 18,
      operatingCashflowPositive: false,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(negOcfBonus.status, 'SKIP');

  // Missing announceDate & milestone dates blocks volume anchor into PENDING_VERIFICATION rather than faking T0
  const nullAnnounce = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BONUS',
      eventStage: 'RECORD_DATE_DECLARED',
      announceDate: null,
      boardMeetingDate: undefined,
      finalApprovalDate: undefined,
      entryPrice: 1500,
      bonusRatioLabel: '1:1',
      bonusRatioValue: 1,
      roePct: 18,
      announcementVolumeMultiple: 2.2,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(nullAnnounce.status, 'PENDING_VERIFICATION');
  assert.ok(nullAnnounce.rules.some((r) => r.id === 'notice_date_anchor' && r.unverified));
});

test('FY 2026-27 Transaction Cost (0.45%) & STCG Tax (20.8%) math and direct safety_gate_audit JSON mapping', () => {
  assert.equal(BROKERAGE_SLIPPAGE_RATE, 0.0045);
  assert.equal(STCG_TAX_RATE, 0.208);

  const outcome = computeRealizedExitOutcome({
    buyPrice: 1000,
    sellPrice: 1100,
    quantity: 50,
  });
  // invested = 50,000; grossPnl = 5,000; cost = 50,000 * 0.0045 = 225; profitAfterCost = 4,775; stcg = 4775 * 0.208 = 993.20; net = 3781.80
  assert.equal(outcome.invested, 50000);
  assert.equal(outcome.grossPnl, 5000);
  assert.equal(outcome.cost, 225);
  assert.equal(outcome.stcgTax, 993.2);
  assert.equal(outcome.netPnl, 3781.8);

  // buildEventV2DecisionJson maps direct deterministic safety_gate_audit keys
  const ev = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BONUS',
      eventStage: 'RECORD_DATE_DECLARED',
      entryPrice: 1200,
      bonusRatioLabel: '1:1',
      bonusRatioValue: 1,
      avgDailyValueCr: 2.0, // fails liquidity
      combinedDilutionRedFlag: true, // fails dilution
      asmStageLabel: 'ASM Stage 2', // fails asm_gsm
      priceBandPct: 5, // fails circuit
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  const decision = buildEventV2DecisionJson(ev);
  assert.equal(decision.safety_gate_audit.circuit_pass, false);
  assert.equal(decision.safety_gate_audit.liquidity_pass, false);
  assert.equal(decision.safety_gate_audit.asm_gsm_pass, false);
  assert.equal(decision.safety_gate_audit.dilution_pass, false);
  assert.equal(decision.final_decision.bucket, 'SKIPPED_TRAP');
});

test('Auto-promotion replaces INTIMATION_ONLY card when BOARD_APPROVED / RECORD_DATE_DECLARED arrives', () => {
  const intimation = makeRadarItem(
    { id: 'radar_bse_PFOCUS_BONUS_bm_2026-12-12' },
    {
      symbol: 'PFOCUS',
      eventType: 'BONUS',
      eventStage: 'INTIMATION_ONLY',
      sourceFilingUrl: 'https://bseindia.com/intimation.pdf',
    }
  );
  const confirmed = makeRadarItem(
    { id: 'radar_bse_PFOCUS_BONUS_2026-12-28', recordDateConfirmed: true },
    {
      symbol: 'PFOCUS',
      eventType: 'BONUS',
      eventStage: 'RECORD_DATE_DECLARED',
      bonusRatioLabel: '1:1',
      bonusRatioValue: 1,
      sourceFilingUrl: undefined,
    }
  );
  const deduped = dedupeWatchlistRadarItems([intimation, confirmed]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].record.eventStage, 'RECORD_DATE_DECLARED');
  assert.equal(deduped[0].record.sourceFilingUrl, 'https://bseindia.com/intimation.pdf');
});

test('Stale unapproved INTIMATION_ONLY > 3 days past meeting auto-removes while active meetings stay', () => {
  const stale = makeRadarItem(
    { id: 'stale_bm' },
    { boardMeetingDate: '2026-12-06', announceDate: '2026-12-06' }
  );
  const awaited = makeRadarItem(
    { id: 'awaited_bm' },
    { boardMeetingDate: '2026-12-09', announceDate: '2026-12-09' }
  );
  const upcoming = makeRadarItem(
    { id: 'upcoming_bm' },
    { boardMeetingDate: '2026-12-14', announceDate: '2026-12-14' }
  );

  const kept = archiveAndPruneClosedRadarItems([stale, awaited, upcoming], '2026-12-11');
  const ids = kept.map((k) => k.id);
  assert.deepEqual(ids, ['awaited_bm', 'upcoming_bm']);
});

test('evaluateRadarItem generates accurate Board Meeting countdown labels for INTIMATION_ONLY', () => {
  const todayEv = evaluateRadarItem(
    makeRadarItem({}, { boardMeetingDate: '2026-12-11', announceDate: '2026-12-11' }),
    DEFAULT_STRATEGY_CONFIG,
    '2026-12-11'
  );
  assert.equal(todayEv.buyCountdownLabel, 'Meeting Today — Wait Outcome');

  const tomorrowEv = evaluateRadarItem(
    makeRadarItem({}, { boardMeetingDate: '2026-12-12', announceDate: '2026-12-12' }),
    DEFAULT_STRATEGY_CONFIG,
    '2026-12-11'
  );
  assert.equal(tomorrowEv.buyCountdownLabel, 'Meeting Tomorrow');

  const futureEv = evaluateRadarItem(
    makeRadarItem({}, { boardMeetingDate: '2026-12-15', announceDate: '2026-12-15' }),
    DEFAULT_STRATEGY_CONFIG,
    '2026-12-11'
  );
  assert.equal(futureEv.buyCountdownLabel, 'Meeting in 4d');

  const awaitedEv = evaluateRadarItem(
    makeRadarItem({}, { boardMeetingDate: '2026-12-09', announceDate: '2026-12-09' }),
    DEFAULT_STRATEGY_CONFIG,
    '2026-12-11'
  );
  assert.equal(awaitedEv.buyCountdownLabel, 'Outcome Awaited (+2d)');
});
