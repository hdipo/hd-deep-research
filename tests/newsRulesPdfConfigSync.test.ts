import test from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import {
  NEWS_DESK_CONFIG,
  formatIstMinutes12h,
  formatIstMinutes24h,
  type NewsDeskQuantConfig,
} from '../server/newsDeskConfig.ts';
import { downloadNewsDeskRulesV3Pdf } from '../src/utils/pdfExport.ts';

function captureRulesPdfText(cfg?: NewsDeskQuantConfig): {
  filename: string;
  pageCount: number;
  fullText: string;
  aasanBhasaText: string;
} {
  let capturedFilename = '';
  let capturedPages = 0;
  let capturedInternalPages: Record<number, string[]> = {};

  const pdfApi = jsPDF.API as unknown as {
    save: (this: jsPDF, filename?: string) => jsPDF;
  };
  const originalSave = pdfApi.save;
  pdfApi.save = function (this: jsPDF, filename?: string) {
    capturedFilename = String(filename || '');
    capturedPages = this.getNumberOfPages();
    capturedInternalPages = (
      this as unknown as { internal: { pages: Record<number, string[]> } }
    ).internal.pages;
    return this;
  };

  try {
    downloadNewsDeskRulesV3Pdf(cfg);
  } finally {
    pdfApi.save = originalSave;
  }

  const effectiveCfg = cfg || NEWS_DESK_CONFIG;
  assert.ok(
    capturedFilename.startsWith(`HD-Intraday-News-v${effectiveCfg.SPEC_VERSION}-Rules-`),
    `PDF filename should match v${effectiveCfg.SPEC_VERSION}, got ${capturedFilename}`
  );
  assert.ok(capturedPages >= 1 && capturedPages <= 3, `Expected 1-3 pages, got ${capturedPages}`);

  const lines: string[] = [];
  for (let p = 1; p <= capturedPages; p++) {
    const cmds = capturedInternalPages[p] || [];
    for (const cmd of cmds) {
      const s = String(cmd);
      if (!s.includes('Tj') && !s.includes('TJ')) continue;
      const escaped = s.replace(/\\\(/g, '\u0001').replace(/\\\)/g, '\u0002');
      const matches = [...escaped.matchAll(/\(([^)]*)\)/g)];
      if (matches.length > 0) {
        const text = matches
          .map((m) => m[1])
          .join(' ')
          .replace(/\u0001/g, '(')
          .replace(/\u0002/g, ')');
        lines.push(text);
      }
    }
  }

  const fullText = lines.join(' ').replace(/\s+/g, ' ');
  const aasanMatches = lines.filter((l) => l.includes('Aasan bhasa:'));
  const aasanBhasaText = aasanMatches.join(' ').replace(/\s+/g, ' ');
  return { filename: capturedFilename, pageCount: capturedPages, fullText, aasanBhasaText };
}

function assertAllConfigValuesInPdf(cfg: NewsDeskQuantConfig, fullText: string, aasanText: string): void {
  const expectedInFullText: Array<[string, string]> = [
    // Time windows (24h)
    ['NIGHT_INGEST_START_MIN', formatIstMinutes24h(cfg.NIGHT_INGEST_START_MIN)],
    ['MORNING_NEWS_CUTOFF_MIN', formatIstMinutes24h(cfg.MORNING_NEWS_CUTOFF_MIN)],
    ['STAGE1_DRAFT_START_MIN', formatIstMinutes24h(cfg.STAGE1_DRAFT_START_MIN)],
    ['STAGE1_DRAFT_END_MIN', formatIstMinutes24h(cfg.STAGE1_DRAFT_END_MIN)],
    ['STAGE2_LOCK_START_MIN', formatIstMinutes24h(cfg.STAGE2_LOCK_START_MIN)],
    ['STAGE2_LOCK_END_MIN', formatIstMinutes24h(cfg.STAGE2_LOCK_END_MIN)],
    ['FALLBACK_LOCK_MIN', formatIstMinutes24h(cfg.FALLBACK_LOCK_MIN)],
    ['MARKET_OPEN_MIN', formatIstMinutes24h(cfg.MARKET_OPEN_MIN)],
    ['ENTRY_WINDOW_START_MIN', `${formatIstMinutes24h(cfg.ENTRY_WINDOW_START_MIN)}:00`],
    ['ENTRY_CHECK_GRACE_SEC', `+${cfg.ENTRY_CHECK_GRACE_SEC}s`],
    ['HARD_EXIT_MIN', formatIstMinutes24h(cfg.HARD_EXIT_MIN)],
    ['NIGHT_INGEST_INTERVAL_MIN', `${cfg.NIGHT_INGEST_INTERVAL_MIN} min`],
    ['MARKET_BAR_INTERVAL_MIN', `${cfg.MARKET_BAR_INTERVAL_MIN}-min bar`],

    // Caps, ranks, categories & score
    ['WATCHLIST_RANK', `rank ${cfg.WATCHLIST_RANK}`],
    ['STAGE1_MAX_DRAFTS', `max ${cfg.STAGE1_MAX_DRAFTS}`],
    ['MORNING_MAX_LOCKED', `up to ${cfg.MORNING_MAX_LOCKED}`],
    ['DAY_MAX_OPEN_TRADES', `max ${cfg.DAY_MAX_OPEN_TRADES} filled trades/day`],
    ['DAY_MAX_OPEN_RISK_PCT', `<= ${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% capital`],
    ['DAY_MAX_TRADES_PER_SECTOR', `max ${cfg.DAY_MAX_TRADES_PER_SECTOR} trades from any single sector`],
    ['VERIFIED_CATEGORIES_COUNT', `${cfg.VERIFIED_CATEGORIES_COUNT} Official Categories`],
    ['SCORE_MAX_TOTAL', `0-${cfg.SCORE_MAX_TOTAL} Score`],
    ['MIN_NEWS_SCORE', `>= ${cfg.MIN_NEWS_SCORE.toFixed(1)}`],
    ['SCORE_MAX_FRESHNESS', `Freshness ${cfg.SCORE_MAX_FRESHNESS.toFixed(1)}`],
    ['SCORE_MAX_SURPRISE', `Surprise ${cfg.SCORE_MAX_SURPRISE.toFixed(1)}`],
    ['SCORE_MAX_EARNINGS_IMPACT', `Earnings Impact ${cfg.SCORE_MAX_EARNINGS_IMPACT.toFixed(1)}`],
    ['SCORE_MAX_SECTOR_TAILWIND', `Sector Tailwind ${cfg.SCORE_MAX_SECTOR_TAILWIND.toFixed(1)}`],
    ['PARTLY_PRICED_MIN_SCORE', `score >= ${cfg.PARTLY_PRICED_MIN_SCORE.toFixed(1)}`],

    // Corporate actions
    ['BUYBACK_MIN_PREMIUM_PCT', `>= ${cfg.BUYBACK_MIN_PREMIUM_PCT}% premium`],
    ['SPECIAL_DIVIDEND_MIN_YIELD_PCT', `>= ${cfg.SPECIAL_DIVIDEND_MIN_YIELD_PCT}% yield`],

    // Market regime, safety & liquidity
    ['MARKET_FILTER_MIN_NIFTY_GAP_PCT', `${cfg.MARKET_FILTER_MIN_NIFTY_GAP_PCT.toFixed(1)}%`],
    ['MARKET_FILTER_NIFTY_GAP_UP_PCT', `+${cfg.MARKET_FILTER_NIFTY_GAP_UP_PCT.toFixed(1)}%`],
    ['MARKET_FILTER_MAX_INDIA_VIX', `India VIX > ${cfg.MARKET_FILTER_MAX_INDIA_VIX}`],
    ['CIRCUIT_LOCK_MIN_MOVE_PCT', `>= ${cfg.CIRCUIT_LOCK_MIN_MOVE_PCT}%`],
    ['MIN_TURNOVER_SKIP_CR', `Rs. ${cfg.MIN_TURNOVER_SKIP_CR} Cr`],
    ['MIN_DAILY_TURNOVER_CR', `${cfg.MIN_TURNOVER_SKIP_CR}-${cfg.MIN_DAILY_TURNOVER_CR} Cr`],

    // Priced-in & ATR multiples
    ['PRICED_IN_GAP_ATR_MULT', `${cfg.PRICED_IN_GAP_ATR_MULT}x ATR%`],
    ['NEWS_IGNORED_DROP_PCT (BUY)', `BUY gap <= ${cfg.NEWS_IGNORED_DROP_PCT.toFixed(1)}%`],
    ['NEWS_IGNORED_DROP_PCT (SELL)', `SELL news par gap >= +${Math.abs(cfg.NEWS_IGNORED_DROP_PCT).toFixed(1)}%`],
    ['POST_NEWS_MOVE_MAX_ATR', `move > ${cfg.POST_NEWS_MOVE_MAX_ATR}x ATR`],
    ['TEN_DAY_LOOKBACK_DAYS', `${cfg.TEN_DAY_LOOKBACK_DAYS}-day move`],
    ['TEN_DAY_IMPACT_LEFT_MAX_ATR', `${cfg.TEN_DAY_IMPACT_LEFT_MAX_ATR.toFixed(1)}-${cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR.toFixed(1)}x ATR`],
    ['TEN_DAY_PARTLY_PRICED_MAX_ATR', `> ${cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR.toFixed(1)}x ATR`],
    ['SELL_ALREADY_DROPPED_MAX_ATR', `${cfg.SELL_ALREADY_DROPPED_MAX_ATR}x ATR gira ho`],

    // Levels, R:R & execution
    ['ENTRY_ATR_OFFSET_MULT', `PreOpen +/- ${cfg.ENTRY_ATR_OFFSET_MULT}x ATR`],
    ['RISK_MIN_MAX_ATR_MULT', `${cfg.RISK_MIN_ATR_MULT}-${cfg.RISK_MAX_ATR_MULT}x ATR`],
    ['RISK_BASE_ATR_MULT', `Risk = ${cfg.RISK_BASE_ATR_MULT}x ATR`],
    ['TARGET_RISK_MULT', `Target = ${cfg.TARGET_RISK_MULT.toFixed(1)}x Risk`],
    ['TICK_SIZE', `Rs. ${cfg.TICK_SIZE.toFixed(2)}`],
    ['MIN_REAL_RR', `R:R >= ${cfg.MIN_REAL_RR.toFixed(1)}`],
    ['TRIGGER_CHASE_MAX_ATR_MULT', `|LTP - Entry| <= ${cfg.TRIGGER_CHASE_MAX_ATR_MULT}x ATR`],

    // Risk, costs & ledger
    ['DEFAULT_RISK_PCT', `${cfg.DEFAULT_RISK_PCT.toFixed(1)}%`],
    ['MAX_RISK_PCT', `max ${cfg.MAX_RISK_PCT.toFixed(1)}%`],
    ['DAY_MAX_SL_HITS', `${cfg.DAY_MAX_SL_HITS} SL hits`],
    ['DAY_MAX_LOSS_R', `${cfg.DAY_MAX_LOSS_R.toFixed(1)}R net loss`],
    ['DAY_MAX_LOSS_CAPITAL_PCT', `<= ${cfg.DAY_MAX_LOSS_CAPITAL_PCT}% capital`],
    ['COST_R', `${cfg.COST_R}R cost`],
    ['MIN_WINRATE_SAMPLE_SIZE', `min ${cfg.MIN_WINRATE_SAMPLE_SIZE} decided trades`],
    ['RETENTION_DAYS', `${cfg.RETENTION_DAYS}-day TTL`],
  ];

  if (cfg.LIVE_NEWS_ENABLED) {
    expectedInFullText.push(
      ['LIVE_ENTRY_START_MIN', formatIstMinutes24h(cfg.LIVE_ENTRY_START_MIN)],
      ['LIVE_ENTRY_END_MIN', formatIstMinutes24h(cfg.LIVE_ENTRY_END_MIN)],
      ['LIVE_MAX_DAILY_CALLS', `max ${cfg.LIVE_MAX_DAILY_CALLS}/day`]
    );
  } else {
    expectedInFullText.push(['LIVE_NEWS_ENABLED', 'LIVE_NEWS_ENABLED=false']);
  }

  for (const [key, expected] of expectedInFullText) {
    assert.ok(
      fullText.includes(expected),
      `Missing or mismatched config value in PDF for ${key}: expected "${expected}"`
    );
  }

  // Verify Aasan bhasa Hinglish lines ALSO pull directly from config (12h times + thresholds)
  const stage2StartTimeOnly = formatIstMinutes12h(cfg.STAGE2_LOCK_START_MIN).replace(/\s*(AM|PM)$/, '');
  const marketOpenTimeOnly = formatIstMinutes12h(cfg.MARKET_OPEN_MIN).replace(/\s*(AM|PM)$/, '');
  const expectedInAasanBhasa: Array<[string, string]> = [
    ['Aasan NIGHT_INGEST_START_MIN', formatIstMinutes12h(cfg.NIGHT_INGEST_START_MIN)],
    ['Aasan MORNING_NEWS_CUTOFF_MIN', formatIstMinutes12h(cfg.MORNING_NEWS_CUTOFF_MIN)],
    ['Aasan NIGHT_INGEST_INTERVAL_MIN', `har ${cfg.NIGHT_INGEST_INTERVAL_MIN} min`],
    ['Aasan STAGE2_LOCK_START_MIN', formatIstMinutes12h(cfg.STAGE2_LOCK_START_MIN)],
    ['Aasan STAGE2_LOCK_RANGE', `${stage2StartTimeOnly} se ${formatIstMinutes12h(cfg.STAGE2_LOCK_END_MIN)}`],
    ['Aasan FALLBACK_LOCK_MIN', formatIstMinutes12h(cfg.FALLBACK_LOCK_MIN)],
    ['Aasan MARKET_OPEN_MIN 5m candle', `${marketOpenTimeOnly} ke baad bani pehli 5m candle`],
    ['Aasan MORNING_MAX_LOCKED', `top ${cfg.MORNING_MAX_LOCKED}`],
    ['Aasan MIN_NEWS_SCORE', `${cfg.MIN_NEWS_SCORE.toFixed(1)} se kam`],
    ['Aasan MARKET_FILTER_MAX_INDIA_VIX', `> ${cfg.MARKET_FILTER_MAX_INDIA_VIX}`],
    ['Aasan POST_NEWS_MOVE_MAX_ATR', `> ${cfg.POST_NEWS_MOVE_MAX_ATR}x ATR`],
    ['Aasan PRICED_IN_GAP_ATR_MULT', `>= ${cfg.PRICED_IN_GAP_ATR_MULT}x ATR%`],
    [
      'Aasan TEN_DAY_MOVE_GUARD',
      `Pichle ${cfg.TEN_DAY_LOOKBACK_DAYS} din me stock news ki direction me pehle hi ${cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR}x ATR se zyada chal chuka ho to use chhod do; ${cfg.TEN_DAY_IMPACT_LEFT_MAX_ATR}x se ${cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR}x ATR ho to sirf score ${cfg.PARTLY_PRICED_MIN_SCORE} ya zyada par lo.`,
    ],
    ['Aasan MIN_REAL_RR', `1:${cfg.MIN_REAL_RR.toFixed(1)}`],
    ['Aasan ENTRY_CHECK_GRACE_SEC', `${cfg.ENTRY_CHECK_GRACE_SEC} sec delay`],
    ['Aasan HARD_EXIT_MIN', formatIstMinutes12h(cfg.HARD_EXIT_MIN)],
    ['Aasan DAY_MAX_OPEN_TRADES', `max ${cfg.DAY_MAX_OPEN_TRADES} trades fill`],
    ['Aasan DAY_MAX_OPEN_RISK_PCT', `total risk <= ${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% capital`],
    ['Aasan DAY_MAX_TRADES_PER_SECTOR', `ek sector se max ${cfg.DAY_MAX_TRADES_PER_SECTOR} trades`],
    ['Aasan DAY_MAX_SL_HITS', `${cfg.DAY_MAX_SL_HITS} SL hit`],
    ['Aasan DAY_MAX_LOSS_CAPITAL_PCT', `${Math.abs(cfg.DAY_MAX_LOSS_CAPITAL_PCT)}% capital nuksaan`],
    ['Aasan COST_R', `${cfg.COST_R}R cost`],
  ];

  for (const [key, expected] of expectedInAasanBhasa) {
    assert.ok(
      aasanText.includes(expected),
      `Missing or mismatched config value in Aasan bhasa for ${key}: expected "${expected}"`
    );
  }
}

test('Rules PDF contains every single NEWS_DESK_CONFIG value with zero WATCHL truncation', () => {
  const { fullText, aasanBhasaText } = captureRulesPdfText(NEWS_DESK_CONFIG);

  assert.equal(/WATCHL(?!IST)/i.test(fullText), false, 'PDF must never truncate WATCHLIST to WATCHL');
  assert.equal(fullText.includes('--'), false, 'PDF must never render double-negative signs like --2%');
  assert.ok(fullText.includes('WATCHLIST'), 'PDF must contain full WATCHLIST label');
  assert.ok(
    fullText.includes('Educational research only, SEBI registered advisory nahi.'),
    'Mandatory SEBI disclaimer footer must be present'
  );

  assertAllConfigValuesInPdf(NEWS_DESK_CONFIG, fullText, aasanBhasaText);
});

test('Rules PDF dynamically reflects mutated config values (proves zero hardcoded numbers)', () => {
  const mutated: NewsDeskQuantConfig = {
    ...NEWS_DESK_CONFIG,
    NIGHT_INGEST_START_MIN: 15 * 60 + 40, // 15:40
    MORNING_NEWS_CUTOFF_MIN: 8 * 60 + 35, // 08:35
    STAGE1_DRAFT_START_MIN: 8 * 60 + 35, // 08:35
    STAGE1_DRAFT_END_MIN: 9 * 60 + 9, // 09:09
    STAGE2_LOCK_START_MIN: 9 * 60 + 11, // 09:11
    STAGE2_LOCK_END_MIN: 9 * 60 + 13, // 09:13
    FALLBACK_LOCK_MIN: 9 * 60 + 17, // 09:17
    ENTRY_WINDOW_START_MIN: 9 * 60 + 21, // 09:21
    ENTRY_CHECK_GRACE_SEC: 45,
    LIVE_NEWS_ENABLED: true,
    LIVE_INGEST_START_MIN: 8 * 60 + 50, // 08:50
    LIVE_ENTRY_START_MIN: 9 * 60 + 35, // 09:35
    LIVE_ENTRY_END_MIN: 14 * 60 + 20, // 14:20
    HARD_EXIT_MIN: 15 * 60 + 10, // 15:10
    NIGHT_INGEST_INTERVAL_MIN: 12,
    MARKET_BAR_INTERVAL_MIN: 3,
    WATCHLIST_RANK: 888,
    STAGE1_MAX_DRAFTS: 18,
    MORNING_MAX_LOCKED: 8,
    LIVE_MAX_DAILY_CALLS: 4,
    DAY_MAX_OPEN_TRADES: 5,
    DAY_MAX_OPEN_RISK_PCT: 2.5,
    DAY_MAX_TRADES_PER_SECTOR: 3,
    MIN_NEWS_SCORE: 6.5,
    PARTLY_PRICED_MIN_SCORE: 8.5,
    BUYBACK_MIN_PREMIUM_PCT: 18,
    SPECIAL_DIVIDEND_MIN_YIELD_PCT: 4,
    MARKET_FILTER_MIN_NIFTY_GAP_PCT: -0.9,
    MARKET_FILTER_NIFTY_GAP_UP_PCT: 0.9,
    MARKET_FILTER_MAX_INDIA_VIX: 22,
    MIN_TURNOVER_SKIP_CR: 12,
    MIN_DAILY_TURNOVER_CR: 65,
    CIRCUIT_LOCK_MIN_MOVE_PCT: 4.8,
    PRICED_IN_GAP_ATR_MULT: 1.4,
    NEWS_IGNORED_DROP_PCT: -1.3,
    TEN_DAY_IMPACT_LEFT_MAX_ATR: 1.1,
    TEN_DAY_PARTLY_PRICED_MAX_ATR: 2.2,
    POST_NEWS_MOVE_MAX_ATR: 0.7,
    SELL_ALREADY_DROPPED_MAX_ATR: 2.4,
    TICK_SIZE: 0.1,
    ENTRY_ATR_OFFSET_MULT: 0.15,
    RISK_BASE_ATR_MULT: 0.45,
    RISK_MIN_ATR_MULT: 0.3,
    RISK_MAX_ATR_MULT: 0.65,
    TARGET_RISK_MULT: 1.8,
    MIN_REAL_RR: 1.7,
    TRIGGER_CHASE_MAX_ATR_MULT: 0.12,
    DEFAULT_RISK_PCT: 0.6,
    MAX_RISK_PCT: 1.2,
    DAY_MAX_SL_HITS: 4,
    DAY_MAX_LOSS_R: -2.5,
    DAY_MAX_LOSS_CAPITAL_PCT: -3,
    COST_R: 0.2,
    MIN_WINRATE_SAMPLE_SIZE: 25,
    RETENTION_DAYS: 120,
  };

  const { fullText, aasanBhasaText } = captureRulesPdfText(mutated);
  assertAllConfigValuesInPdf(mutated, fullText, aasanBhasaText);

  // Confirm old default numbers are not leaked when mutated
  assert.equal(fullText.includes('90-day TTL'), false, 'Old 90-day TTL must not remain hardcoded');
  assert.equal(fullText.includes('cleanup 09:23'), false, 'Old 09:23 cleanup must not remain hardcoded');
  assert.equal(fullText.includes('<= -2% capital'), false, 'Old -2% capital must not remain hardcoded');
  assert.equal(fullText.includes('0.12R cost'), false, 'Old 0.12R cost must not remain hardcoded');
});
