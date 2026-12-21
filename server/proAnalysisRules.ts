import type {
  DeepResearchPurpose,
  ExistingHoldingInput,
  HorizonAnalysis,
  ParameterStatus,
  PositionActionCode,
  PositionAuditSummary,
  PositionAveragePlan,
  RsiEntryStatus,
  SectionRiskSnapshot,
  SectorFundamentalItem,
  SuitabilityTag,
  SwingMarket,
  TradingSection,
  TrendBreakdown,
} from '../src/types.ts';
import { getNseTickSize } from './newsDeskConfig.ts';

export const KAB_EXIT_RULE_EXACT =
  'Book 30% profit at Target 1 and trail Stoploss up by 50% towards Entry to lock gains.';

export const LONG_TERM_EXIT_RULE_EXACT =
  'Book 30% profit at Target 1 (+1.5R) and trail Stoploss to Breakeven + Charges (Entry × 1.005, never moves down).';

export const SWING_EXIT_RULE_EXACT =
  'Book 30% profit at Target 1 (+1.5R) and trail Stoploss to Breakeven + Charges (Entry × 1.005, never moves down).';

export const DATA_NOT_AVAILABLE = 'DATA NOT AVAILABLE';

// Official 6-digit BSE scrip codes mapped to BSE-only Yahoo tickers (never mixed with NSE .NS)
export const BSE_SCRIP_CODE_MAP: Record<
  string,
  { bseYahooSymbol: string; companyName: string; sector: string; ticker: string }
> = {
  '500180': { bseYahooSymbol: 'HDFCBANK.BO', companyName: 'HDFC Bank Ltd', sector: 'Banking', ticker: 'HDFCBANK' },
  '500325': { bseYahooSymbol: 'RELIANCE.BO', companyName: 'Reliance Industries Ltd', sector: 'Energy & Telecom', ticker: 'RELIANCE' },
  '532174': { bseYahooSymbol: 'ICICIBANK.BO', companyName: 'ICICI Bank Ltd', sector: 'Banking', ticker: 'ICICIBANK' },
  '532540': { bseYahooSymbol: 'TCS.BO', companyName: 'Tata Consultancy Services Ltd', sector: 'IT Services', ticker: 'TCS' },
  '500112': { bseYahooSymbol: 'SBIN.BO', companyName: 'State Bank of India', sector: 'PSU Banking', ticker: 'SBIN' },
  '500209': { bseYahooSymbol: 'INFY.BO', companyName: 'Infosys Ltd', sector: 'IT Services', ticker: 'INFY' },
  '532215': { bseYahooSymbol: 'AXISBANK.BO', companyName: 'Axis Bank Ltd', sector: 'Banking', ticker: 'AXISBANK' },
  '500247': { bseYahooSymbol: 'KOTAKBANK.BO', companyName: 'Kotak Mahindra Bank Ltd', sector: 'Banking', ticker: 'KOTAKBANK' },
  '500034': { bseYahooSymbol: 'BAJFINANCE.BO', companyName: 'Bajaj Finance Ltd', sector: 'NBFC', ticker: 'BAJFINANCE' },
  '500510': { bseYahooSymbol: 'LT.BO', companyName: 'Larsen & Toubro Ltd', sector: 'Infrastructure & EPC', ticker: 'LT' },
  '500875': { bseYahooSymbol: 'ITC.BO', companyName: 'ITC Ltd', sector: 'FMCG & Consumer', ticker: 'ITC' },
  '532454': { bseYahooSymbol: 'BHARTIARTL.BO', companyName: 'Bharti Airtel Ltd', sector: 'Telecom', ticker: 'BHARTIARTL' },
  '500520': { bseYahooSymbol: 'M&M.BO', companyName: 'Mahindra & Mahindra Ltd', sector: 'Automobile', ticker: 'M&M' },
  '524715': { bseYahooSymbol: 'SUNPHARMA.BO', companyName: 'Sun Pharmaceutical Industries', sector: 'Pharma', ticker: 'SUNPHARMA' },
  '500696': { bseYahooSymbol: 'HINDUNILVR.BO', companyName: 'Hindustan Unilever Ltd', sector: 'FMCG', ticker: 'HINDUNILVR' },
  '532281': { bseYahooSymbol: 'HCLTECH.BO', companyName: 'HCL Technologies Ltd', sector: 'IT Services', ticker: 'HCLTECH' },
  '500049': { bseYahooSymbol: 'BEL.BO', companyName: 'Bharat Electronics Ltd', sector: 'Defence & Aerospace', ticker: 'BEL' },
  '541154': { bseYahooSymbol: 'HAL.BO', companyName: 'Hindustan Aeronautics Ltd', sector: 'Aerospace & Defence', ticker: 'HAL' },
  '500470': { bseYahooSymbol: 'TATASTEEL.BO', companyName: 'Tata Steel Ltd', sector: 'Metals & Steel', ticker: 'TATASTEEL' },
  '500114': { bseYahooSymbol: 'TITAN.BO', companyName: 'Titan Company Ltd', sector: 'Consumer & Jewellery', ticker: 'TITAN' },
};

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

function fmtCurr(val: number, curr: '₹' = '₹'): string {
  return `${curr}${val.toLocaleString('en-IN', {
    maximumFractionDigits: 2,
  })}`;
}

export interface CoreRiskMetricsInput {
  currency: '₹';
  currentPrice: number;
  ema20: number;
  ema50: number;
  ema200: number;
  rsi14: number;
  macdHist: number;
  atr14: number;
  atrPct: number;
  avgWeeklyMovePct: number;
  volumeRatio: number;
  low10: number;
  pivotLows: number[];
  fiftyTwoWeekHigh: number;
  ret1Y: number;
  ema200SlopePct: number;
}

export interface CoreFundamentalInput {
  roePct: number | null;
  rocePct?: number | null;
  revenueGrowthPct: number | null;
  earningsGrowthPct: number | null;
  debtToEquityRatio: number | null;
  profitMarginPct: number | null;
  operatingMarginPct?: number | null;
  operatingCashflowCr?: number | null;
  freeCashflowCr?: number | null;
  returnOnAssetsPct?: number | null;
  grossNpaPct?: number | null;
  netNpaPct?: number | null;
  capitalAdequacyPct?: number | null;
  trailingPe: number | null;
  priceToBook: number | null;
}

export function roundUpToNseTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  const tick = getNseTickSize(price);
  return r2(Math.ceil((price - 1e-9) / tick) * tick);
}

export function roundDownToNseTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  const tick = getNseTickSize(price);
  return r2(Math.floor((price + 1e-9) / tick) * tick);
}

// ============================================================================
// STEP 4: Trailing Stoploss Formulas (applied once on T1 hit, never moves down)
// ============================================================================
export function computeTrailingSlAfterT1(
  entryMid: number,
  strictSl: number,
  currentSl?: number
): number {
  const rawTrailed = r2(strictSl + 0.5 * (entryMid - strictSl));
  const floorSl =
    typeof currentSl === 'number' && Number.isFinite(currentSl)
      ? Math.max(strictSl, currentSl)
      : strictSl;
  return r2(Math.max(floorSl, rawTrailed));
}

/**
 * Long Term P0 Upgrade: Breakeven + Charges trailing SL after T1 (+1.5R) hits.
 * Formula: roundUpToNseTick(entryPriceRef * 1.005), strictly monotonic (never lowers an existing trailed SL).
 */
export function computeLongTermTrailingSlAfterT1(
  entryPriceRef: number,
  strictSl: number,
  currentSl?: number
): number {
  const breakevenSl = roundUpToNseTick(entryPriceRef * 1.005);
  const floorSl =
    typeof currentSl === 'number' && Number.isFinite(currentSl)
      ? Math.max(strictSl, currentSl)
      : strictSl;
  return r2(Math.max(floorSl, breakevenSl));
}

/**
 * Swing (1W–2M) P0 Upgrade: Breakeven + Charges trailing SL after T1 (+1.5R) hits.
 * Formula: roundUpToNseTick(entryPriceRef * 1.005), strictly monotonic (never lowers an existing trailed SL).
 */
export function computeSwingTrailingSlAfterT1(
  entryPriceRef: number,
  strictSl: number,
  currentSl?: number
): number {
  const breakevenSl = roundUpToNseTick(entryPriceRef * 1.005);
  const floorSl =
    typeof currentSl === 'number' && Number.isFinite(currentSl)
      ? Math.max(strictSl, currentSl)
      : strictSl;
  return r2(Math.max(floorSl, breakevenSl));
}

export function computeCallAccuracyScore(params: {
  hdRating: number;
  passCount: number;
  totalChecks: number;
  rrValue: number;
  volumeRatio?: number;
  catalystBoost?: number;
}): number {
  const total = Math.max(1, params.totalChecks || 8);
  const passFrac = Math.max(0, Math.min(1, (params.passCount || 0) / total));
  const ratingPart = Math.max(0, Math.min(10, params.hdRating || 0)) * 5.2; // up to 52
  const checksPart = passFrac * 24; // up to 24
  const rrPart = Math.max(0, Math.min(4.0, params.rrValue || 0)) * 3.5; // up to 14
  const volPart =
    typeof params.volumeRatio === 'number' && Number.isFinite(params.volumeRatio)
      ? params.volumeRatio >= 1.5
        ? 4
        : params.volumeRatio >= 1.15
          ? 2.5
          : params.volumeRatio >= 0.9
            ? 1
            : 0
      : 1.5;
  const catPart = Math.max(-4, Math.min(5, params.catalystBoost ?? 0));
  return Math.max(55, Math.min(98, Math.round(ratingPart + checksPart + rrPart + volPart + catPart)));
}

// ============================================================================
// STEPS 2, 3, 4, 5: Unified Strict RSI Entry, ATR Stoploss, Targets & Validation
// ============================================================================
export function computeProRiskLevels(
  m: CoreRiskMetricsInput,
  section: TradingSection
): SectionRiskSnapshot {
  const p = m.currentPrice;
  const distFromEma20Pct = m.ema20 > 0 ? Math.abs((p - m.ema20) / m.ema20) * 100 : 100;
  const signedDist20Pct = m.ema20 > 0 ? ((p - m.ema20) / m.ema20) * 100 : 100;
  const distFromEma50Pct = m.ema50 > 0 ? ((p - m.ema50) / m.ema50) * 100 : 100;

  // STEP 2: Strict RSI & Entry Zone Rules (separate Entry Zone from BUY Signal)
  let entryMin: number;
  let entryMax: number;
  let rsiEntryStatus: RsiEntryStatus;
  let actionLabel: string;
  let buySignalAllowed: boolean;

  if (section === 'long_term') {
    // P1 Long-Term Compounder Accumulation Zone: 50-EMA to 20-EMA zone with RSI 40–66
    const inLtAccumZone =
      (m.ema50 > 0 && p >= m.ema50 * 0.98 && distFromEma50Pct <= 8.0) ||
      (m.ema20 > 0 && signedDist20Pct >= -1.0 && signedDist20Pct <= 4.0);

    if (m.rsi14 > 66) {
      entryMin = r2(m.ema20 * 0.99);
      entryMax = r2(m.ema20 * 1.02);
      rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
      actionLabel = 'WAIT (RSI > 66 · Pullback into 20–50 EMA Zone)';
      buySignalAllowed = false;
    } else if (m.rsi14 < 40) {
      entryMin = r2(m.ema50 > 0 ? m.ema50 * 0.99 : m.ema20 * 0.99);
      entryMax = r2(m.ema20 * 1.02);
      rsiEntryStatus = 'NO_FRESH_BUY_LOW_RSI';
      actionLabel = 'No Fresh BUY (RSI < 40)';
      buySignalAllowed = false;
    } else if (inLtAccumZone) {
      entryMin = r2(p * 0.995);
      entryMax = r2(p * 1.005);
      rsiEntryStatus = 'CMP_ENTRY_ALLOWED';
      actionLabel = 'CMP Entry Allowed (50–20 EMA Zone)';
      buySignalAllowed = true;
    } else {
      entryMin = r2(m.ema20 * 0.99);
      entryMax = r2(m.ema20 * 1.02);
      rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
      actionLabel = 'Wait for Pullback into 50–20 EMA Zone';
      buySignalAllowed = false;
    }
  } else if (m.rsi14 > 68) {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'Wait for Pullback near 20 EMA';
    buySignalAllowed = false;
  } else if (m.rsi14 > 65 && m.rsi14 <= 68) {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'WAIT_RSI_65_68';
    actionLabel = 'WAIT (RSI 65–68 · Pullback near 20 EMA)';
    buySignalAllowed = false;
  } else if (m.rsi14 < 45) {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'NO_FRESH_BUY_LOW_RSI';
    actionLabel = 'No Fresh BUY (RSI < 45)';
    buySignalAllowed = false;
  } else if (signedDist20Pct >= -0.8 && signedDist20Pct <= 3.0) {
    entryMin = r2(p * 0.995);
    entryMax = r2(p * 1.005);
    rsiEntryStatus = 'CMP_ENTRY_ALLOWED';
    actionLabel = 'CMP Entry Allowed';
    buySignalAllowed = true;
  } else if (signedDist20Pct < -0.8) {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'Below 20 EMA — Wait for Reclaim';
    buySignalAllowed = false;
  } else {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'Wait for Pullback near 20 EMA';
    buySignalAllowed = false;
  }

  const rawEntryLow = Math.min(entryMin, entryMax);
  const rawEntryHigh = Math.max(entryMin, entryMax);
  const entryLow = section === 'swing' ? roundDownToNseTick(rawEntryLow) : rawEntryLow;
  const entryHigh =
    section === 'swing'
      ? Math.max(entryLow, roundUpToNseTick(rawEntryHigh))
      : rawEntryHigh;
  const entryMid = r2((entryLow + entryHigh) / 2);

  // STEP 3: Exact ATR Stoploss Formula (anchor ATR & cushion to EntryMid when waiting for pullback)
  const isPullbackAnchored =
    rsiEntryStatus === 'WAIT_PULLBACK_EMA20' || rsiEntryStatus === 'WAIT_RSI_65_68';
  const atrRefPrice = isPullbackAnchored && entryMid > 0 ? entryMid : p;
  const atrRs = r2(atrRefPrice * (m.atrPct / 100));
  const swingPivot = m.pivotLows.length > 0 ? m.pivotLows[0] : m.low10;
  const preliminarySl = r2(Math.min(swingPivot, m.ema20) - 0.5 * atrRs);
  const swingLowRef = isPullbackAnchored ? Math.min(m.low10, entryMid) : m.low10;
  const swingLowSl = r2(swingLowRef * 0.985);
  const baseStopLoss = r2(Math.min(preliminarySl, swingLowSl));

  // Long Term (6M–5Y) compounders must NOT receive ultra-tight 3–5% short-term swing SLs;
  // anchor to 50 EMA support with at least an 8% structural cushion so normal weekly noise doesn't shake out winners.
  const ltEma50Sl = m.ema50 > 0 ? r2(m.ema50 * 0.98 - 0.5 * atrRs) : baseStopLoss;
  const ltMinCushionSl = r2(entryMid * 0.92);
  // Swing (1W–2M) P1 SL Cushion & Risk Cap: minimum 3.5% noise cushion, NSE tiered tick-rounded; reject if structural SL > 9.0%
  const swingMinCushionSl = r2(entryMid * 0.965);
  const swingPreTickSl = r2(Math.min(baseStopLoss, swingMinCushionSl));
  const swingTickSl = roundDownToNseTick(swingPreTickSl);
  const stopLoss =
    section === 'long_term'
      ? r2(Math.min(baseStopLoss, ltEma50Sl, ltMinCushionSl))
      : section === 'swing'
        ? swingTickSl
        : baseStopLoss;

  const swingRiskPct =
    section === 'swing' && entryMid > 0
      ? ((entryMid - stopLoss) / entryMid) * 100
      : 0;
  const swingSlTooWide = section === 'swing' && swingRiskPct > 9.0;

  const slLogic =
    section === 'long_term' && stopLoss < baseStopLoss
      ? `Long Term Structural Support: min(50 EMA ${fmtCurr(m.ema50, m.currency)} − 0.5×ATR, −8% Compounder Cushion; ATR ${fmtCurr(atrRs, m.currency)})`
      : section === 'swing' && swingMinCushionSl < baseStopLoss
        ? `Swing Structural Support: −3.5% Min Noise Cushion (${fmtCurr(stopLoss, m.currency)}, NSE tick-rounded; ATR ${fmtCurr(atrRs, m.currency)})`
        : stopLoss <= swingLowSl && swingLowSl < preliminarySl
          ? `10D Swing Low (${fmtCurr(m.low10, m.currency)}) × 0.985 (min 1.5% below 10D low; ATR ${fmtCurr(atrRs, m.currency)})`
          : `min(Pivot ${fmtCurr(swingPivot, m.currency)}, 20 EMA ${fmtCurr(m.ema20, m.currency)}) − 0.5×ATR (${fmtCurr(atrRs, m.currency)})`;

  // STEP 4: Exact Dynamic Targets from Entry_Mid & Risk
  const risk = r2(entryMid - stopLoss);
  const rawTarget1 = risk > 0 ? r2(entryMid + 1.5 * risk) : r2(entryMid);
  const rawTarget2 = risk > 0 ? r2(Math.max(m.fiftyTwoWeekHigh, entryMid + 3 * risk)) : r2(entryMid);
  const target1 = section === 'swing' && risk > 0 ? roundDownToNseTick(rawTarget1) : rawTarget1;
  const target2 = section === 'swing' && risk > 0 ? roundDownToNseTick(rawTarget2) : rawTarget2;
  const trailedSlAfterT1 =
    risk > 0
      ? section === 'long_term'
        ? computeLongTermTrailingSlAfterT1(entryMid, stopLoss)
        : section === 'swing'
          ? computeSwingTrailingSlAfterT1(entryMid, stopLoss)
          : computeTrailingSlAfterT1(entryMid, stopLoss)
      : stopLoss;

  // STEP 5: Strict Validation Using Entry_Mid (NOT CMP when pullback required)
  const levelsValid =
    Number.isFinite(stopLoss) &&
    Number.isFinite(entryLow) &&
    Number.isFinite(entryHigh) &&
    Number.isFinite(entryMid) &&
    Number.isFinite(target1) &&
    Number.isFinite(target2) &&
    stopLoss > 0 &&
    entryLow > 0 &&
    risk > 0 &&
    !swingSlTooWide &&
    stopLoss < entryLow &&
    entryLow <= entryHigh &&
    entryMid < target1 &&
    target1 < target2;

  if (!levelsValid) {
    buySignalAllowed = false;
    rsiEntryStatus = 'INVALID_LEVELS';
    actionLabel = swingSlTooWide
      ? `Invalid Levels — Swing SL (${swingRiskPct.toFixed(1)}%) > 9.0% Max Cap`
      : 'Invalid Levels — No BUY';
  }

  // Blended R:R matching exact 30% T1 + 70% T2 exit rule, calculated strictly from Entry_Mid
  const blendedTarget = 0.3 * target1 + 0.7 * target2;
  const rrValue = levelsValid && risk > 0 ? r2((blendedTarget - entryMid) / risk) : 0;
  const riskReward = levelsValid && rrValue > 0 ? `1 : ${rrValue.toFixed(1)}` : 'INVALID';

  const targetLogic = `T1: Entry_Mid + 1.5×Risk (${fmtCurr(target1, m.currency)}) · T2: max(52W High ${fmtCurr(m.fiftyTwoWeekHigh, m.currency)}, Entry_Mid + 3×Risk) (${fmtCurr(target2, m.currency)})`;

  // Multi-Angle Dynamic Expiry Analysis (ATR Speed + 5D Velocity + Momentum/Volume + EMA Alignment + Volatility Cap)
  const atrEffective = Math.max(atrRs, m.atr14, p * 0.008);
  const allEmasAligned =
    p >= m.ema20 && m.ema20 >= m.ema50 && m.ema50 >= m.ema200 && m.ema200SlopePct > 0;
  const strongMomentumVol =
    m.macdHist > 0 && m.rsi14 >= 48 && m.rsi14 <= 65 && m.volumeRatio >= 1.25;
  const weakMomentumVol = m.macdHist <= 0 || m.volumeRatio < 0.85;

  let trendEfficiency =
    section === 'long_term'
      ? 0.14
      : strongMomentumVol
        ? 0.42
        : m.macdHist > 0 && m.rsi14 >= 45 && m.rsi14 <= 65
          ? 0.35
          : 0.25;
  if (section !== 'long_term' && allEmasAligned) {
    trendEfficiency += 0.04;
  }
  if (section !== 'long_term' && weakMomentumVol) {
    trendEfficiency = Math.max(0.22, trendEfficiency - 0.04);
  }

  const atrDailyNet = atrEffective * trendEfficiency;
  const weeklyDerivedDaily = ((entryMid * (Math.max(0.5, m.avgWeeklyMovePct) / 100)) / 5) * 0.48;
  const effectiveDailyMove = Math.max(atrDailyNet, weeklyDerivedDaily, entryMid * 0.0025);

  // Use blended T1 (35%) + T2 (65%) distance so swing expiry reflects realistic target reach instead of flat 60 days
  const blendedSwingMove = Math.max(0, 0.35 * (target1 - entryMid) + 0.65 * (target2 - entryMid));
  const moveDist = section === 'long_term' ? Math.max(0, target2 - entryMid) : blendedSwingMove;
  const timeBuffer = strongMomentumVol && allEmasAligned ? 1.06 : weakMomentumVol ? 1.22 : 1.14;
  const estTradingDays = Math.ceil((moveDist / effectiveDailyMove) * timeBuffer);
  const rawCalendarDays = Math.round(estTradingDays * 1.42);

  let expiryDays: number;
  let holdingWindow: string;
  let expiryLogic: string;

  if (section === 'mtf') {
    expiryDays = Math.max(5, Math.min(14, rawCalendarDays));
    holdingWindow = `~${expiryDays} Days (MTF ≤14d)`;
    expiryLogic = `MTF Cap · ATR ${m.atrPct.toFixed(1)}%/d · 5D ${m.avgWeeklyMovePct.toFixed(1)}% · Vol ${m.volumeRatio.toFixed(1)}x → ~${expiryDays}d`;
  } else if (section === 'swing' || section === 'short_term') {
    // Volatility-tiered swing cap: fast high-ATR stocks expire quicker, slow large-caps get measured room — NEVER flat 60d!
    const tierMin = m.atrPct >= 3.0 ? 10 : m.atrPct >= 1.8 ? 14 : 20;
    const tierMax = m.atrPct >= 3.0 ? 22 : m.atrPct >= 1.8 ? 34 : 48;
    expiryDays = Math.max(tierMin, Math.min(tierMax, rawCalendarDays));
    const approxWeeks = r2(expiryDays / 7);
    const weeksLabel = approxWeeks <= 1.5 ? '~1–2W' : `~${Math.round(approxWeeks * 2) / 2}W`;
    const speedTag =
      m.atrPct >= 3.0 ? 'High-ATR Fast' : m.atrPct >= 1.8 ? 'Balanced Swing' : 'Steady Large-Cap';
    const alignTag = allEmasAligned ? 'EMA Aligned' : p >= m.ema50 ? 'Above 50E' : 'Base Build';
    holdingWindow = `~${expiryDays} Days (${weeksLabel})`;
    expiryLogic = `${speedTag} · ATR ${m.atrPct.toFixed(1)}%/d (${fmtCurr(atrRs, m.currency)}) · 5D ${m.avgWeeklyMovePct.toFixed(1)}% · Vol ${m.volumeRatio.toFixed(1)}x · ${alignTag} → ${expiryDays}d`;
  } else {
    const annualPaceFrac = Math.max(
      0.18,
      Math.min(0.45, m.ret1Y > 12 ? m.ret1Y / 100 : m.atrPct * 0.12)
    );
    const targetMoveFrac = entryMid > 0 ? moveDist / entryMid : 0.3;
    const estYears = Math.max(0.55, Math.min(5.0, (targetMoveFrac / annualPaceFrac) * 1.15));
    expiryDays = Math.max(185, Math.min(1825, Math.round(estYears * 365)));
    const months = Math.round(expiryDays / 30);
    holdingWindow = `~${months} Months (6M–5Y)`;
    expiryLogic = `Compounder Pace (${Math.round(annualPaceFrac * 100)}%/yr) · ATR ${m.atrPct.toFixed(1)}%/d → ~${months}M`;
  }

  return {
    entryMin: entryLow,
    entryMax: entryHigh,
    entryMid,
    stopLoss,
    target1,
    target2,
    riskReward,
    holdingWindow,
    expiryDays,
    slLogic,
    targetLogic,
    expiryLogic,
    actionLabel,
    rsiEntryStatus,
    buySignalAllowed,
    levelsValid,
    atrRs,
    trailedSlAfterT1,
  };
}

// ============================================================================
// STEP 6: Market Cap Conversion (Convert to Crores ONCE + Price x Shares Check)
// ============================================================================
export function convertMarketCapToCrores(params: {
  rawMarketCap: number | null;
  currency?: string;
  livePrice?: number | null;
  sharesOutstanding?: number | null;
}): { marketCapCr: number | null; crossCheckNote?: string } {
  const { rawMarketCap, currency, livePrice, sharesOutstanding } = params;
  const isInr = !currency || currency === '₹' || currency.toUpperCase() === 'INR';

  const priceSharesCr =
    typeof livePrice === 'number' &&
    Number.isFinite(livePrice) &&
    livePrice > 0 &&
    typeof sharesOutstanding === 'number' &&
    Number.isFinite(sharesOutstanding) &&
    sharesOutstanding > 0
      ? r2((livePrice * sharesOutstanding) / 1e7)
      : null;

  if (rawMarketCap === null || !Number.isFinite(rawMarketCap) || rawMarketCap <= 0) {
    if (priceSharesCr !== null) {
      return {
        marketCapCr: priceSharesCr,
        crossCheckNote: `Derived via Price × Shares Outstanding (₹${Math.round(priceSharesCr).toLocaleString('en-IN')} Cr)`,
      };
    }
    return { marketCapCr: null };
  }

  // Indian equities (both NSE & BSE) report raw INR Rupees -> divide by 1e7 (1 Crore = 10,000,000) EXACTLY ONCE
  let convertedCr = isInr ? r2(rawMarketCap / 1e7) : r2(rawMarketCap / 1e6);

  if (priceSharesCr !== null && priceSharesCr > 0) {
    const ratio = convertedCr / priceSharesCr;
    if (ratio >= 8.5 && ratio <= 11.5) {
      convertedCr = r2(convertedCr / 10);
      return {
        marketCapCr: convertedCr,
        crossCheckNote: `Auto-corrected 10x unit mismatch via Price × Shares (₹${Math.round(priceSharesCr).toLocaleString('en-IN')} Cr)`,
      };
    }
    if (ratio >= 0.085 && ratio <= 0.115) {
      convertedCr = priceSharesCr;
      return {
        marketCapCr: convertedCr,
        crossCheckNote: `Auto-corrected 0.1x unit mismatch via Price × Shares (₹${Math.round(priceSharesCr).toLocaleString('en-IN')} Cr)`,
      };
    }
    if (ratio > 2.5 || ratio < 0.4) {
      return {
        marketCapCr: priceSharesCr,
        crossCheckNote: `Reconciled via Price × Shares (₹${Math.round(priceSharesCr).toLocaleString('en-IN')} Cr)`,
      };
    }
    return {
      marketCapCr: convertedCr,
      crossCheckNote: `Verified vs Price × Shares (₹${Math.round(priceSharesCr).toLocaleString('en-IN')} Cr)`,
    };
  }

  return {
    marketCapCr: convertedCr,
    crossCheckNote: isInr ? 'Converted raw INR to Crores (÷1e7 once)' : `Converted from ${currency}`,
  };
}

// ============================================================================
// STEP 7: Strict Exchange Candidate Resolution & Stale Data Detection
// ============================================================================
export function resolveExchangeYahooCandidates(rawSymbol: string, market: SwingMarket): string[] {
  const cleanSym = rawSymbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  if (!cleanSym) return [];
  if (cleanSym.startsWith('^')) return [cleanSym];

  if (market === 'BSE') {
    const mapped = BSE_SCRIP_CODE_MAP[cleanSym];
    if (mapped) {
      return [`${cleanSym}.BO`, mapped.bseYahooSymbol];
    }
    return [`${cleanSym}.BO`];
  }
  return [`${cleanSym}.NS`];
}

export function detectStaleMarketData(
  asOfDate: string,
  referenceNowMs: number = Date.now()
): { isStale: boolean; ageDays: number; staleWarning?: string } {
  const parsedMs = Date.parse(`${asOfDate}T15:30:00Z`);
  if (Number.isNaN(parsedMs)) {
    return {
      isStale: true,
      ageDays: 999,
      staleWarning: `Invalid exchange date (${asOfDate}) — verify live broker quote.`,
    };
  }
  const ageDays = Math.floor((referenceNowMs - parsedMs) / (24 * 60 * 60 * 1000));
  if (ageDays > 4) {
    return {
      isStale: true,
      ageDays,
      staleWarning: `Stale data detected: last candle dated ${asOfDate} (${ageDays} days old). Verify live price before trading.`,
    };
  }
  return { isStale: false, ageDays: Math.max(0, ageDays) };
}

// ============================================================================
// STEP 8: Separate Short-Term Trend, Long-Term Trend, Momentum & Volume
// ============================================================================
export function buildTrendBreakdown(m: CoreRiskMetricsInput): TrendBreakdown {
  const above20 = m.currentPrice >= m.ema20;
  const above50 = m.currentPrice >= m.ema50;
  const above200 = m.currentPrice >= m.ema200;

  const shortTermTrend =
    above20 && above50 && m.ema20 >= m.ema50
      ? `Bullish (Price > 20 EMA ${fmtCurr(m.ema20, m.currency)} > 50 EMA ${fmtCurr(m.ema50, m.currency)})`
      : above20 || above50
        ? `Sideways / Mixed (20 EMA ${fmtCurr(m.ema20, m.currency)} · 50 EMA ${fmtCurr(m.ema50, m.currency)})`
        : `Bearish (Below 20 EMA ${fmtCurr(m.ema20, m.currency)} & 50 EMA ${fmtCurr(m.ema50, m.currency)})`;

  const longTermTrend =
    above50 && above200 && m.ema50 >= m.ema200 && m.ema200SlopePct >= 0
      ? `Bullish Uptrend (50 EMA ${fmtCurr(m.ema50, m.currency)} > 200 EMA ${fmtCurr(m.ema200, m.currency)}, Slope +${m.ema200SlopePct}%)`
      : above200
        ? `Neutral / Base Building (Above 200 EMA ${fmtCurr(m.ema200, m.currency)}, Slope ${m.ema200SlopePct >= 0 ? '+' : ''}${m.ema200SlopePct}%)`
        : `Bearish / Below 200 EMA (${fmtCurr(m.ema200, m.currency)}, Slope ${m.ema200SlopePct >= 0 ? '+' : ''}${m.ema200SlopePct}%)`;

  const rsiLabel =
    m.rsi14 > 68
      ? 'Overbought (>68 · Pullback Wait)'
      : m.rsi14 > 65
        ? 'Warm (65–68 · WAIT)'
        : m.rsi14 >= 45
          ? 'Healthy Bullish Zone (45–65)'
          : 'Weak (<45 · No Fresh BUY)';

  const momentumStatus = `RSI(14) ${m.rsi14} [${rsiLabel}] · MACD Hist ${m.macdHist >= 0 ? '+' : ''}${m.macdHist}`;

  const volumeConfirmation =
    m.volumeRatio >= 1.2
      ? `Confirmed Strong Volume (${m.volumeRatio}x of 20D avg)`
      : m.volumeRatio >= 0.85
        ? `Steady / Normal Volume (${m.volumeRatio}x of 20D avg)`
        : `Weak / Dry Volume (${m.volumeRatio}x of 20D avg — confirmation pending)`;

  return {
    shortTermTrend,
    longTermTrend,
    momentumStatus,
    volumeConfirmation,
  };
}

// ============================================================================
// STEP 9: Sector-Specific Fundamentals (Banking vs Non-Banking, Zero Fabrication)
// ============================================================================
export function buildSectorFundamentals(
  isFin: boolean,
  f: CoreFundamentalInput | null
): { mode: 'banking' | 'non_banking'; items: SectorFundamentalItem[] } {
  const fmtPct = (v: number | null | undefined, signed = false): string =>
    typeof v === 'number' && Number.isFinite(v)
      ? `${signed && v >= 0 ? '+' : ''}${v.toFixed(1)}%`
      : DATA_NOT_AVAILABLE;

  const fmtX = (v: number | null | undefined, digits = 2): string =>
    typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(digits)}x` : DATA_NOT_AVAILABLE;

  if (isFin) {
    const pat = f?.earningsGrowthPct ?? null;
    const roe = f?.roePct ?? null;
    const pb = f?.priceToBook ?? null;
    const roa = f?.returnOnAssetsPct ?? null;
    const gnpa = f?.grossNpaPct ?? null;
    const nnpa = f?.netNpaPct ?? null;
    const car = f?.capitalAdequacyPct ?? null;

    const npaValue =
      gnpa !== null || nnpa !== null
        ? [
            gnpa !== null ? `GNPA ${gnpa.toFixed(2)}%` : '',
            nnpa !== null ? `NNPA ${nnpa.toFixed(2)}%` : '',
          ]
            .filter(Boolean)
            .join(' · ')
        : DATA_NOT_AVAILABLE;

    return {
      mode: 'banking',
      items: [
        {
          label: 'PAT Growth (YoY)',
          value: fmtPct(pat, true),
          status:
            pat === null ? 'caution' : pat >= 10 ? 'pass' : pat < -8 ? 'fail' : 'caution',
          note:
            pat === null
              ? 'Live PAT growth unavailable — verify quarterly bank results (raw Sales Growth ignored for banks).'
              : pat >= 10
                ? 'Healthy profit compounding (prioritized over raw sales growth for banks).'
                : pat < -8
                  ? 'Earnings contraction detected — check credit cost & NIM trend.'
                  : 'Moderate PAT growth — monitor quarterly NII & provisions.',
        },
        {
          label: 'ROE',
          value: fmtPct(roe),
          status:
            roe === null ? 'caution' : roe >= 14 ? 'pass' : roe < 9 ? 'fail' : 'caution',
          note:
            roe === null
              ? 'Live ROE unavailable — check exchange filings.'
              : roe >= 14
                ? 'Strong banking return on equity (>= 14%).'
                : roe < 9
                  ? 'Weak capital efficiency (< 9% ROE).'
                  : 'Moderate ROE for banking/NBFC sector.',
        },
        {
          label: 'Price / Book (P/B)',
          value: fmtX(pb, 2),
          status:
            pb === null
              ? 'caution'
              : pb > 0 && pb <= 3.5
                ? 'pass'
                : pb > 5.0
                  ? 'fail'
                  : 'caution',
          note:
            pb === null
              ? 'Live Price/Book unavailable.'
              : pb <= 3.5
                ? 'Reasonable banking P/B valuation.'
                : 'Premium P/B multiple — require strong ROE & low NPA.',
        },
        {
          label: 'Gross / Net NPA',
          value: npaValue,
          status:
            gnpa === null && nnpa === null
              ? 'caution'
              : (gnpa === null || gnpa <= 2.5) && (nnpa === null || nnpa <= 0.8)
                ? 'pass'
                : (gnpa !== null && gnpa > 5) || (nnpa !== null && nnpa > 1.8)
                  ? 'fail'
                  : 'caution',
          note:
            npaValue === DATA_NOT_AVAILABLE
              ? 'Not published in live quote feed — check RBI / quarterly investor presentation (never fabricated).'
              : 'Verified asset quality ratio.',
        },
        {
          label: 'Asset Quality (ROA)',
          value: fmtPct(roa),
          status:
            roa === null ? 'caution' : roa >= 1.2 ? 'pass' : roa < 0.6 ? 'fail' : 'caution',
          note:
            roa === null
              ? 'Live ROA unavailable — verify quarterly bank filing.'
              : roa >= 1.2
                ? 'Strong banking Return on Assets (>= 1.2%).'
                : 'Monitor ROA & credit cost progression.',
        },
        {
          label: 'Capital Adequacy (CAR)',
          value: fmtPct(car),
          status:
            car === null ? 'caution' : car >= 15 ? 'pass' : car < 12 ? 'fail' : 'caution',
          note:
            car === null
              ? 'Not published in live quote feed — verify Basel-III CRAR in quarterly filing (never fabricated).'
              : 'Healthy Basel-III capital buffer.',
        },
      ],
    };
  }

  const salesG = f?.revenueGrowthPct ?? null;
  const patG = f?.earningsGrowthPct ?? null;
  const roe = f?.roePct ?? null;
  const roce = f?.rocePct ?? null;
  const pe = f?.trailingPe ?? null;
  const dte = f?.debtToEquityRatio ?? null;
  const pm = f?.profitMarginPct ?? null;
  const opm = f?.operatingMarginPct ?? null;
  const ocf = f?.operatingCashflowCr ?? null;
  const fcf = f?.freeCashflowCr ?? null;

  const marginValue =
    pm !== null || opm !== null
      ? [
          pm !== null ? `Net ${pm.toFixed(1)}%` : '',
          opm !== null ? `OPM ${opm.toFixed(1)}%` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : DATA_NOT_AVAILABLE;

  const cashflowValue =
    ocf !== null || fcf !== null
      ? [
          ocf !== null ? `OCF ₹${Math.round(ocf).toLocaleString('en-IN')} Cr` : '',
          fcf !== null ? `FCF ₹${Math.round(fcf).toLocaleString('en-IN')} Cr` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : DATA_NOT_AVAILABLE;

  const cashflowStatus: ParameterStatus =
    ocf === null && fcf === null
      ? 'caution'
      : (ocf !== null && ocf > 0) || (fcf !== null && fcf > 0)
        ? 'pass'
        : 'fail';

  return {
    mode: 'non_banking',
    items: [
      {
        label: 'Sales Growth (YoY)',
        value: fmtPct(salesG, true),
        status:
          salesG === null ? 'caution' : salesG >= 10 ? 'pass' : salesG < -6 ? 'fail' : 'caution',
        note:
          salesG === null
            ? 'Live revenue growth unavailable.'
            : salesG >= 10
              ? 'Strong top-line revenue growth.'
              : 'Moderate/slow revenue momentum.',
      },
      {
        label: 'PAT Growth (YoY)',
        value: fmtPct(patG, true),
        status:
          patG === null ? 'caution' : patG >= 10 ? 'pass' : patG < -10 ? 'fail' : 'caution',
        note:
          patG === null
            ? 'Live PAT growth unavailable.'
            : patG >= 10
              ? 'Strong bottom-line profit expansion.'
              : 'Monitor earnings trajectory.',
      },
      {
        label: 'ROE',
        value: fmtPct(roe),
        status:
          roe === null ? 'caution' : roe >= 15 ? 'pass' : roe < 8 ? 'fail' : 'caution',
        note:
          roe === null
            ? 'Live ROE unavailable.'
            : roe >= 15
              ? 'High shareholder capital efficiency (>= 15%).'
              : 'Average/low ROE.',
      },
      {
        label: 'ROCE',
        value: fmtPct(roce),
        status:
          roce === null ? 'caution' : roce >= 15 ? 'pass' : roce < 9 ? 'fail' : 'caution',
        note:
          roce === null
            ? 'Not published in live quote feed — check audited annual report (never fabricated).'
            : 'Strong return on capital employed.',
      },
      {
        label: 'Stock P/E',
        value: fmtX(pe, 1),
        status:
          pe === null
            ? 'caution'
            : pe > 0 && pe <= 40
              ? 'pass'
              : pe > 65 || pe < 0
                ? 'fail'
                : 'caution',
        note:
          pe === null
            ? 'Live P/E unavailable.'
            : pe <= 40
              ? 'Reasonable earnings valuation multiple.'
              : 'Premium P/E — require sustained growth.',
      },
      {
        label: 'Debt / Equity',
        value: fmtX(dte, 2),
        status:
          dte === null ? 'caution' : dte <= 0.6 ? 'pass' : dte > 1.5 ? 'fail' : 'caution',
        note:
          dte === null
            ? 'Live Debt/Equity unavailable.'
            : dte <= 0.6
              ? 'Conservative low-debt balance sheet.'
              : dte > 1.5
                ? 'High leverage risk (> 1.5x D/E).'
                : 'Moderate leverage.',
      },
      {
        label: 'Profit / Operating Margin',
        value: marginValue,
        status:
          pm === null && opm === null
            ? 'caution'
            : (pm !== null && pm >= 10) || (opm !== null && opm >= 14)
              ? 'pass'
              : pm !== null && pm < 3
                ? 'fail'
                : 'caution',
        note:
          marginValue === DATA_NOT_AVAILABLE
            ? 'Live margin feed unavailable.'
            : 'Verified profitability margins.',
      },
      {
        label: 'Cash Flow (OCF / FCF)',
        value: cashflowValue,
        status: cashflowStatus,
        note:
          cashflowValue === DATA_NOT_AVAILABLE
            ? 'Live cash-flow feed unavailable — check annual cash flow statement.'
            : cashflowStatus === 'pass'
              ? 'Positive operating/free cash generation.'
              : 'Negative cash flow — monitor working capital & capex.',
      },
    ],
  };
}

// ============================================================================
// STEP 1: Independent Short-Term (1W–2M) & Long-Term (6M–5Y) + 4 Suitability Tags
// ============================================================================
export function buildIndependentHorizonAnalyses(params: {
  m: CoreRiskMetricsInput & { isMultiYearWeak: boolean; avgTurnoverCr: number };
  isFin: boolean;
  fund: CoreFundamentalInput | null;
  stRatingRaw: number;
  ltRatingRaw: number;
  stRisk: SectionRiskSnapshot;
  ltRisk: SectionRiskSnapshot;
  valuationUpsidePct: number;
}): {
  shortTermAnalysis: HorizonAnalysis;
  longTermAnalysis: HorizonAnalysis;
  suitabilityTag: SuitabilityTag;
} {
  const { m, isFin, fund, stRatingRaw, ltRatingRaw, stRisk, ltRisk, valuationUpsidePct } = params;
  const above50 = m.currentPrice >= m.ema50;
  const above200 = m.currentPrice >= m.ema200;
  const isIlliquid = m.currency === '₹' ? m.avgTurnoverCr < 5 : m.avgTurnoverCr < 10;
  const debtBad =
    !isFin &&
    fund?.debtToEquityRatio !== null &&
    fund?.debtToEquityRatio !== undefined &&
    fund.debtToEquityRatio > 1.5;
  const roePct = fund?.roePct ?? null;

  const stStructurallyWeak = m.isMultiYearWeak || isIlliquid || !stRisk.levelsValid || !above50;
  const stRating = stStructurallyWeak ? r2(Math.min(stRatingRaw, 5.4)) : stRatingRaw;

  let stRec: 'BUY' | 'WAIT' | 'AVOID';
  if (!stRisk.levelsValid || m.isMultiYearWeak || isIlliquid || stRating < 5.5 || m.rsi14 < 45) {
    stRec = 'AVOID';
  } else if (stRating >= 6.8 && stRisk.buySignalAllowed) {
    stRec = 'BUY';
  } else {
    stRec = 'WAIT';
  }

  const stSummary =
    stRec === 'BUY'
      ? `Short-Term setup strong (${stRating.toFixed(1)}/10): RSI ${m.rsi14} healthy zone me aur price 20 EMA ke 3% ke andar hai — CMP entry valid.`
      : stRec === 'WAIT'
        ? `Short-Term trend healthy (${stRating.toFixed(1)}/10), par ${stRisk.actionLabel || 'pullback wait'} active hai — Entry Zone (${fmtCurr(stRisk.entryMin, m.currency)}–${fmtCurr(stRisk.entryMax, m.currency)}) ka wait karein.`
        : `Short-Term momentum / levels weak (${stRating.toFixed(1)}/10) — ${!stRisk.levelsValid ? 'invalid R:R/levels' : m.rsi14 < 45 ? 'RSI 45 ke neeche hai' : '50 EMA / trend weak hai'}. Fresh short-term BUY avoid karein.`;

  const ltFundOk =
    !debtBad &&
    (roePct === null || roePct >= (isFin ? 12 : 13)) &&
    valuationUpsidePct >= -15;
  const ltStructurallyWeak =
    m.isMultiYearWeak || isIlliquid || !ltRisk.levelsValid || debtBad || (roePct !== null && roePct < 8);
  const ltRating = ltStructurallyWeak ? r2(Math.min(ltRatingRaw, 5.4)) : ltRatingRaw;

  let ltRec: 'BUY' | 'WAIT' | 'AVOID';
  if (!ltRisk.levelsValid || m.isMultiYearWeak || isIlliquid || ltRating < 5.5 || !ltFundOk) {
    ltRec = 'AVOID';
  } else if (ltRating >= 6.8 && ltRisk.buySignalAllowed && above200) {
    ltRec = 'BUY';
  } else {
    ltRec = 'WAIT';
  }

  const ltSummary =
    ltRec === 'BUY'
      ? `Long-Term compounder setup strong (${ltRating.toFixed(1)}/10): fundamentals healthy, 200 EMA ke upar aur clean entry zone available.`
      : ltRec === 'WAIT'
        ? `Long-Term business quality positive (${ltRating.toFixed(1)}/10), par ${ltRisk.actionLabel || 'pullback wait'} — dip par ${fmtCurr(ltRisk.entryMin, m.currency)}–${fmtCurr(ltRisk.entryMax, m.currency)} ke paas accumulate karein.`
        : `Long-Term risk high (${ltRating.toFixed(1)}/10) — ${!ltRisk.levelsValid ? 'invalid levels' : m.isMultiYearWeak ? 'multi-year weak structure' : debtBad ? 'high debt' : 'weak fundamentals / valuation'}. Abhi avoid karein.`;

  const stSuitable = stRec !== 'AVOID' && stRating >= 6.3 && above50 && stRisk.levelsValid;
  const ltSuitable = ltRec !== 'AVOID' && ltRating >= 6.3 && ltFundOk && ltRisk.levelsValid;

  let suitabilityTag: SuitabilityTag;
  if (stSuitable && ltSuitable) {
    suitabilityTag = 'Suitable for Both Short-Term & Long-Term';
  } else if (stSuitable && !ltSuitable) {
    suitabilityTag = 'Suitable for Short-Term Only';
  } else if (!stSuitable && ltSuitable) {
    suitabilityTag = 'Suitable for Long-Term Only';
  } else {
    suitabilityTag = 'Avoid Both (Weak / Risky)';
  }

  return {
    shortTermAnalysis: {
      horizon: 'short_term',
      label: 'Short-Term',
      timeframe: '1 Week – 2 Months',
      rating: stRating,
      recommendation: stRec,
      actionLabel: stRisk.actionLabel || (stRec === 'BUY' ? 'CMP Entry Allowed' : 'WAIT'),
      summary: stSummary,
      entryMin: stRisk.entryMin,
      entryMax: stRisk.entryMax,
      entryMid: stRisk.entryMid ?? r2((stRisk.entryMin + stRisk.entryMax) / 2),
      stopLoss: stRisk.stopLoss,
      target1: stRisk.target1,
      target2: stRisk.target2,
      riskReward: stRisk.riskReward,
      levelsValid: Boolean(stRisk.levelsValid),
    },
    longTermAnalysis: {
      horizon: 'long_term',
      label: 'Long-Term',
      timeframe: '6 Months – 5 Years',
      rating: ltRating,
      recommendation: ltRec,
      actionLabel: ltRisk.actionLabel || (ltRec === 'BUY' ? 'CMP Entry Allowed' : 'WAIT'),
      summary: ltSummary,
      entryMin: ltRisk.entryMin,
      entryMax: ltRisk.entryMax,
      entryMid: ltRisk.entryMid ?? r2((ltRisk.entryMin + ltRisk.entryMax) / 2),
      stopLoss: ltRisk.stopLoss,
      target1: ltRisk.target1,
      target2: ltRisk.target2,
      riskReward: ltRisk.riskReward,
      levelsValid: Boolean(ltRisk.levelsValid),
    },
    suitabilityTag,
  };
}

// ============================================================================
// HD RUN CHECK — DEDICATED 2-HORIZON ENGINES (SHORT-TERM 15D–3M & LONG-TERM 6M–5Y)
// ============================================================================
export interface HdRiskMetricsInput extends CoreRiskMetricsInput {
  high20?: number;
  high60?: number;
  low50?: number;
}

export function computeHdShortTermRiskPlan(m: HdRiskMetricsInput): SectionRiskSnapshot {
  const p = m.currentPrice;
  const signedDist20Pct = m.ema20 > 0 ? ((p - m.ema20) / m.ema20) * 100 : 100;
  const above50 = m.ema50 > 0 ? p > m.ema50 : true;
  const volOk = m.volumeRatio >= 1.0;

  let entryMin: number;
  let entryMax: number;
  let rsiEntryStatus: RsiEntryStatus;
  let actionLabel: string;
  let buySignalAllowed: boolean;

  if (m.rsi14 < 45) {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'NO_FRESH_BUY_LOW_RSI';
    actionLabel = 'AVOID — Weak Momentum (RSI < 45)';
    buySignalAllowed = false;
  } else if (m.rsi14 > 66) {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'WAIT — Pullback to 20 EMA (RSI > 66)';
    buySignalAllowed = false;
  } else if (!above50) {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'AVOID — Below 50 EMA';
    buySignalAllowed = false;
  } else if (
    m.rsi14 >= 48 &&
    m.rsi14 <= 66 &&
    signedDist20Pct >= -0.8 &&
    signedDist20Pct <= 3.0 &&
    volOk
  ) {
    entryMin = r2(p * 0.995);
    entryMax = r2(p * 1.005);
    rsiEntryStatus = 'CMP_ENTRY_ALLOWED';
    actionLabel = 'CMP Entry Allowed (20 EMA Momentum Zone)';
    buySignalAllowed = true;
  } else if (signedDist20Pct < -0.8) {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'WAIT — Reclaim 20 EMA';
    buySignalAllowed = false;
  } else if (!volOk) {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'WAIT — Volume < 1.0x (Wait Confirmation)';
    buySignalAllowed = false;
  } else if (m.rsi14 < 48) {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'WAIT — RSI < 48 (Need Momentum Pickup)';
    buySignalAllowed = false;
  } else {
    entryMin = r2(m.ema20 * 0.995);
    entryMax = r2(m.ema20 * 1.015);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'WAIT — Pullback to 20 EMA';
    buySignalAllowed = false;
  }

  const entryLow = roundDownToNseTick(Math.min(entryMin, entryMax));
  const entryHigh = Math.max(entryLow, roundUpToNseTick(Math.max(entryMin, entryMax)));
  const entryMid = r2((entryLow + entryHigh) / 2);

  // Strict SL: min(nearestPivotLow, 20 EMA) - 0.5 * ATR (anchored to EntryMid on pullback)
  const isPullback = rsiEntryStatus !== 'CMP_ENTRY_ALLOWED';
  const atrRef = isPullback && entryMid > 0 ? entryMid : p;
  const atrRs = r2(atrRef * (m.atrPct / 100));
  const nearestPivotLow = m.pivotLows.length > 0 ? m.pivotLows[0] : m.low10;
  const rawSl = r2(Math.min(nearestPivotLow, m.ema20) - 0.5 * atrRs);
  const stopLoss = roundDownToNseTick(rawSl);

  const slDistPct = entryMid > 0 ? ((entryMid - stopLoss) / entryMid) * 100 : 100;
  const slTooWide = slDistPct > 8.5;

  const risk = r2(entryMid - stopLoss);
  const rawTarget1 = risk > 0 ? r2(entryMid + 1.5 * risk) : r2(entryMid);
  const refBreakoutHigh = Math.max(m.high20 ?? 0, m.high60 ?? 0);
  const rawTarget2 = risk > 0 ? r2(Math.max(refBreakoutHigh, entryMid + 3.0 * risk)) : r2(entryMid);
  const target1 = risk > 0 ? roundDownToNseTick(rawTarget1) : rawTarget1;
  const target2 = risk > 0 ? Math.max(roundDownToNseTick(rawTarget2), roundUpToNseTick(target1 + Math.max(0.5, risk * 0.5))) : rawTarget2;
  const trailedSlAfterT1 = risk > 0 ? computeSwingTrailingSlAfterT1(entryMid, stopLoss) : stopLoss;

  const levelsValid =
    Number.isFinite(stopLoss) &&
    Number.isFinite(entryLow) &&
    Number.isFinite(entryHigh) &&
    Number.isFinite(entryMid) &&
    Number.isFinite(target1) &&
    Number.isFinite(target2) &&
    stopLoss > 0 &&
    entryLow > 0 &&
    risk > 0 &&
    !slTooWide &&
    stopLoss < entryLow &&
    entryLow <= entryHigh &&
    entryMid < target1 &&
    target1 < target2;

  if (!levelsValid) {
    buySignalAllowed = false;
    rsiEntryStatus = 'INVALID_LEVELS';
    actionLabel = slTooWide
      ? `Invalid Levels — Short-Term SL (${slDistPct.toFixed(1)}%) > 8.5% Max Cap`
      : 'Invalid Levels — No BUY';
  }

  // 50% T1 + 50% T2 blended R:R
  const blendedTarget = 0.5 * target1 + 0.5 * target2;
  const rrValue = levelsValid && risk > 0 ? r2((blendedTarget - entryMid) / risk) : 0;
  const riskReward = levelsValid && rrValue > 0 ? `1 : ${rrValue.toFixed(1)}` : 'INVALID';

  // Exact Holding Window from ATR velocity
  let holdingWindow: string;
  let expiryDays: number;
  if (m.atrPct >= 3.0) {
    holdingWindow = '15–25 Days';
    expiryDays = 25;
  } else if (m.atrPct >= 1.8) {
    holdingWindow = '25–45 Days';
    expiryDays = 45;
  } else {
    holdingWindow = '45–75 Days';
    expiryDays = 75;
  }

  const slLogic = `min(Pivot ${fmtCurr(nearestPivotLow, m.currency)}, 20 EMA ${fmtCurr(m.ema20, m.currency)}) − 0.5×ATR (${fmtCurr(atrRs, m.currency)}) · ${slDistPct.toFixed(1)}% risk (≤8.5% cap)`;
  const targetLogic = `T1 (50%): Entry + 1.5R (${fmtCurr(target1, m.currency)}) · T2 (50%): max(20D/60D High, Entry + 3.0R) (${fmtCurr(target2, m.currency)})`;
  const expiryLogic = `ATR ${m.atrPct.toFixed(1)}%/d velocity → ${holdingWindow}`;

  return {
    entryMin: entryLow,
    entryMax: entryHigh,
    entryMid,
    stopLoss,
    target1,
    target2,
    riskReward,
    holdingWindow,
    expiryDays,
    slLogic,
    targetLogic,
    expiryLogic,
    actionLabel,
    rsiEntryStatus,
    buySignalAllowed,
    levelsValid,
    atrRs,
    trailedSlAfterT1,
  };
}

export function computeHdLongTermRiskPlan(
  m: HdRiskMetricsInput,
  fairValue?: number | null
): SectionRiskSnapshot {
  const p = m.currentPrice;
  const inAccumZone = m.ema50 > 0 && p >= m.ema50 * 0.98 && p <= m.ema50 * 1.08;

  let entryMin: number;
  let entryMax: number;
  let rsiEntryStatus: RsiEntryStatus;
  let actionLabel: string;
  let buySignalAllowed: boolean;

  if (m.rsi14 < 40) {
    entryMin = r2(m.ema50 > 0 ? m.ema50 * 0.985 : p * 0.985);
    entryMax = r2(m.ema50 > 0 ? m.ema50 * 1.03 : p * 1.015);
    rsiEntryStatus = 'NO_FRESH_BUY_LOW_RSI';
    actionLabel = 'WAIT — Weak RSI (< 40 · Accumulate near 50 EMA)';
    buySignalAllowed = false;
  } else if (m.rsi14 > 65) {
    entryMin = r2(m.ema50 > 0 ? m.ema50 * 0.985 : m.ema20 * 0.99);
    entryMax = r2(m.ema50 > 0 ? m.ema50 * 1.04 : m.ema20 * 1.02);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'WAIT — Accumulate near 50 EMA (RSI > 65)';
    buySignalAllowed = false;
  } else if (inAccumZone) {
    entryMin = r2(p * 0.995);
    entryMax = r2(p * 1.005);
    rsiEntryStatus = 'CMP_ENTRY_ALLOWED';
    actionLabel = 'Accumulate at CMP (50–20 EMA Zone)';
    buySignalAllowed = true;
  } else {
    entryMin = r2(m.ema50 > 0 ? m.ema50 * 0.985 : m.ema20 * 0.99);
    entryMax = r2(m.ema50 > 0 ? m.ema50 * 1.04 : m.ema20 * 1.02);
    rsiEntryStatus = 'WAIT_PULLBACK_EMA20';
    actionLabel = 'WAIT — Accumulate near 50 EMA';
    buySignalAllowed = false;
  }

  const entryLow = r2(Math.min(entryMin, entryMax));
  const entryHigh = r2(Math.max(entryMin, entryMax));
  const entryMid = r2((entryLow + entryHigh) / 2);

  // Positional SL: min(50 EMA * 0.97, nearestMajorPivotLow) - 0.5 * ATR (capped at max 14% cushion)
  const isPullback = rsiEntryStatus !== 'CMP_ENTRY_ALLOWED';
  const atrRef = isPullback && entryMid > 0 ? entryMid : p;
  const atrRs = r2(atrRef * (m.atrPct / 100));
  const nearestMajorPivotLow =
    m.pivotLows.length > 0 ? m.pivotLows[0] : (m.low50 && m.low50 > 0 ? m.low50 : m.low10);
  const ema50Support = m.ema50 > 0 ? m.ema50 * 0.97 : nearestMajorPivotLow;
  const rawPositionalSl = r2(Math.min(ema50Support, nearestMajorPivotLow) - 0.5 * atrRs);
  const maxCushionFloor = r2(entryMid * 0.86); // Max 14% cushion cap
  const cappedSl = r2(Math.max(rawPositionalSl, maxCushionFloor));
  const stopLoss =
    cappedSl < entryLow
      ? cappedSl
      : r2(Math.max(maxCushionFloor, entryLow * 0.94));

  const risk = r2(entryMid - stopLoss);
  const fvRef = typeof fairValue === 'number' && Number.isFinite(fairValue) && fairValue > 0 ? fairValue : 0;
  const target1 = risk > 0 ? r2(Math.max(fvRef, entryMid + 2.0 * risk)) : r2(entryMid);
  const rawTarget2 = risk > 0 ? r2(Math.max(m.fiftyTwoWeekHigh * 1.15, entryMid + 4.0 * risk)) : r2(entryMid);
  const target2 = risk > 0 ? r2(Math.max(rawTarget2, target1 + risk)) : rawTarget2;
  const trailedSlAfterT1 = risk > 0 ? computeLongTermTrailingSlAfterT1(entryMid, stopLoss) : stopLoss;

  const levelsValid =
    Number.isFinite(stopLoss) &&
    Number.isFinite(entryLow) &&
    Number.isFinite(entryHigh) &&
    Number.isFinite(entryMid) &&
    Number.isFinite(target1) &&
    Number.isFinite(target2) &&
    stopLoss > 0 &&
    entryLow > 0 &&
    risk > 0 &&
    stopLoss < entryLow &&
    entryLow <= entryHigh &&
    entryMid < target1 &&
    target1 < target2;

  if (!levelsValid) {
    buySignalAllowed = false;
    rsiEntryStatus = 'INVALID_LEVELS';
    actionLabel = 'Invalid Levels — No BUY';
  }

  // 30% T1 + 70% T2 blended R:R
  const blendedTarget = 0.3 * target1 + 0.7 * target2;
  const rrValue = levelsValid && risk > 0 ? r2((blendedTarget - entryMid) / risk) : 0;
  const riskReward = levelsValid && rrValue > 0 ? `1 : ${rrValue.toFixed(1)}` : 'INVALID';

  // Exact Holding Window from Target 2 move %
  const targetMovePct = entryMid > 0 ? ((target2 - entryMid) / entryMid) * 100 : 30;
  let holdingWindow: string;
  let expiryDays: number;
  if (targetMovePct <= 22) {
    holdingWindow = '6–12 Months';
    expiryDays = 365;
  } else if (targetMovePct <= 45) {
    holdingWindow = '1–2 Years';
    expiryDays = 730;
  } else {
    holdingWindow = '2–5 Years';
    expiryDays = 1460;
  }

  const slPct = entryMid > 0 ? ((entryMid - stopLoss) / entryMid) * 100 : 0;
  const slLogic = `min(50 EMA×0.97, Major Pivot ${fmtCurr(nearestMajorPivotLow, m.currency)}) − 0.5×ATR (${fmtCurr(atrRs, m.currency)}), capped ≤14% (${slPct.toFixed(1)}%)`;
  const targetLogic = `T1 (30%): max(Fair Value, Entry + 2.0R) (${fmtCurr(target1, m.currency)}) · T2 (70% Core): max(52W High×1.15, Entry + 4.0R) (${fmtCurr(target2, m.currency)})`;
  const expiryLogic = `Target move +${targetMovePct.toFixed(0)}% → ${holdingWindow}`;

  return {
    entryMin: entryLow,
    entryMax: entryHigh,
    entryMid,
    stopLoss,
    target1,
    target2,
    riskReward,
    holdingWindow,
    expiryDays,
    slLogic,
    targetLogic,
    expiryLogic,
    actionLabel,
    rsiEntryStatus,
    buySignalAllowed,
    levelsValid,
    atrRs,
    trailedSlAfterT1,
  };
}

export function buildHdDualHorizonAnalyses(params: {
  m: HdRiskMetricsInput & { isMultiYearWeak: boolean; avgTurnoverCr: number; isCircuitLocked?: boolean };
  isFin: boolean;
  fund: CoreFundamentalInput | null;
  hasCoreFundamentals: boolean;
  angleScores: { technical: number; priceAction: number; fundamentals: number; safety: number };
  stRisk: SectionRiskSnapshot;
  ltRisk: SectionRiskSnapshot;
  valuationUpsidePct: number;
}): {
  shortTermAnalysis: HorizonAnalysis;
  longTermAnalysis: HorizonAnalysis;
  suitabilityTag: SuitabilityTag;
  ltFundOk: boolean;
} {
  const { m, isFin, fund, hasCoreFundamentals, angleScores, stRisk, ltRisk, valuationUpsidePct } = params;
  const above50 = m.currentPrice > m.ema50;
  const isIlliquid = m.currency === '₹' ? m.avgTurnoverCr < 5 : m.avgTurnoverCr < 10;
  const isCircuitLocked = Boolean(m.isCircuitLocked);
  const signedDist20Pct = m.ema20 > 0 ? ((m.currentPrice - m.ema20) / m.ema20) * 100 : 100;

  // 1) SHORT-TERM ENGINE (15D–3M): 40% Tech + 35% PA + 15% Safety + 10% Fund
  // Do NOT reject for high P/E; only reject if isMultiYearWeak || isIlliquid || isCircuitLocked || !stRisk.levelsValid
  const stRaw = r2(
    Math.max(
      2.5,
      Math.min(
        9.5,
        angleScores.technical * 0.4 +
          angleScores.priceAction * 0.35 +
          angleScores.safety * 0.15 +
          angleScores.fundamentals * 0.1
      )
    )
  );
  const stStructurallyWeak =
    m.isMultiYearWeak || isIlliquid || isCircuitLocked || !stRisk.levelsValid || !above50;
  const stRating = stStructurallyWeak ? r2(Math.min(stRaw, 5.4)) : stRaw;

  const stBuyAllowed =
    stRating >= 6.8 &&
    m.rsi14 >= 48 &&
    m.rsi14 <= 66 &&
    signedDist20Pct >= -0.8 &&
    signedDist20Pct <= 3.0 &&
    above50 &&
    m.volumeRatio >= 1.0 &&
    !m.isMultiYearWeak &&
    !isIlliquid &&
    !isCircuitLocked &&
    Boolean(stRisk.levelsValid);

  let stRec: 'BUY' | 'WAIT' | 'AVOID';
  if (
    m.isMultiYearWeak ||
    isIlliquid ||
    isCircuitLocked ||
    !stRisk.levelsValid ||
    stRating < 5.5 ||
    m.rsi14 < 45 ||
    !above50
  ) {
    stRec = 'AVOID';
  } else if (stBuyAllowed) {
    stRec = 'BUY';
  } else {
    stRec = 'WAIT';
  }

  const stSummary =
    stRec === 'BUY'
      ? `Short-Term momentum strong (${stRating.toFixed(1)}/10): RSI ${m.rsi14}, Volume ${m.volumeRatio}x aur CMP 20 EMA zone me hai — ${stRisk.holdingWindow} hold ke liye valid BUY.`
      : stRec === 'WAIT'
        ? `Short-Term trend positive (${stRating.toFixed(1)}/10), par ${stRisk.actionLabel || 'pullback wait'} active hai — 20 EMA zone (${fmtCurr(stRisk.entryMin, m.currency)}–${fmtCurr(stRisk.entryMax, m.currency)}) par entry wait karein.`
        : `Short-Term setup weak (${stRating.toFixed(1)}/10) — ${!stRisk.levelsValid ? 'SL > 8.5% / invalid levels' : isCircuitLocked ? 'circuit-lock risk' : isIlliquid ? 'low liquidity' : m.isMultiYearWeak ? 'multi-year weak trend' : !above50 ? '50 EMA ke neeche hai' : 'RSI < 45'}. Fresh Short-Term BUY avoid karein.`;

  // 2) LONG-TERM ENGINE (6M–5Y): 48% Fund + 22% Safety + 16% PA + 14% Tech (or 30/30/25/15 if partial fundamentals)
  const ltRaw = r2(
    Math.max(
      2.5,
      Math.min(
        9.5,
        hasCoreFundamentals
          ? angleScores.fundamentals * 0.48 +
              angleScores.safety * 0.22 +
              angleScores.priceAction * 0.16 +
              angleScores.technical * 0.14
          : angleScores.technical * 0.3 +
              angleScores.priceAction * 0.3 +
              angleScores.safety * 0.25 +
              angleScores.fundamentals * 0.15
      )
    )
  );
  const debtBad =
    !isFin &&
    fund?.debtToEquityRatio !== null &&
    fund?.debtToEquityRatio !== undefined &&
    fund.debtToEquityRatio > 1.5;
  const roePct = fund?.roePct ?? null;
  const ltFundOk =
    !debtBad &&
    (roePct === null || roePct >= (isFin ? 12 : 13)) &&
    valuationUpsidePct >= -12;

  const ltStructurallyWeak =
    m.isMultiYearWeak ||
    isIlliquid ||
    isCircuitLocked ||
    !ltRisk.levelsValid ||
    debtBad ||
    (roePct !== null && roePct < 8);
  const ltRating = ltStructurallyWeak ? r2(Math.min(ltRaw, 5.4)) : ltRaw;

  const inLtAccumZone = m.ema50 > 0 && m.currentPrice >= m.ema50 * 0.98 && m.currentPrice <= m.ema50 * 1.08;
  const ltBuyAllowed =
    ltRating >= 6.8 &&
    ltFundOk &&
    !m.isMultiYearWeak &&
    !isIlliquid &&
    !isCircuitLocked &&
    Boolean(ltRisk.levelsValid) &&
    m.rsi14 >= 40 &&
    m.rsi14 <= 65 &&
    inLtAccumZone;

  let ltRec: 'BUY' | 'WAIT' | 'AVOID';
  if (
    !ltRisk.levelsValid ||
    m.isMultiYearWeak ||
    isIlliquid ||
    isCircuitLocked ||
    !ltFundOk ||
    ltRating < 5.5
  ) {
    ltRec = 'AVOID';
  } else if (ltBuyAllowed) {
    ltRec = 'BUY';
  } else {
    ltRec = 'WAIT';
  }

  const ltSummary =
    ltRec === 'BUY'
      ? `Long-Term compounder setup strong (${ltRating.toFixed(1)}/10): fundamentals pass, 50–20 EMA accumulation zone & RSI ${m.rsi14} healthy — ${ltRisk.holdingWindow} ke liye BUY.`
      : ltRec === 'WAIT'
        ? `Long-Term quality healthy (${ltRating.toFixed(1)}/10), par price 50 EMA accumulation zone se bahar hai — ${fmtCurr(ltRisk.entryMin, m.currency)}–${fmtCurr(ltRisk.entryMax, m.currency)} ke paas accumulate karein.`
        : `Long-Term risk high (${ltRating.toFixed(1)}/10) — ${!ltRisk.levelsValid ? 'invalid levels' : isCircuitLocked ? 'circuit-lock risk' : m.isMultiYearWeak ? 'multi-year weak trend' : debtBad ? 'high debt (D/E > 1.5)' : 'fundamental/valuation gate fail (ROE/Fair Value)'}. Abhi avoid karein.`;

  const stSuitable = stRec !== 'AVOID' && stRating >= 6.3 && above50 && Boolean(stRisk.levelsValid);
  const ltSuitable = ltRec !== 'AVOID' && ltRating >= 6.3 && ltFundOk && Boolean(ltRisk.levelsValid);

  let suitabilityTag: SuitabilityTag;
  if (stSuitable && ltSuitable) {
    suitabilityTag = 'Suitable for Both Short-Term & Long-Term';
  } else if (stSuitable && !ltSuitable) {
    suitabilityTag = 'Suitable for Short-Term Only';
  } else if (!stSuitable && ltSuitable) {
    suitabilityTag = 'Suitable for Long-Term Only';
  } else {
    suitabilityTag = 'Avoid Both (Weak / Risky)';
  }

  return {
    shortTermAnalysis: {
      horizon: 'short_term',
      label: 'Short-Term',
      timeframe: '15 Days – 3 Months',
      holdingWindow: stRisk.holdingWindow,
      rating: stRating,
      recommendation: stRec,
      actionLabel: stRec === 'BUY' ? 'CMP Entry Allowed' : stRec === 'WAIT' ? (stRisk.actionLabel || 'WAIT — Pullback to 20 EMA') : (stRisk.actionLabel || 'AVOID'),
      summary: stSummary,
      entryMin: stRisk.entryMin,
      entryMax: stRisk.entryMax,
      entryMid: stRisk.entryMid ?? r2((stRisk.entryMin + stRisk.entryMax) / 2),
      stopLoss: stRisk.stopLoss,
      trailedSlAfterT1: stRisk.trailedSlAfterT1,
      target1: stRisk.target1,
      target2: stRisk.target2,
      riskReward: stRisk.riskReward,
      levelsValid: Boolean(stRisk.levelsValid),
    },
    longTermAnalysis: {
      horizon: 'long_term',
      label: 'Long-Term',
      timeframe: '6 Months – 5 Years',
      holdingWindow: ltRisk.holdingWindow,
      rating: ltRating,
      recommendation: ltRec,
      actionLabel: ltRec === 'BUY' ? 'Accumulate at CMP (50–20 EMA)' : ltRec === 'WAIT' ? (ltRisk.actionLabel || 'WAIT — Accumulate near 50 EMA') : (ltRisk.actionLabel || 'AVOID'),
      summary: ltSummary,
      entryMin: ltRisk.entryMin,
      entryMax: ltRisk.entryMax,
      entryMid: ltRisk.entryMid ?? r2((ltRisk.entryMin + ltRisk.entryMax) / 2),
      stopLoss: ltRisk.stopLoss,
      trailedSlAfterT1: ltRisk.trailedSlAfterT1,
      target1: ltRisk.target1,
      target2: ltRisk.target2,
      riskReward: ltRisk.riskReward,
      levelsValid: Boolean(ltRisk.levelsValid),
    },
    suitabilityTag,
    ltFundOk,
  };
}

// ============================================================================
// POSITION & PURPOSE ACTION ENGINE (mode === 'EXISTING_HOLDING', 2-Horizon Only)
// ============================================================================
export function evaluateExistingHoldingPosition(params: {
  holding: ExistingHoldingInput;
  purpose: DeepResearchPurpose;
  selectedPlan: SectionRiskSnapshot;
  currentPrice: number;
  ema20: number;
  ema50: number;
  nearestPivotLow: number;
  rsi14: number;
  isMultiYearWeak: boolean;
  isIlliquid: boolean;
  isCircuitLocked: boolean;
  isFin: boolean;
  fund: CoreFundamentalInput | null;
  valuationUpsidePct: number;
  asOfDate?: string;
  currency?: '₹';
}): PositionAuditSummary {
  const {
    holding,
    purpose,
    selectedPlan,
    currentPrice,
    ema20,
    ema50,
    nearestPivotLow,
    rsi14,
    isMultiYearWeak,
    isIlliquid,
    isCircuitLocked,
    isFin,
    fund,
    valuationUpsidePct,
    asOfDate,
    currency = '₹',
  } = params;

  const buyPrice = r2(Math.max(0.01, holding.buyPrice));
  const quantity = Math.max(1, Math.round(holding.quantity));
  const wantToAverage = Boolean(holding.wantToAverage);
  const buyDate = (holding.buyDate || '').trim() || new Date().toISOString().slice(0, 10);

  const investedValue = r2(buyPrice * quantity);
  const currentValue = r2(currentPrice * quantity);
  const pnlRs = r2(currentValue - investedValue);
  const pnlPct = investedValue > 0 ? r2((pnlRs / investedValue) * 100) : 0;

  // Holding days & Indian Equity Tax Status (LTCG >= 365 days vs STCG < 365 days)
  const parsedBuyMs = Date.parse(`${buyDate}T00:00:00Z`);
  const refDateMs = asOfDate ? Date.parse(`${asOfDate.slice(0, 10)}T00:00:00Z`) : Date.now();
  const safeRefMs = Number.isFinite(refDateMs) ? refDateMs : Date.now();
  const holdingDays = Number.isFinite(parsedBuyMs)
    ? Math.max(0, Math.floor((safeRefMs - parsedBuyMs) / (24 * 60 * 60 * 1000)))
    : 0;
  const isLtcg = holdingDays >= 365;
  const taxStatus = isLtcg
    ? 'LTCG Eligible (12.5% above ₹1.25L)'
    : 'STCG Applicable (20%)';

  // Long-Term fundamental health check (ROE >= 13% [Bank 12%], D/E <= 1.5, Fair Value Upside >= -12%)
  const debtBad =
    !isFin &&
    fund?.debtToEquityRatio !== null &&
    fund?.debtToEquityRatio !== undefined &&
    fund.debtToEquityRatio > 1.5;
  const roePct = fund?.roePct ?? null;
  const roeOk = roePct === null || roePct >= (isFin ? 12 : 13);
  const valOk = valuationUpsidePct >= -12;
  const ltFundOk = !debtBad && roeOk && valOk;

  // Support proximity check (near 20 EMA, 50 EMA, or nearestPivotLow within ±3.5%)
  const supportCandidates = [
    { label: '20 EMA', value: ema20 },
    { label: '50 EMA', value: ema50 },
    { label: 'Pivot Support', value: nearestPivotLow },
  ].filter((s) => Number.isFinite(s.value) && s.value > 0);

  let closestSupport = supportCandidates[0] || { label: '20 EMA', value: currentPrice };
  let minSupportDistPct = Infinity;
  for (const s of supportCandidates) {
    const distPct = Math.abs((currentPrice - s.value) / s.value) * 100;
    if (distPct < minSupportDistPct) {
      minSupportDistPct = distPct;
      closestSupport = s;
    }
  }
  const nearSupport = minSupportDistPct <= 3.5;
  const rsiInAverageZone = rsi14 >= 38 && rsi14 <= 56;
  const drawdownInAverageZone = pnlPct <= -4.5 && pnlPct >= -18.0;

  // Averaging Safety Gate (canAverage)
  const averageBlockedReasons: string[] = [];
  if (isMultiYearWeak) averageBlockedReasons.push('Multi-year downtrend / weak structure');
  if (isIlliquid) averageBlockedReasons.push('Low liquidity / execution risk');
  if (isCircuitLocked) averageBlockedReasons.push('Circuit-locked sessions detected');
  if (purpose === 'long_term' && !ltFundOk) {
    averageBlockedReasons.push('Long-Term fundamentals/valuation criteria fail (ROE/D-E/Fair Value)');
  }
  if (!drawdownInAverageZone) {
    averageBlockedReasons.push(
      pnlPct > -4.5
        ? `Drawdown (${pnlPct.toFixed(1)}%) abhi -4.5% se kam hai (average ki zarurat nahi)`
        : `Drawdown (${pnlPct.toFixed(1)}%) -18% se zyada deep hai (falling knife risk)`
    );
  }
  if (!nearSupport) {
    averageBlockedReasons.push(
      `Price support (${closestSupport.label} ${fmtCurr(closestSupport.value, currency)}) se ${minSupportDistPct.toFixed(1)}% door hai`
    );
  }
  if (!rsiInAverageZone) {
    averageBlockedReasons.push(`RSI ${rsi14.toFixed(1)} healthy averaging zone (38–56) ke bahar hai`);
  }

  const canAverage = averageBlockedReasons.length === 0;

  const activeStopLoss = selectedPlan.stopLoss;
  const trailedStopLoss =
    selectedPlan.trailedSlAfterT1 && selectedPlan.trailedSlAfterT1 > 0
      ? selectedPlan.trailedSlAfterT1
      : computeTrailingSlAfterT1(buyPrice, activeStopLoss);
  const target1 = selectedPlan.target1;
  const target2 = selectedPlan.target2;

  // Priority Action Verdict (Strict Order 1 -> 5)
  let actionCode: PositionActionCode;
  let actionTitle: string;
  let actionDetail: string;
  let averagePlan: PositionAveragePlan | undefined;

  if (currentPrice < activeStopLoss || isMultiYearWeak || (purpose === 'long_term' && !ltFundOk)) {
    actionCode = 'EXIT_SL_OR_WEAK';
    actionTitle = currentPrice < activeStopLoss ? 'EXIT — SL HIT' : 'EXIT — WEAK STRUCTURE';
    const exitReasons: string[] = [];
    if (currentPrice < activeStopLoss) {
      exitReasons.push(`CMP ${fmtCurr(currentPrice, currency)} active SL ${fmtCurr(activeStopLoss, currency)} ke neeche toot gaya hai`);
    }
    if (isMultiYearWeak) {
      exitReasons.push('multi-year structure weak hai');
    }
    if (purpose === 'long_term' && !ltFundOk) {
      exitReasons.push('Long-Term fundamentals/valuation weak ho gaye hain');
    }
    actionDetail = `${exitReasons.join(' + ')}. Position exit karein — bilkul AVERAGE MAT karein (capital bachayein).`;
  } else if (currentPrice >= target2 || (currentPrice >= target1 && rsi14 > 72)) {
    actionCode = 'BOOK_PROFIT';
    actionTitle = 'BOOK PROFIT';
    const triggerNote =
      currentPrice >= target2
        ? `Target 2 (${fmtCurr(target2, currency)}) achieve ho chuka hai`
        : `Target 1 (${fmtCurr(target1, currency)}) ke upar RSI ${rsi14.toFixed(1)} (>72) overbought hai`;
    actionDetail = `${triggerNote}. 50%–70% profit book karein aur bachi quantity ka SL ${fmtCurr(trailedStopLoss, currency)} par trail kar dein.`;
  } else if (pnlPct <= -4.5 && wantToAverage && canAverage) {
    actionCode = 'AVERAGE_SUPPORT';
    const supportAnchor = closestSupport.value > 0 ? closestSupport.value : currentPrice;
    const avgMin = r2(Math.min(currentPrice, supportAnchor) * 0.992);
    const avgMax = r2(Math.max(currentPrice, supportAnchor) * 1.008);
    const avgMid = r2((avgMin + avgMax) / 2);
    actionTitle = `AVERAGE AT ${fmtCurr(avgMid, currency)}`;
    // Conservative 50% add sizing so position never over-leverages on a dip
    const suggestedAddQty = Math.max(1, Math.round(quantity * 0.5));
    const projectedNewAvgPrice = r2(
      (buyPrice * quantity + avgMid * suggestedAddQty) / (quantity + suggestedAddQty)
    );
    averagePlan = {
      averageBuyZoneMin: avgMin,
      averageBuyZoneMax: avgMax,
      suggestedAddQty,
      projectedNewAvgPrice,
      commonStopLoss: activeStopLoss,
    };
    actionDetail = `Stock ${closestSupport.label} (${fmtCurr(supportAnchor, currency)}) support ke paas hai aur RSI ${rsi14.toFixed(1)} healthy hai. ${fmtCurr(avgMin, currency)}–${fmtCurr(avgMax, currency)} zone me +${suggestedAddQty} qty add karne par naya Avg ${fmtCurr(projectedNewAvgPrice, currency)} hoga; common SL ${fmtCurr(activeStopLoss, currency)} strict rakhein.`;
  } else if (pnlPct < 0 && wantToAverage && !canAverage) {
    actionCode = 'HOLD_NO_AVERAGE';
    actionTitle = 'DO NOT AVERAGE';
    const resistRef = Math.max(ema20, target1 * 0.98);
    actionDetail = `Abhi naya paisa mat lagayein (${averageBlockedReasons.slice(0, 2).join('; ')}). Existing qty SL ${fmtCurr(activeStopLoss, currency)} ke saath hold karein aur 20 EMA / Resistance (${fmtCurr(resistRef, currency)}) ke paas bounce par trim karein.`;
  } else {
    actionCode = 'HOLD_TREND';
    actionTitle = 'HOLD & TRAIL SL';
    actionDetail = `Trend intact hai aur CMP strict SL ${fmtCurr(activeStopLoss, currency)} ke upar hai. T1 ${fmtCurr(target1, currency)} par partial profit book karein aur SL ${fmtCurr(trailedStopLoss, currency)} par trail karke T2 ${fmtCurr(target2, currency)} tak hold karein.`;
  }

  return {
    mode: 'EXISTING_HOLDING',
    purpose,
    buyPrice,
    quantity,
    buyDate,
    wantToAverage,
    investedValue,
    currentValue,
    pnlRs,
    pnlPct,
    holdingDays,
    taxStatus,
    isLtcg,
    actionCode,
    actionTitle,
    actionDetail,
    canAverage,
    averageBlockedReasons,
    averagePlan,
    activeStopLoss,
    trailedStopLoss,
    target1,
    target2,
  };
}

// ============================================================================
// INDIAN MARKET HOURS (NSE/BSE) NEWS VALIDITY ENGINE
// Off-market hours & Sat/Sun/Holidays are NEVER counted against news calls!
// - News during market hours (09:15–15:30): Active today, closes next trading morning (09:15)
// - News after market close (15:30+) / weekend / holiday: Scheduled for NEXT open trading day (09:15–15:30),
//   closes the following trading morning (09:15) -> shows CLOSED (never "NO ENTRY")
// ============================================================================
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MARKET_OPEN_MIN = 9 * 60 + 15; // 09:15 AM
const MARKET_CLOSE_MIN = 15 * 60 + 30; // 03:30 PM

// Fixed annual national Indian exchange holidays (MM-DD)
const FIXED_INDIAN_MARKET_HOLIDAYS = new Set(['01-26', '05-01', '08-15', '10-02', '12-25']);

interface IstDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  dow: number; // 0=Sun..6=Sat
  hour: number;
  minute: number;
  minutesOfDay: number;
  dateIso: string; // YYYY-MM-DD
}

function getIstParts(utcMs: number): IstDateParts {
  const shifted = new Date(utcMs + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dow = shifted.getUTCDay();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return {
    year,
    month,
    day,
    dow,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    dateIso: `${year}-${mm}-${dd}`,
  };
}

function istToUtcMs(year: number, month: number, day: number, hour: number, minute: number): number {
  return Date.UTC(year, month - 1, day, hour, minute, 0, 0) - IST_OFFSET_MS;
}

export function isIndianTradingDay(year: number, month: number, day: number): boolean {
  const d = new Date(Date.UTC(year, month - 1, day));
  const dow = d.getUTCDay();
  if (dow === 0 || dow === 6) return false; // Sunday / Saturday
  const mmdd = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (FIXED_INDIAN_MARKET_HOLIDAYS.has(mmdd)) return false;
  return true;
}

function addDaysIst(year: number, month: number, day: number, deltaDays: number): {
  year: number;
  month: number;
  day: number;
} {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function nextTradingDayAfter(year: number, month: number, day: number): {
  year: number;
  month: number;
  day: number;
} {
  let cur = addDaysIst(year, month, day, 1);
  for (let i = 0; i < 10; i++) {
    if (isIndianTradingDay(cur.year, cur.month, cur.day)) return cur;
    cur = addDaysIst(cur.year, cur.month, cur.day, 1);
  }
  return cur;
}

function formatShortDayDate(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month - 1, day));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1];
  return `${weekday}, ${String(day).padStart(2, '0')} ${mon}`;
}

function formatTime12h(hour24: number, minute: number): string {
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const h12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${suffix}`;
}

export interface NewsMarketWindowInfo {
  isMarketOpenNow: boolean;
  isCollectionWindowOpen: boolean;
  isAfterCloseOrPreMarket: boolean;
  marketSessionStatus: 'LIVE_MARKET_ENTRY' | 'NEXT_MARKET_OPEN' | 'SESSION_CLOSED';
  entryWindowStartAt: string;
  entryWindowEndAt: string;
  autoCloseAt: string;
  entryWindowLabel: string;
  tradingDateLabel: string;
  isExpiredClosed: boolean;
  marketHoursElapsed: number;
  marketHoursRemaining: number;
  statusHeadline: string;
}

const NEWS_PREMARKET_CUTOFF_MIN = 9 * 60; // 09:00 AM — new News calls freeze at 09:00 AM until 03:30 PM close

export interface NewsCollectionWindowState {
  isCollectionOpen: boolean; // true from 03:30 PM after close until 09:00 AM next morning (and weekends/holidays)
  isMarketOpenNow: boolean; // true from 09:15 AM to 03:30 PM on trading days
  targetSessionDateLabel: string;
  nextCollectionLabel: string;
}

export function getNewsCollectionWindowState(nowMs: number = Date.now()): NewsCollectionWindowState {
  const nowIst = getIstParts(nowMs);
  const isTradingToday = isIndianTradingDay(nowIst.year, nowIst.month, nowIst.day);
  const isMarketOpenNow =
    isTradingToday &&
    nowIst.minutesOfDay >= MARKET_OPEN_MIN &&
    nowIst.minutesOfDay < MARKET_CLOSE_MIN;

  // Freeze strictly between 09:00 AM and 03:30 PM on trading days — NO new News calls during live market!
  const isFrozenWindow =
    isTradingToday &&
    nowIst.minutesOfDay >= NEWS_PREMARKET_CUTOFF_MIN &&
    nowIst.minutesOfDay < MARKET_CLOSE_MIN;

  const targetDay =
    isTradingToday && nowIst.minutesOfDay < MARKET_CLOSE_MIN
      ? { year: nowIst.year, month: nowIst.month, day: nowIst.day }
      : nextTradingDayAfter(nowIst.year, nowIst.month, nowIst.day);

  return {
    isCollectionOpen: !isFrozenWindow,
    isMarketOpenNow,
    targetSessionDateLabel: formatShortDayDate(targetDay.year, targetDay.month, targetDay.day),
    nextCollectionLabel: '03:30 PM',
  };
}

export function computeNewsMarketWindow(
  publishedAtIso: string,
  nowMs: number = Date.now()
): NewsMarketWindowInfo {
  const pubMsRaw = Date.parse(publishedAtIso);
  const pubMs = Number.isNaN(pubMsRaw) ? nowMs : pubMsRaw;

  const pubIst = getIstParts(pubMs);
  const nowIst = getIstParts(nowMs);
  const collectionState = getNewsCollectionWindowState(nowMs);
  const isMarketOpenNow = collectionState.isMarketOpenNow;

  const isPubTradingDay = isIndianTradingDay(pubIst.year, pubIst.month, pubIst.day);
  // True after-close (>= 15:30 PM), pre-market (< 09:00 AM), or weekend/holiday news
  const isAfterCloseOrPreMarket =
    !isPubTradingDay ||
    pubIst.minutesOfDay < NEWS_PREMARKET_CUTOFF_MIN ||
    pubIst.minutesOfDay >= MARKET_CLOSE_MIN;

  // Strict After-Close (03:30 PM) -> Pre-Market (09:00 AM) -> Intraday Open-to-Close (09:15 AM – 03:30 PM):
  // 1) Pre-market news on a trading day (< 09:00 AM) -> THAT SAME trading day 09:15 AM – 03:30 PM
  // 2) After-close news (>= 15:30 PM), weekend/holiday news, or >= 09:00 AM -> NEXT open trading day 09:15 AM – 03:30 PM
  let sessionDay: { year: number; month: number; day: number };
  const startHour = 9;
  const startMin = 15;

  if (isPubTradingDay && pubIst.minutesOfDay < NEWS_PREMARKET_CUTOFF_MIN) {
    sessionDay = { year: pubIst.year, month: pubIst.month, day: pubIst.day };
  } else {
    sessionDay = nextTradingDayAfter(pubIst.year, pubIst.month, pubIst.day);
  }

  const entryStartMs = istToUtcMs(
    sessionDay.year,
    sessionDay.month,
    sessionDay.day,
    startHour,
    startMin
  );
  const entryEndMs = istToUtcMs(sessionDay.year, sessionDay.month, sessionDay.day, 15, 30);
  // Strict Intraday Open-to-Close discipline: auto-closes cleanly at 03:30 PM Market Close on sessionDay!
  const autoCloseMs = entryEndMs;

  const tradingDateLabel = formatShortDayDate(sessionDay.year, sessionDay.month, sessionDay.day);
  const entryWindowLabel = `${tradingDateLabel} · Entry 09:15 AM · Exit 03:30 PM`;

  const totalSessionHours = Math.max(0.5, (entryEndMs - entryStartMs) / (60 * 60 * 1000));

  if (nowMs >= autoCloseMs) {
    return {
      isMarketOpenNow,
      isCollectionWindowOpen: collectionState.isCollectionOpen,
      isAfterCloseOrPreMarket,
      marketSessionStatus: 'SESSION_CLOSED',
      entryWindowStartAt: new Date(entryStartMs).toISOString(),
      entryWindowEndAt: new Date(entryEndMs).toISOString(),
      autoCloseAt: new Date(autoCloseMs).toISOString(),
      entryWindowLabel,
      tradingDateLabel,
      isExpiredClosed: true,
      marketHoursElapsed: r2(totalSessionHours),
      marketHoursRemaining: 0,
      statusHeadline: `Closed · ${tradingDateLabel} 03:30 PM Exit Complete`,
    };
  }

  if (nowMs < entryStartMs) {
    return {
      isMarketOpenNow,
      isCollectionWindowOpen: collectionState.isCollectionOpen,
      isAfterCloseOrPreMarket,
      marketSessionStatus: 'NEXT_MARKET_OPEN',
      entryWindowStartAt: new Date(entryStartMs).toISOString(),
      entryWindowEndAt: new Date(entryEndMs).toISOString(),
      autoCloseAt: new Date(autoCloseMs).toISOString(),
      entryWindowLabel,
      tradingDateLabel,
      isExpiredClosed: false,
      marketHoursElapsed: 0,
      marketHoursRemaining: r2(totalSessionHours),
      statusHeadline: `Open Entry: ${tradingDateLabel} 09:15 AM · Close Exit 03:30 PM`,
    };
  }

  // Live trading window: 09:15 AM – 03:30 PM on sessionDay
  const elapsed = Math.max(0, (nowMs - entryStartMs) / (60 * 60 * 1000));
  const remaining = Math.max(0, (entryEndMs - nowMs) / (60 * 60 * 1000));
  return {
    isMarketOpenNow,
    isCollectionWindowOpen: collectionState.isCollectionOpen,
    isAfterCloseOrPreMarket,
    marketSessionStatus: 'LIVE_MARKET_ENTRY',
    entryWindowStartAt: new Date(entryStartMs).toISOString(),
    entryWindowEndAt: new Date(entryEndMs).toISOString(),
    autoCloseAt: new Date(autoCloseMs).toISOString(),
    entryWindowLabel,
    tradingDateLabel,
    isExpiredClosed: false,
    marketHoursElapsed: r2(elapsed),
    marketHoursRemaining: r2(remaining),
    statusHeadline: `Live: Entry 09:15 AM · Close Exit 03:30 PM (${r2(remaining)}h left)`,
  };
}
