import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatNewsCardLevelV2,
  formatNewsRankV2,
  getNewsUiV2StatusStyle,
  isUiV2Enabled,
  UI_V2_CONFIG,
} from '../src/utils/newsUiV2Config.ts';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running PART 8 UI V2 (News Tab Mobile-First) tests...');

test('8.1: UI_V2_ENABLED defaults OFF & central config constants match 360-412px, min 14px text, min 44px buttons', () => {
  assert.equal(isUiV2Enabled(undefined, {}), false);
  assert.equal(isUiV2Enabled(undefined, { UI_V2_ENABLED: 'false' }), false);
  assert.equal(isUiV2Enabled(undefined, { VITE_UI_V2_ENABLED: 'false' }), false);
  assert.equal(isUiV2Enabled(undefined, { UI_V2_ENABLED: 'true' }), true);
  assert.equal(isUiV2Enabled(undefined, { VITE_UI_V2_ENABLED: 'true' }), true);

  assert.equal(UI_V2_CONFIG.MOBILE_MIN_WIDTH_PX, 360);
  assert.equal(UI_V2_CONFIG.MOBILE_MAX_WIDTH_PX, 412);
  assert.equal(UI_V2_CONFIG.MIN_TEXT_PX, 14);
  assert.equal(UI_V2_CONFIG.MIN_BUTTON_PX, 44);
  assert.equal(UI_V2_CONFIG.SCOPE_INITIAL, 'news');
});

test('8.2: Semantic colors map strictly (green=hold/target, red=SL/stop, yellow=watch, blue=info)', () => {
  assert.equal(getNewsUiV2StatusStyle('TARGET_HIT').semanticColor, 'green');
  assert.equal(getNewsUiV2StatusStyle('TRIGGERED').semanticColor, 'green');
  assert.equal(getNewsUiV2StatusStyle('SL_HIT').semanticColor, 'red');
  assert.equal(getNewsUiV2StatusStyle('WATCHLIST').semanticColor, 'yellow');
  assert.equal(getNewsUiV2StatusStyle('PENDING').semanticColor, 'yellow');
  assert.equal(getNewsUiV2StatusStyle('CLOSED_1515').semanticColor, 'blue');
});

test('8.3: Card level & rank formatters preserve Pending 09:12 and DATA NOT AVAILABLE (zero mock)', () => {
  assert.equal(formatNewsCardLevelV2({ status: 'WATCHLIST' }, null), '09:12');
  assert.equal(formatNewsCardLevelV2({ status: 'PENDING' }, 1450.5), '₹1,451');
  assert.equal(formatNewsCardLevelV2({ status: 'PENDING' }, 425.5), '₹425.50');
  assert.equal(formatNewsCardLevelV2({ status: 'PENDING' }, null), 'DATA NOT AVAILABLE');

  assert.equal(formatNewsRankV2({ status: 'WATCHLIST', rank: 999 }), 'WL');
  assert.equal(formatNewsRankV2({ status: 'PENDING', rank: 1 }), '#1');
});

test('8.4: NewsDeskUiV2 enforces min 14px text, min 44px buttons, dark mode, bottom sheet & zero horizontal overflow', () => {
  const uiV2Source = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'components', 'NewsDeskUiV2.tsx'),
    'utf-8'
  );

  // Zero sub-14px text classes in UI V2 component
  const forbiddenSmallText = uiV2Source.match(/\btext-\[(?:[0-9]|1[0-3])(?:\.\d+)?px\]|\btext-xs\b/g);
  assert.equal(
    forbiddenSmallText,
    null,
    `Found text smaller than 14px in NewsDeskUiV2.tsx: ${JSON.stringify(forbiddenSmallText)}`
  );

  // Min 44px touch targets present
  assert.ok(uiV2Source.includes('min-h-[44px]'), 'Expected min-h-[44px] buttons in NewsDeskUiV2');

  // Dark mode classes & zero horizontal clipping
  assert.ok(uiV2Source.includes('dark:bg-[#131A26]'), 'Expected dark mode support');
  assert.ok(uiV2Source.includes('overflow-x-hidden'), 'Expected overflow-x-hidden guard');

  // Bottom sheet Details modal present
  assert.ok(uiV2Source.includes('Close details bottom sheet'), 'Expected Details bottom sheet');
  assert.ok(uiV2Source.includes('rounded-t-3xl'), 'Expected mobile bottom sheet styling');
});

test('8.5: AppUpdateBanner supports compact dismissible strip scoped ONLY to News tab when UI_V2_ENABLED is ON', () => {
  const bannerSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'components', 'AppUpdateBanner.tsx'),
    'utf-8'
  );
  const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src', 'App.tsx'), 'utf-8');

  assert.ok(bannerSource.includes('compactStrip'), 'Expected compactStrip prop in AppUpdateBanner');
  assert.ok(
    bannerSource.includes('Dismiss APK banner'),
    'Expected dismissible APK banner button in compact strip'
  );
  assert.ok(
    appSource.includes("compactStrip={activeTab === 'news_desk' && isUiV2Enabled()}"),
    'Expected compactStrip gated strictly to News tab + UI_V2_ENABLED'
  );
});

console.log(`ALL PART 8 TESTS PASSED (${passed}/5 test groups).`);
