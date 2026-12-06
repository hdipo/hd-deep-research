import assert from 'node:assert/strict';
import {
  NEWS_DESK_CONFIG,
  formatIstMinutes24h,
  type NewsDeskQuantConfig,
} from '../server/newsDeskConfig.ts';
import {
  buildNewsDeskPdfSpecV2,
  isPdfV2SingleSourceEnabled,
  renderNewsDeskRulesV2PdfDocument,
} from '../src/utils/newsDeskPdfV2.ts';

let passed = 0;

function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('\n=== PART 3 TESTS: SINGLE-SOURCE NEWS DESK RULES PDF ===');

test('3.1: Flag PDF_V2_SINGLE_SOURCE_ENABLED defaults OFF', () => {
  assert.equal(isPdfV2SingleSourceEnabled(undefined), false);
  assert.equal(isPdfV2SingleSourceEnabled('false'), false);
  assert.equal(isPdfV2SingleSourceEnabled(''), false);
  assert.equal(isPdfV2SingleSourceEnabled('true'), true);
});

test('3.2: Top 4 boxes have clean single-line value + smaller sub-line (LOCK WINDOW & LIVE NEWS CAP exact)', () => {
  const { spec, renderedLines } = renderNewsDeskRulesV2PdfDocument(NEWS_DESK_CONFIG, {
    datePart: '2026-06-15',
    generatedLabel: 'Generated: 15 Jun 2026 IST',
  });
  assert.equal(spec.highlights.length, 4);

  const lockBox = spec.highlights.find((h) => h.label === 'LOCK WINDOW');
  assert.ok(lockBox);
  assert.equal(lockBox?.value, '09:12-09:14');
  assert.equal(lockBox?.subValue, 'fallback 09:16');

  const liveBox = spec.highlights.find((h) => h.label === 'LIVE NEWS CAP');
  assert.ok(liveBox);
  assert.equal(liveBox?.value, '09:30-14:30');
  assert.equal(liveBox?.subValue, 'max 2 per day');

  // Every highlight value and subValue stays on 1 clean line with zero newline/brackets mixed into value
  for (const box of spec.highlights) {
    assert.ok(!box.value.includes('\n'));
    assert.ok(!box.value.includes('('));
    assert.ok(box.subValue && box.subValue.length > 0);
  }

  // Full "WATCHLIST" word intact in rendered PDF lines (never clipped to "WATCHLIS" or similar)
  const joined = renderedLines.join('\n');
  assert.ok(joined.includes('WATCHLIST'), 'Complete WATCHLIST word must appear in rendered PDF');
  assert.ok(!/\bWATCHLIS\b/.test(joined), 'WATCHLIST must never be clipped');
});

test('3.3: Point 2 & Point 4 exact Hinglish sentences + every rule has a Hinglish simpleNote', () => {
  const spec = buildNewsDeskPdfSpecV2(NEWS_DESK_CONFIG, { datePart: '2026-06-15' });
  assert.equal(spec.rules.length, 6);

  for (const rule of spec.rules) {
    assert.ok(rule.simpleNote && rule.simpleNote.trim().length > 20, `Missing Hinglish note on ${rule.category}`);
  }

  const point2 = spec.rules[1];
  assert.ok(
    point2.simpleNote?.includes(
      '9:16 AM par bachi calls 9:15 ke open price se lock hoti hain; phir bhi jo lock na ho wo hat jati hain.'
    ),
    `Unexpected Point 2 note: ${point2.simpleNote}`
  );

  const point4 = spec.rules[3];
  assert.ok(
    point4.simpleNote?.includes(
      'Pichle 10 din me stock news ki direction me pehle hi 2x ATR se zyada chal chuka ho to chhod do; 1x-2x ATR ho to sirf score 8+ par lo.'
    ),
    `Unexpected Point 4 note: ${point4.simpleNote}`
  );
});

test('3.4: EVERY News Desk v3.1.1 config value appears in rendered PDF text (default config)', () => {
  const cfg = NEWS_DESK_CONFIG;
  const { renderedLines } = renderNewsDeskRulesV2PdfDocument(cfg, { datePart: '2026-06-15' });
  const fullText = renderedLines.join(' ');

  const requiredConfigTokens: Array<[string, string]> = [
    ['NIGHT_INGEST_START_MIN', formatIstMinutes24h(cfg.NIGHT_INGEST_START_MIN)],
    ['MORNING_NEWS_CUTOFF_MIN', formatIstMinutes24h(cfg.MORNING_NEWS_CUTOFF_MIN)],
    ['STAGE1_DRAFT_START_MIN', formatIstMinutes24h(cfg.STAGE1_DRAFT_START_MIN)],
    ['STAGE1_DRAFT_END_MIN', formatIstMinutes24h(cfg.STAGE1_DRAFT_END_MIN)],
    ['STAGE2_LOCK_START_MIN', formatIstMinutes24h(cfg.STAGE2_LOCK_START_MIN)],
    ['STAGE2_LOCK_END_MIN', formatIstMinutes24h(cfg.STAGE2_LOCK_END_MIN)],
    ['FALLBACK_LOCK_MIN', formatIstMinutes24h(cfg.FALLBACK_LOCK_MIN)],
    ['MARKET_OPEN_MIN', formatIstMinutes24h(cfg.MARKET_OPEN_MIN)],
    ['ENTRY_WINDOW_START_MIN', formatIstMinutes24h(cfg.ENTRY_WINDOW_START_MIN)],
    ['ENTRY_WINDOW_END_MIN', formatIstMinutes24h(cfg.ENTRY_WINDOW_END_MIN)],
    ['LIVE_INGEST_START_MIN', formatIstMinutes24h(cfg.LIVE_INGEST_START_MIN)],
    ['LIVE_ENTRY_START_MIN', formatIstMinutes24h(cfg.LIVE_ENTRY_START_MIN)],
    ['LIVE_ENTRY_END_MIN', formatIstMinutes24h(cfg.LIVE_ENTRY_END_MIN)],
    ['HARD_EXIT_MIN', formatIstMinutes24h(cfg.HARD_EXIT_MIN)],
    ['CALL_EXPIRE_MIN', formatIstMinutes24h(cfg.CALL_EXPIRE_MIN)],
    ['NIGHTLY_CLOSER_IST', formatIstMinutes24h(cfg.NIGHTLY_CLOSER_IST_HOUR * 60 + cfg.NIGHTLY_CLOSER_IST_MIN)],
    ['WAIT_LIST_EXPIRY_IST', formatIstMinutes24h(cfg.WAIT_LIST_EXPIRY_IST_HOUR * 60 + cfg.WAIT_LIST_EXPIRY_IST_MIN)],
    ['NIGHT_INGEST_INTERVAL_MIN', String(cfg.NIGHT_INGEST_INTERVAL_MIN)],
    ['MARKET_BAR_INTERVAL_MIN', String(cfg.MARKET_BAR_INTERVAL_MIN)],
    ['WATCHLIST_RANK', String(cfg.WATCHLIST_RANK)],
    ['STAGE1_MAX_DRAFTS', String(cfg.STAGE1_MAX_DRAFTS)],
    ['MORNING_MAX_LOCKED', String(cfg.MORNING_MAX_LOCKED)],
    ['LIVE_MAX_DAILY_CALLS', String(cfg.LIVE_MAX_DAILY_CALLS)],
    ['SUGGESTED_MAX_DAILY_TRADES', String(cfg.SUGGESTED_MAX_DAILY_TRADES)],
    ['VERIFIED_CATEGORIES_COUNT', String(cfg.VERIFIED_CATEGORIES_COUNT)],
    ['SCORE_MAX_FRESHNESS', cfg.SCORE_MAX_FRESHNESS.toFixed(1)],
    ['SCORE_MAX_SURPRISE', cfg.SCORE_MAX_SURPRISE.toFixed(1)],
    ['SCORE_MAX_EARNINGS_IMPACT', cfg.SCORE_MAX_EARNINGS_IMPACT.toFixed(1)],
    ['SCORE_MAX_SECTOR_TAILWIND', cfg.SCORE_MAX_SECTOR_TAILWIND.toFixed(1)],
    ['SCORE_MAX_TOTAL', String(cfg.SCORE_MAX_TOTAL)],
    ['MIN_NEWS_SCORE', cfg.MIN_NEWS_SCORE.toFixed(1)],
    ['PARTLY_PRICED_MIN_SCORE', cfg.PARTLY_PRICED_MIN_SCORE.toFixed(1)],
    ['TEN_DAY_LOOKBACK_DAYS', String(cfg.TEN_DAY_LOOKBACK_DAYS)],
    ['BUYBACK_MIN_PREMIUM_PCT', `${cfg.BUYBACK_MIN_PREMIUM_PCT}%`],
    ['SPECIAL_DIVIDEND_MIN_YIELD_PCT', `${cfg.SPECIAL_DIVIDEND_MIN_YIELD_PCT}%`],
    ['MARKET_FILTER_MIN_NIFTY_GAP_PCT', `${cfg.MARKET_FILTER_MIN_NIFTY_GAP_PCT.toFixed(1)}%`],
    ['MARKET_FILTER_NIFTY_GAP_UP_PCT', `+${cfg.MARKET_FILTER_NIFTY_GAP_UP_PCT.toFixed(1)}%`],
    ['MARKET_FILTER_MAX_INDIA_VIX', String(cfg.MARKET_FILTER_MAX_INDIA_VIX)],
    ['MIN_TURNOVER_SKIP_CR', String(cfg.MIN_TURNOVER_SKIP_CR)],
    ['MIN_DAILY_TURNOVER_CR', String(cfg.MIN_DAILY_TURNOVER_CR)],
    ['CIRCUIT_LOCK_MIN_MOVE_PCT', `${cfg.CIRCUIT_LOCK_MIN_MOVE_PCT}%`],
    ['PRICED_IN_GAP_ATR_MULT', `${cfg.PRICED_IN_GAP_ATR_MULT}x`],
    ['NEWS_IGNORED_DROP_PCT', `${cfg.NEWS_IGNORED_DROP_PCT.toFixed(1)}%`],
    ['TEN_DAY_IMPACT_LEFT_MAX_ATR', `${cfg.TEN_DAY_IMPACT_LEFT_MAX_ATR.toFixed(1)}`],
    ['TEN_DAY_PARTLY_PRICED_MAX_ATR', `${cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR.toFixed(1)}`],
    ['POST_NEWS_MOVE_MAX_ATR', `${cfg.POST_NEWS_MOVE_MAX_ATR}x`],
    ['SELL_ALREADY_DROPPED_MAX_ATR', `${cfg.SELL_ALREADY_DROPPED_MAX_ATR}x`],
    ['TICK_SIZE', cfg.TICK_SIZE.toFixed(2)],
    ['ENTRY_ATR_OFFSET_MULT', `${cfg.ENTRY_ATR_OFFSET_MULT}x`],
    ['RISK_BASE_ATR_MULT', `${cfg.RISK_BASE_ATR_MULT}x`],
    ['RISK_MIN_ATR_MULT', `${cfg.RISK_MIN_ATR_MULT}`],
    ['RISK_MAX_ATR_MULT', `${cfg.RISK_MAX_ATR_MULT}x`],
    ['TARGET_RISK_MULT', `${cfg.TARGET_RISK_MULT.toFixed(1)}x`],
    ['MIN_REAL_RR', cfg.MIN_REAL_RR.toFixed(1)],
    ['LIVE_SL_ATR_OFFSET_MULT', `${cfg.LIVE_SL_ATR_OFFSET_MULT}x`],
    ['LIVE_MISSED_MOVE_ATR_MULT', `${cfg.LIVE_MISSED_MOVE_ATR_MULT}x`],
    ['TRIGGER_CHASE_MAX_ATR_MULT', `${cfg.TRIGGER_CHASE_MAX_ATR_MULT}x`],
    ['PRE_0920_SPIKE_MAX_TARGET_PCT', `${cfg.PRE_0920_SPIKE_MAX_TARGET_PCT}%`],
    ['DEFAULT_RISK_PCT', `${cfg.DEFAULT_RISK_PCT.toFixed(1)}%`],
    ['MAX_RISK_PCT', `${cfg.MAX_RISK_PCT.toFixed(1)}%`],
    ['DAY_MAX_SL_HITS', String(cfg.DAY_MAX_SL_HITS)],
    ['DAY_MAX_LOSS_R', `${cfg.DAY_MAX_LOSS_R.toFixed(1)}R`],
    ['DAY_MAX_LOSS_CAPITAL_PCT', `${cfg.DAY_MAX_LOSS_CAPITAL_PCT}%`],
    ['COST_R', `${cfg.COST_R}R`],
    ['MIN_WINRATE_SAMPLE_SIZE', String(cfg.MIN_WINRATE_SAMPLE_SIZE)],
    ['RETENTION_DAYS', String(cfg.RETENTION_DAYS)],
    ['PIPELINE_SCHEDULER_STALE_MIN', String(cfg.PIPELINE_SCHEDULER_STALE_MIN)],
    ['PIPELINE_TOP_REJECTS_LIMIT', String(cfg.PIPELINE_TOP_REJECTS_LIMIT)],
    ['DEBUG_COUNTER_TTL_DAYS', String(cfg.DEBUG_COUNTER_TTL_DAYS)],
  ];

  for (const [key, expected] of requiredConfigTokens) {
    assert.ok(
      fullText.includes(expected),
      `Config key ${key} (expected "${expected}") was NOT found in rendered PDF text`
    );
  }
});

test('3.5: Mutated config propagates 100% into PDF (proves ZERO hardcoded numbers)', () => {
  const mutated: NewsDeskQuantConfig = {
    ...NEWS_DESK_CONFIG,
    STAGE2_LOCK_START_MIN: 9 * 60 + 13,
    STAGE2_LOCK_END_MIN: 9 * 60 + 15,
    FALLBACK_LOCK_MIN: 9 * 60 + 18,
    LIVE_MAX_DAILY_CALLS: 4,
    MORNING_MAX_LOCKED: 7,
    MIN_NEWS_SCORE: 6.5,
    PARTLY_PRICED_MIN_SCORE: 8.5,
    TEN_DAY_LOOKBACK_DAYS: 12,
    TEN_DAY_PARTLY_PRICED_MAX_ATR: 2.5,
    RETENTION_DAYS: 120,
    DAY_MAX_SL_HITS: 4,
    DAY_MAX_LOSS_CAPITAL_PCT: -3,
    COST_R: 0.15,
    MIN_WINRATE_SAMPLE_SIZE: 25,
    PIPELINE_SCHEDULER_STALE_MIN: 45,
    DEBUG_COUNTER_TTL_DAYS: 14,
  };

  const { spec, renderedLines } = renderNewsDeskRulesV2PdfDocument(mutated, {
    datePart: '2026-06-15',
  });
  const fullText = renderedLines.join(' ');

  assert.equal(spec.highlights[1].value, '09:13-09:15');
  assert.equal(spec.highlights[1].subValue, 'fallback 09:18');
  assert.equal(spec.highlights[2].subValue, 'max 4 per day');
  assert.equal(spec.highlights[3].subValue, '120-day TTL');

  for (const token of ['9:18 AM', 'top 7', '6.5', '8.5+', 'Pichle 12 din', '2.5x ATR', '120-day', '4 SL hits', '-3%', '0.15R', '25 decided', '45 min', '14-day']) {
    assert.ok(fullText.includes(token), `Mutated config token "${token}" missing from PDF`);
  }
});

console.log(`\nALL PART 3 TESTS PASSED (${passed} test groups).\n`);
