import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAllowedBoardEvent,
  computeMaxEntryLimitPrice,
  countTradingDaysBetween,
  evaluateNoticeToMeetingTrade,
  mergeAndPruneNoticeLedger90d,
  NOTICE_TO_MEETING_CONSTANTS,
  parseExchangeNoticeTimeLabel,
  type DailyOhlcBar,
} from '../server/noticeToMeetingEngine.ts';
import {
  computeDailyNoticeAlerts,
  mergeAndPruneNoticeItems90d,
} from '../src/events/noticeToMeetingClient.ts';
import type { NoticeToMeetingItem } from '../src/events/noticeToMeetingTypes.ts';

test('classifyAllowedBoardEvent allows only Bonus, Buyback, and Stock Split', () => {
  assert.equal(
    classifyAllowedBoardEvent('Board Meeting Intimation for Issue of Bonus Shares')?.eventType,
    'BONUS_ISSUE'
  );
  assert.equal(
    classifyAllowedBoardEvent('Board Meeting to consider Buyback of Equity Shares')?.eventType,
    'BUYBACK'
  );
  assert.equal(
    classifyAllowedBoardEvent('Sub-division / Stock Split of Equity Shares of Rs. 10 each')?.eventType,
    'STOCK_SPLIT'
  );
  assert.equal(
    classifyAllowedBoardEvent('Board Meeting to consider Unaudited Financial Results & Interim Dividend'),
    null
  );
  assert.equal(
    classifyAllowedBoardEvent('Buyback of Non-Convertible Debentures (NCDs)'),
    null
  );
  assert.equal(
    classifyAllowedBoardEvent('Consolidation of shares / Reverse Stock Split'),
    null
  );
});

test('countTradingDaysBetween enforces >= 2 trading days accurately across weekends', () => {
  assert.equal(countTradingDaysBetween('2026-12-10', '2026-12-11'), 1);
  assert.equal(countTradingDaysBetween('2026-12-10', '2026-12-14'), 2);
  assert.equal(
    countTradingDaysBetween('2026-12-10', '2026-12-14') >=
      NOTICE_TO_MEETING_CONSTANTS.MIN_TRADING_DAYS_TO_MEETING,
    true
  );
  assert.equal(countTradingDaysBetween('2026-12-14', '2026-12-18'), 4);
});

test('computeMaxEntryLimitPrice returns +8.0% above Closing Price aligned to NSE tick sizes', () => {
  assert.equal(computeMaxEntryLimitPrice(1000), 1080); // 1000 * 1.08 = 1080.00
  assert.equal(computeMaxEntryLimitPrice(100), 108); // 100 * 1.08 = 108.00
  assert.equal(computeMaxEntryLimitPrice(501), 541.05); // 501 * 1.08 = 541.08 -> 541.05 (0.05 tick)
  assert.equal(computeMaxEntryLimitPrice(null), null);
});

test('parseExchangeNoticeTimeLabel parses BSE and NSE IST notice timestamps accurately', () => {
  assert.equal(parseExchangeNoticeTimeLabel('2026-12-14T13:40:57.437'), '01:40 PM IST');
  assert.equal(parseExchangeNoticeTimeLabel('2026-12-13T21:49:02.427'), '09:49 PM IST');
  assert.equal(parseExchangeNoticeTimeLabel('14-Dec-2026 09:05:12'), '09:05 AM IST');
  assert.equal(parseExchangeNoticeTimeLabel('14-Dec-2026 06:24:15 PM'), '06:24 PM IST');
  assert.equal(parseExchangeNoticeTimeLabel('2026-12-14T00:00:00'), null);
  assert.equal(parseExchangeNoticeTimeLabel('2026-12-14'), null);
});

test('BUY_READY before next trading day 09:15 AM IST exposes Max Entry (+8% Limit) and Est. 5% SL', () => {
  const bars: DailyOhlcBar[] = [
    { date: '2026-12-14', open: 990, high: 1010, low: 985, close: 1000 },
  ];
  const res = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-14',
    meetingDate: '2026-12-18',
    todayIst: '2026-12-15',
    istMinutesOfDay: 8 * 60 + 0, // 08:00 AM IST (pre-market limit order prep)
    bars,
  });
  assert.equal(res.entryDate, '2026-12-15');
  assert.equal(res.status, 'BUY_READY');
  assert.equal(res.entryPrice, null);
  assert.equal(res.maxEntryLimitPrice, 1080);
  assert.equal(res.slPrice, 950);
  assert.equal(res.exitReasonTag, null);
});

test('Gap-Up Guard keeps <= +8.0% open ACTIVE with SL on 09:15 Open, and marks > +8.0% as WATCH_ONLY', () => {
  const bars: DailyOhlcBar[] = [
    { date: '2026-12-14', open: 990, high: 1010, low: 985, close: 1000 },
    { date: '2026-12-15', open: 1085, high: 1120, low: 1060, close: 1100 }, // +8.5% gap (> +8% watch-only)
  ];
  const resWatch = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-14',
    meetingDate: '2026-12-18',
    todayIst: '2026-12-15',
    istMinutesOfDay: 9 * 60 + 16,
    bars,
  });
  assert.equal(resWatch.status, 'WATCH_ONLY');
  assert.equal(resWatch.exitReasonTag, 'WATCH_ONLY_GAP_8PCT');
  assert.equal(resWatch.noticePrice, 1000);
  assert.equal(resWatch.noticeClose, 1000);
  assert.equal(resWatch.noticePriceSource, 'NOTICE_CLOSE');
  assert.equal(resWatch.entryPrice, 1085);
  assert.equal(resWatch.entryGapPct, 8.5);
  assert.equal(resWatch.maxEntryLimitPrice, 1080); // +8% Max Entry Limit vs Closing
  assert.equal(resWatch.slPrice, null);
  assert.equal(resWatch.exitPrice, null);
  assert.equal(resWatch.returnPct, null);

  // Exactly +8.0% open (1080 vs Close 1000) does NOT move to WATCH_ONLY — enters at 1080 & sets -5% SL on 1080 = 1026
  const bars80: DailyOhlcBar[] = [
    { date: '2026-12-14', open: 990, high: 1010, low: 985, close: 1000 },
    { date: '2026-12-15', open: 1080, high: 1110, low: 1040, close: 1095 }, // +8.0%
  ];
  const res80 = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-14',
    meetingDate: '2026-12-18',
    todayIst: '2026-12-15',
    istMinutesOfDay: 11 * 60,
    bars: bars80,
    liveLtp: 1095,
  });
  assert.equal(res80.status, 'ACTIVE');
  assert.equal(res80.maxEntryLimitPrice, 1080);
  assert.equal(res80.entryPrice, 1080);
  assert.equal(res80.entryGapPct, 8);
  assert.equal(res80.slPrice, 1026);
});

test('Intraday notice tracks Notice-Time Price separately, anchors +8% Max Entry to Day Close, and anchors -5% SL to 09:15 Open', () => {
  const bars: DailyOhlcBar[] = [
    { date: '2026-12-11', open: 940, high: 960, low: 935, close: 950 },
    { date: '2026-12-14', open: 960, high: 1050, low: 955, close: 1040 }, // closed at ₹1040 after ₹1000 notice
    { date: '2026-12-15', open: 1100, high: 1130, low: 1060, close: 1115 }, // +5.77% vs Close 1040 (<= +8% limit 1123.20)
  ];

  // Next day after close: noticePrice stays ₹1000 (@01:40 PM), noticeClose is ₹1040, Max Entry = 1040 * 1.08 = 1123.2, SL = 1100 * 0.95 = 1045
  const intradayRes = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-14',
    noticeTimeLabel: '01:40 PM IST',
    intradayNoticePrice: 1000,
    meetingDate: '2026-12-18',
    todayIst: '2026-12-15',
    istMinutesOfDay: 10 * 60,
    bars,
  });
  assert.equal(intradayRes.noticePrice, 1000);
  assert.equal(intradayRes.noticePriceSource, 'INTRADAY_TIME');
  assert.equal(intradayRes.noticeClose, 1040);
  assert.equal(intradayRes.maxEntryLimitPrice, 1123.2); // 1040 * 1.08 = 1123.20
  assert.equal(intradayRes.entryPrice, 1100);
  assert.equal(intradayRes.entryGapPct, 5.77); // (1100 - 1040) / 1040 = +5.77%
  assert.equal(intradayRes.status, 'ACTIVE');
  assert.equal(intradayRes.slPrice, 1045); // 1100 * 0.95 = 1045 (strictly on 09:15 AM Open)

  // Live same-day market hours before 15:30 IST -> keeps noticeClose null (pending 3:30 close) while exposing intraday noticePrice & provisional max
  const sameDayLiveRes = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-14',
    noticeTimeLabel: '01:40 PM IST',
    intradayNoticePrice: 1000,
    meetingDate: '2026-12-18',
    todayIst: '2026-12-14',
    istMinutesOfDay: 14 * 60, // 02:00 PM IST < 03:30 PM
    bars: bars.slice(0, 2),
    liveLtp: 1015,
  });
  assert.equal(sameDayLiveRes.status, 'BUY_READY');
  assert.equal(sameDayLiveRes.noticePrice, 1000);
  assert.equal(sameDayLiveRes.noticeClose, null);
  assert.equal(sameDayLiveRes.maxEntryLimitPrice, 1096.2); // provisional 1015 * 1.08

  // Pre-market notice at 08:30 AM IST -> Prev Close (950), +8% = 1026
  const preMarketRes = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-14',
    noticeTimeLabel: '08:30 AM IST',
    meetingDate: '2026-12-18',
    todayIst: '2026-12-14',
    istMinutesOfDay: 8 * 60 + 45,
    bars,
  });
  assert.equal(preMarketRes.noticePrice, 950);
  assert.equal(preMarketRes.noticePriceSource, 'PREV_CLOSE');
  assert.equal(preMarketRes.noticeClose, 950);
  assert.equal(preMarketRes.maxEntryLimitPrice, 1026); // 950 * 1.08 = 1026
});

test('Hard -5.0% Stop-Loss exits immediately with SL_HIT_5PCT', () => {
  const bars: DailyOhlcBar[] = [
    { date: '2026-12-14', open: 990, high: 1010, low: 985, close: 1000 },
    { date: '2026-12-15', open: 1020, high: 1040, low: 1010, close: 1030 }, // SL = 969
    { date: '2026-12-16', open: 1025, high: 1030, low: 965, close: 995 }, // Intraday low breaches 969
  ];
  const res = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-14',
    meetingDate: '2026-12-18',
    todayIst: '2026-12-16',
    istMinutesOfDay: 14 * 60,
    bars,
  });
  assert.equal(res.status, 'EXITED');
  assert.equal(res.exitReasonTag, 'SL_HIT_5PCT');
  assert.equal(res.exitDate, '2026-12-16');
  assert.equal(res.exitPrice, 969);
  assert.equal(res.returnPct, -5);
});

test('Meeting Day before 03:15 PM IST shows EXIT_TODAY_1515, and at/after 03:15 PM IST marks EXITED with MEETING_DAY_EXIT_1515', () => {
  const bars: DailyOhlcBar[] = [
    { date: '2026-12-14', open: 990, high: 1010, low: 985, close: 1000 },
    { date: '2026-12-15', open: 1020, high: 1060, low: 1010, close: 1050 },
    { date: '2026-12-16', open: 1055, high: 1080, low: 1040, close: 1070 },
    { date: '2026-12-17', open: 1075, high: 1110, low: 1060, close: 1100 },
    { date: '2026-12-18', open: 1105, high: 1130, low: 1090, close: 1122 },
  ];

  const preExit = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-14',
    meetingDate: '2026-12-18',
    todayIst: '2026-12-18',
    istMinutesOfDay: 15 * 60,
    bars,
    liveLtp: 1120,
  });
  assert.equal(preExit.status, 'EXIT_TODAY_1515');
  assert.equal(preExit.exitReasonTag, null);

  const atExit = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-14',
    meetingDate: '2026-12-18',
    todayIst: '2026-12-18',
    istMinutesOfDay: 15 * 60 + 15,
    bars,
    liveLtp: 1122,
  });
  assert.equal(atExit.status, 'EXITED');
  assert.equal(atExit.exitReasonTag, 'MEETING_DAY_EXIT_1515');
  assert.equal(atExit.exitDate, '2026-12-18');
  assert.equal(atExit.exitPrice, 1122);
  assert.equal(atExit.returnPct, 10);
});

test('mergeAndPruneNoticeLedger90d retains closed notices for 90 days and prunes after 90 days', () => {
  const makeClosed = (symbol: string, exitDate: string): NoticeToMeetingItem => ({
    id: `id_${symbol}`,
    symbol,
    companyName: `${symbol} Ltd`,
    exchange: 'NSE',
    eventType: 'BONUS_ISSUE',
    eventShortLabel: 'Bonus',
    noticeDate: exitDate,
    meetingDate: exitDate,
    tradingDaysNoticeToMeeting: 3,
    entryDate: exitDate,
    entryTimeLabel: '09:15 AM IST',
    exitTimeLabel: '03:15 PM IST',
    noticeClose: 1000,
    maxEntryLimitPrice: 1070,
    entryPrice: 1020,
    entryGapPct: 2,
    slPrice: 969,
    liveLtp: 1080,
    exitPrice: 1080,
    exitDate,
    exitReasonTag: 'MEETING_DAY_EXIT_1515',
    status: 'EXITED',
    returnPct: 5.88,
    source: 'NSE',
    sourceUrl: '',
    headline: 'Bonus',
    safetyPassed: true,
    closedAtIso: `${exitDate}T10:00:00Z`,
    checkedAtIso: `${exitDate}T10:00:00Z`,
  });

  // Reference today = 2026-12-15
  const recent89d = makeClosed('KEEP89', '2026-09-17'); // 89 days old -> KEEP
  const expired91d = makeClosed('DROP91', '2026-09-15'); // 91 days old -> PRUNE

  const merged = mergeAndPruneNoticeLedger90d(
    [recent89d, expired91d],
    [],
    '2026-12-15',
    '2026-12-15T10:00:00Z'
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].symbol, 'KEEP89');
  assert.equal(merged[0].maxEntryLimitPrice, 1080); // legacy +7% 1070 auto-recalculated to +8%

  // scripCode deduplication: canonical symbol replaces duplicate BSE fallback symbol on merge
  const dupFallback: NoticeToMeetingItem = {
    ...makeClosed('JENBURKTPHARMA', '2026-12-17'),
    scripCode: '524731',
    eventType: 'BUYBACK',
    status: 'BUY_READY',
    noticeClose: null,
    maxEntryLimitPrice: null,
    closedAtIso: null,
  };
  const canonical: NoticeToMeetingItem = {
    ...makeClosed('JENBURPH', '2026-12-17'),
    scripCode: '524731',
    eventType: 'BUYBACK',
    status: 'EXIT_TODAY_1515',
    noticeClose: 949.55,
    maxEntryLimitPrice: 1025.5,
    closedAtIso: null,
  };
  const deduped = mergeAndPruneNoticeLedger90d(
    [dupFallback],
    [canonical],
    '2026-12-17',
    '2026-12-17T09:00:00Z'
  );
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].symbol, 'JENBURPH');
});

test('computeDailyNoticeAlerts triggers 08:55, 09:16, and 15:00 IST checkpoints accurately', () => {
  const sampleItems: NoticeToMeetingItem[] = [
    {
      id: '1',
      symbol: 'TECHM',
      companyName: 'Tech Mahindra Ltd',
      exchange: 'NSE',
      eventType: 'BONUS_ISSUE',
      eventShortLabel: 'Bonus',
      noticeDate: '2026-12-14',
      meetingDate: '2026-12-18',
      tradingDaysNoticeToMeeting: 4,
      entryDate: '2026-12-15',
      entryTimeLabel: '09:15 AM IST',
      exitTimeLabel: '03:15 PM IST',
      noticeClose: 1000,
      maxEntryLimitPrice: 1080,
      entryPrice: null,
      entryGapPct: null,
      slPrice: 950,
      liveLtp: null,
      exitPrice: null,
      exitDate: null,
      exitReasonTag: null,
      status: 'BUY_READY',
      returnPct: null,
      source: 'NSE + BSE',
      sourceUrl: '',
      headline: 'Bonus Issue',
      safetyPassed: true,
      checkedAtIso: '2026-12-15T03:25:00Z',
    },
    {
      id: '2',
      symbol: 'INFY',
      companyName: 'Infosys Ltd',
      exchange: 'NSE',
      eventType: 'BUYBACK',
      eventShortLabel: 'Buyback',
      noticeDate: '2026-12-14',
      meetingDate: '2026-12-18',
      tradingDaysNoticeToMeeting: 4,
      entryDate: '2026-12-15',
      entryTimeLabel: '09:15 AM IST',
      exitTimeLabel: '03:15 PM IST',
      noticePrice: 1500,
      noticeClose: 1500,
      maxEntryLimitPrice: 1620,
      entryPrice: 1630,
      entryGapPct: 8.67,
      slPrice: null,
      liveLtp: 1615,
      exitPrice: null,
      exitDate: '2026-12-15',
      exitReasonTag: 'WATCH_ONLY_GAP_8PCT',
      status: 'WATCH_ONLY',
      returnPct: null,
      source: 'BSE',
      sourceUrl: '',
      headline: 'Buyback',
      safetyPassed: true,
      checkedAtIso: '2026-12-15T03:46:00Z',
    },
    {
      id: '3',
      symbol: 'TCS',
      companyName: 'Tata Consultancy Services Ltd',
      exchange: 'NSE',
      eventType: 'STOCK_SPLIT',
      eventShortLabel: 'Split',
      noticeDate: '2026-12-10',
      meetingDate: '2026-12-15',
      tradingDaysNoticeToMeeting: 3,
      entryDate: '2026-12-11',
      entryTimeLabel: '09:15 AM IST',
      exitTimeLabel: '03:15 PM IST',
      noticeClose: 4000,
      maxEntryLimitPrice: 4320,
      entryPrice: 4050,
      entryGapPct: 1.25,
      slPrice: 3847.5,
      liveLtp: 4200,
      exitPrice: null,
      exitDate: null,
      exitReasonTag: null,
      status: 'EXIT_TODAY_1515',
      returnPct: 3.7,
      source: 'NSE',
      sourceUrl: '',
      headline: 'Stock Split',
      safetyPassed: true,
      checkedAtIso: '2026-12-15T09:30:00Z',
    },
  ];

  // 2026-12-15 08:00 AM IST = 2026-12-15T02:30:00Z
  const at0800 = computeDailyNoticeAlerts(sampleItems, new Date('2026-12-15T02:30:00Z'));
  assert.equal(at0800.is0855WindowActive, true);
  assert.equal(at0800.freshBuyReadyToday.length, 1);
  assert.equal(at0800.freshBuyReadyToday[0].symbol, 'TECHM');

  // 2026-12-15 09:16 AM IST = 2026-12-15T03:46:00Z
  const at0916 = computeDailyNoticeAlerts(sampleItems, new Date('2026-12-15T03:46:00Z'));
  assert.equal(at0916.is0916WindowActive, true);
  assert.equal(at0916.watchOnlyToday.length, 1);
  assert.equal(at0916.watchOnlyToday[0].symbol, 'INFY');

  // 2026-12-15 03:00 PM IST = 2026-12-15T09:30:00Z
  const at1500 = computeDailyNoticeAlerts(sampleItems, new Date('2026-12-15T09:30:00Z'));
  assert.equal(at1500.is1500WindowActive, true);
  assert.equal(at1500.exitsToday1515.length, 1);
  assert.equal(at1500.exitsToday1515[0].symbol, 'TCS');
});

test('Weekend Board Meeting shifts compulsory exit to previous trading day & prioritizes 03:15 PM intraday exit price', () => {
  const bars: DailyOhlcBar[] = [
    { date: '2026-12-09', open: 244.5, high: 248.38, low: 233.15, close: 235.07 },
    { date: '2026-12-10', open: 237.0, high: 241.5, low: 230.1, close: 231.37 },
    { date: '2026-12-11', open: 230.9, high: 244.9, low: 229.0, close: 242.79 },
  ];

  // Saturday 12 Dec meeting -> effective exit trading day is Friday 11 Dec @ 03:15 PM IST
  const beforeExitFri = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-09',
    meetingDate: '2026-12-12', // Saturday!
    todayIst: '2026-12-11',
    istMinutesOfDay: 15 * 60, // 03:00 PM IST on Friday
    bars,
    liveLtp: 243.2,
  });
  assert.equal(beforeExitFri.effectiveExitDate, '2026-12-11');
  assert.equal(beforeExitFri.status, 'EXIT_TODAY_1515');

  const afterExitSat = evaluateNoticeToMeetingTrade({
    noticeDate: '2026-12-09',
    meetingDate: '2026-12-12', // Saturday!
    intradayExitPrice: 242.7, // exact 03:15 PM Fri candle
    todayIst: '2026-12-17',
    istMinutesOfDay: 16 * 60,
    bars,
  });
  assert.equal(afterExitSat.effectiveExitDate, '2026-12-11');
  assert.equal(afterExitSat.status, 'EXITED');
  assert.equal(afterExitSat.exitDate, '2026-12-11');
  assert.equal(afterExitSat.exitPrice, 242.7); // uses 15:15 intraday candle over 15:30 daily close (242.79)
});

test('mergeAndPruneNoticeLedger90d purges items later flagged by safety gates', () => {
  const safeSaved: NoticeToMeetingItem = {
    id: 'ntm_blocked_test',
    symbol: 'SHUKRAMED',
    companyName: 'Shukra Medtech Ltd',
    exchange: 'BSE',
    scripCode: '524632',
    eventType: 'BONUS_ISSUE',
    eventShortLabel: 'Bonus',
    noticeDate: '2026-12-16',
    meetingDate: '2026-12-23',
    tradingDaysNoticeToMeeting: 5,
    entryDate: '2026-12-17',
    entryTimeLabel: '09:15 AM IST',
    exitTimeLabel: '03:15 PM IST',
    noticeClose: 108.29,
    maxEntryLimitPrice: 116.95,
    entryPrice: null,
    entryGapPct: null,
    slPrice: 102.85,
    liveLtp: 108.29,
    exitPrice: null,
    exitDate: null,
    exitReasonTag: null,
    status: 'BUY_READY',
    returnPct: null,
    source: 'BSE',
    sourceUrl: '',
    headline: 'Bonus',
    safetyPassed: true,
    checkedAtIso: '2026-12-16T10:00:00Z',
  };
  const blockedUpdate: NoticeToMeetingItem = {
    ...safeSaved,
    safetyPassed: false,
    safetyBlockReason: 'ASM LT : Stage 1',
  };

  const result = mergeAndPruneNoticeLedger90d(
    [safeSaved],
    [],
    '2026-12-17',
    '2026-12-17T10:00:00Z',
    [blockedUpdate]
  );
  assert.equal(result.length, 0);
});

test('mergeAndPruneNoticeItems90d removes stale zombie BUY_READY duplicates like NIITLEARNINGSY when NIITMTS exists', () => {
  const staleZombie: NoticeToMeetingItem = {
    id: 'ntm_old_zombie',
    symbol: 'NIITLEARNINGSY',
    companyName: 'NIIT Learning Systems Ltd',
    exchange: 'BSE',
    scripCode: undefined, // even when scripCode was missing in older cache!
    eventType: 'BUYBACK',
    eventShortLabel: 'Buyback',
    noticeDate: '2026-12-08',
    meetingDate: '2026-12-11',
    tradingDaysNoticeToMeeting: 3,
    entryDate: '2026-12-09',
    entryTimeLabel: '09:15 AM IST',
    exitTimeLabel: '03:15 PM IST',
    noticeClose: null,
    maxEntryLimitPrice: null,
    entryPrice: null,
    entryGapPct: null,
    slPrice: null,
    liveLtp: null,
    exitPrice: null,
    exitDate: null,
    exitReasonTag: null,
    status: 'BUY_READY',
    returnPct: null,
    source: 'BSE',
    sourceUrl: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/16720e79-03d6-47c7-8e2d-7900ec1d00c4.pdf',
    headline: 'Buyback',
    safetyPassed: true,
    checkedAtIso: '2026-12-08T11:00:00Z',
  };

  const canonicalNiit: NoticeToMeetingItem = {
    ...staleZombie,
    id: 'ntm_ffdf0d162ed4',
    symbol: 'NIITMTS',
    exchange: 'NSE',
    scripCode: '543952',
    noticeClose: 174.91,
    maxEntryLimitPrice: 188.9,
    entryPrice: 188,
    entryGapPct: 7.48,
    slPrice: 178.6,
    liveLtp: 173.52,
    exitPrice: 200.03,
    exitDate: '2026-12-11',
    exitReasonTag: 'MEETING_DAY_EXIT_1515',
    status: 'EXITED',
    returnPct: 6.4,
    closedAtIso: '2026-12-11T10:00:00Z',
    checkedAtIso: '2026-12-18T03:00:00Z',
  };

  // Even if BOTH were cached in localStorage on mount before server refresh
  const onMountDeduped = mergeAndPruneNoticeItems90d(
    [canonicalNiit, staleZombie],
    [],
    '2026-12-18',
    '2026-12-18T03:45:00Z'
  );
  assert.equal(onMountDeduped.length, 1);
  assert.equal(onMountDeduped[0].symbol, 'NIITMTS');
  assert.equal(onMountDeduped[0].status, 'EXITED');

  // And when fresh server response arrives
  const onSyncDeduped = mergeAndPruneNoticeItems90d(
    [canonicalNiit, staleZombie],
    [canonicalNiit],
    '2026-12-18',
    '2026-12-18T03:45:00Z'
  );
  assert.equal(onSyncDeduped.length, 1);
  assert.equal(onSyncDeduped[0].symbol, 'NIITMTS');
});
