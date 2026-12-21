import {
  DEFAULT_ETF_DIP_CONFIG,
  type EtfBasketSummary,
  type EtfDipConfig,
  type EtfDipStatus,
  type EtfGttLadderRow,
  type EtfLiveQuote,
  type EtfMarketWindowInfo,
  type EtfPositionSummary,
  type EtfSignalRow,
  type EtfTradeEntry,
  type EtfWatchlistItem,
} from './etfDipTypes';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Evaluates current NSE execution timing window in IST (Asia/Kolkata).
 * New entries are permitted ONLY after 9:30 AM IST (Mon-Fri, 9:30 AM - 3:30 PM IST)
 * to avoid 9:15-9:30 AM opening volatility, wide spreads, and iNAV mismatch.
 */
export function getEtfMarketEntryWindow(now: Date = new Date()): EtfMarketWindowInfo {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const weekday = parts.find((p) => p.type === 'weekday')?.value || 'Mon';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || '0');
  const totalMin = hour * 60 + minute;

  const istTimeLabel = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} IST`;
  const isWeekend = weekday === 'Sat' || weekday === 'Sun';

  if (isWeekend) {
    return {
      state: 'CLOSED',
      label: 'Market Closed',
      detail: 'Weekend · Next entry check Mon 9:30 AM IST',
      istTimeLabel,
      canEnterNow: false,
    };
  }

  // 9:15 AM - 9:29 AM IST (Opening spread / iNAV guard)
  if (totalMin >= 9 * 60 + 15 && totalMin < 9 * 60 + 30) {
    return {
      state: 'PRE_930',
      label: 'WAIT 9:30 AM IST',
      detail: 'Avoid 9:15–9:30 AM opening spread & iNAV mismatch',
      istTimeLabel,
      canEnterNow: false,
    };
  }

  // 9:30 AM - 3:30 PM IST
  if (totalMin >= 9 * 60 + 30 && totalMin <= 15 * 60 + 30) {
    return {
      state: 'OPEN_POST_930',
      label: 'Entry Window Open',
      detail: 'Post-9:30 AM IST · Use Limit order after checking spread',
      istTimeLabel,
      canEnterNow: true,
    };
  }

  if (totalMin < 9 * 60 + 15) {
    return {
      state: 'PRE_930',
      label: 'WAIT 9:30 AM IST',
      detail: 'Pre-market · Fresh entry allowed after 9:30 AM IST',
      istTimeLabel,
      canEnterNow: false,
    };
  }

  return {
    state: 'CLOSED',
    label: 'Market Closed',
    detail: 'After 3:30 PM · Next entry check 9:30 AM IST',
    istTimeLabel,
    canEnterNow: false,
  };
}

export function getMultiplierForStep(step: number, config: EtfDipConfig): number {
  const seq =
    Array.isArray(config.multipliers) && config.multipliers.length > 0
      ? config.multipliers
      : DEFAULT_ETF_DIP_CONFIG.multipliers;
  const idx = Math.max(0, Math.min(Math.floor(step) - 1, seq.length - 1));
  const raw = Number(seq[idx]);
  return Number.isFinite(raw) && raw > 0 ? raw : 1.0;
}

/**
 * Compounding tapering sequence:
 * Step 1: baseAmount * m[0]  => 5,000 * 1.0   = 5,000
 * Step 2: prev * m[1]        => 5,000 * 2.0   = 10,000
 * Step 3: prev * m[2]        => 10,000 * 1.75 = 17,500
 * Step 4: prev * m[3]        => 17,500 * 1.5  = 26,250
 * Step 5: prev * m[4]        => 26,250 * 1.25 = 32,813
 * Step 6+: prev * m[5]       => 32,813 * 1.0  = 32,813
 */
export function computeStepAmount(step: number, config: EtfDipConfig): number {
  const safeStep = Math.max(1, Math.floor(step));
  const base =
    Number.isFinite(config.baseAmount) && config.baseAmount > 0
      ? config.baseAmount
      : DEFAULT_ETF_DIP_CONFIG.baseAmount;

  let amount = Math.round(base * getMultiplierForStep(1, config));
  for (let s = 2; s <= safeStep; s++) {
    amount = Math.round(amount * getMultiplierForStep(s, config));
  }
  return amount;
}

export function sortTradesChronologically(trades: EtfTradeEntry[]): EtfTradeEntry[] {
  return [...trades].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.createdAt.localeCompare(b.createdAt);
  });
}

function calcDaysBetween(fromDateIso: string, now: Date = new Date()): number {
  const parsed = Date.parse(`${fromDateIso}T00:00:00Z`);
  if (Number.isNaN(parsed)) return 0;
  const diff = now.getTime() - parsed;
  return Math.max(0, Math.floor(diff / (24 * 60 * 60 * 1000)));
}

export function computeTradeSummaryForTicker(
  allTrades: EtfTradeEntry[],
  ticker: string,
  now: Date = new Date()
): EtfPositionSummary {
  const norm = ticker.trim().toUpperCase();
  const trades = sortTradesChronologically(
    allTrades.filter((t) => t.ticker.trim().toUpperCase() === norm)
  );

  let unitsHeld = 0;
  let costBasis = 0;
  let realizedPnl = 0;
  let totalBoughtQty = 0;
  let totalSoldQty = 0;
  const activeBuySteps = new Set<number>();
  let fallbackBuyCount = 0;
  let firstActiveBuyDate: string | null = null;
  let lastActiveBuyDate: string | null = null;
  let lastBuyPrice: number | null = null;
  let activeCycleTrades: EtfTradeEntry[] = [];

  for (const t of trades) {
    const qty = Number(t.qty);
    const price = Number(t.price);
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price <= 0) {
      continue;
    }

    if (t.side === 'BUY') {
      if (unitsHeld <= 1e-6) {
        firstActiveBuyDate = t.date;
        activeCycleTrades = [];
      }
      unitsHeld += qty;
      costBasis += qty * price;
      totalBoughtQty += qty;
      lastActiveBuyDate = t.date;
      lastBuyPrice = price;
      activeCycleTrades.push(t);
      if (t.step !== null && Number.isFinite(t.step) && t.step >= 1) {
        activeBuySteps.add(Math.floor(t.step));
      } else {
        fallbackBuyCount += 1;
      }
    } else {
      const avgBefore = unitsHeld > 0 ? costBasis / unitsHeld : 0;
      const sellQty = Math.min(qty, unitsHeld);
      if (sellQty > 0) {
        realizedPnl += sellQty * (price - avgBefore);
        costBasis -= sellQty * avgBefore;
        unitsHeld -= sellQty;
      }
      totalSoldQty += qty;
      activeCycleTrades.push(t);
      if (unitsHeld <= 1e-6) {
        unitsHeld = 0;
        costBasis = 0;
        activeBuySteps.clear();
        fallbackBuyCount = 0;
        firstActiveBuyDate = null;
        lastActiveBuyDate = null;
        lastBuyPrice = null;
        activeCycleTrades = [];
      }
    }
  }

  const avgBuyPrice = unitsHeld > 0 ? costBasis / unitsHeld : 0;
  const completedStepNumbers = Array.from(activeBuySteps).sort((a, b) => a - b);
  const completedSteps = Math.max(
    completedStepNumbers.length > 0 ? Math.max(...completedStepNumbers) : 0,
    completedStepNumbers.length + fallbackBuyCount
  );
  const daysHeld = firstActiveBuyDate && unitsHeld > 0 ? calcDaysBetween(firstActiveBuyDate, now) : 0;

  return {
    ticker: norm,
    unitsHeld: round2(unitsHeld),
    avgBuyPrice: round2(avgBuyPrice),
    deployedCapital: round2(costBasis),
    realizedPnl: round2(realizedPnl),
    totalBoughtQty: round2(totalBoughtQty),
    totalSoldQty: round2(totalSoldQty),
    completedSteps,
    completedStepNumbers,
    firstActiveBuyDate,
    lastActiveBuyDate,
    lastBuyPrice: lastBuyPrice !== null ? round2(lastBuyPrice) : null,
    daysHeld,
    activeCycleTrades,
  };
}

export function computeEtfSignalRow(
  item: EtfWatchlistItem,
  quote: EtfLiveQuote | null,
  allTrades: EtfTradeEntry[],
  config: EtfDipConfig,
  marketWindow: EtfMarketWindowInfo = getEtfMarketEntryWindow()
): EtfSignalRow {
  const position = computeTradeSummaryForTicker(allTrades, item.ticker);

  let effectivePrice: number | null = null;
  let priceSource: 'live' | 'manual' | 'none' = 'none';
  if (quote && typeof quote.price === 'number' && Number.isFinite(quote.price) && quote.price > 0) {
    effectivePrice = quote.price;
    priceSource = 'live';
  } else if (
    typeof item.manualPrice === 'number' &&
    Number.isFinite(item.manualPrice) &&
    item.manualPrice > 0
  ) {
    effectivePrice = item.manualPrice;
    priceSource = 'manual';
  }

  let effectiveAth: number | null = null;
  let athSource: 'custom' | 'auto' | 'none' = 'none';
  if (typeof item.ath === 'number' && Number.isFinite(item.ath) && item.ath > 0) {
    effectiveAth = item.ath;
    athSource = 'custom';
  } else if (
    quote &&
    typeof quote.fetchedAth === 'number' &&
    Number.isFinite(quote.fetchedAth) &&
    quote.fetchedAth > 0
  ) {
    effectiveAth = quote.fetchedAth;
    athSource = 'auto';
  }

  const dipInterval =
    Number.isFinite(config.dipIntervalPct) && config.dipIntervalPct > 0
      ? config.dipIntervalPct
      : DEFAULT_ETF_DIP_CONFIG.dipIntervalPct;
  const breakoutPct =
    Number.isFinite(config.breakoutPct) && config.breakoutPct > 0
      ? config.breakoutPct
      : DEFAULT_ETF_DIP_CONFIG.breakoutPct;
  const anchorMode = config.entryAnchorMode === 'ath_fixed' ? 'ath_fixed' : 'last_entry';
  const maxSteps =
    Number.isFinite(config.maxStepsPerEtf) && config.maxStepsPerEtf >= 1
      ? Math.floor(config.maxStepsPerEtf)
      : DEFAULT_ETF_DIP_CONFIG.maxStepsPerEtf;
  const maxCap =
    Number.isFinite(config.maxCapitalPerEtf) && config.maxCapitalPerEtf > 0
      ? config.maxCapitalPerEtf
      : DEFAULT_ETF_DIP_CONFIG.maxCapitalPerEtf;
  const trailingRunPct =
    Number.isFinite(config.trailingRunProfitPct) && config.trailingRunProfitPct > 0
      ? config.trailingRunProfitPct
      : DEFAULT_ETF_DIP_CONFIG.trailingRunProfitPct;

  const dropFromAthPct =
    effectivePrice !== null && effectiveAth !== null && effectiveAth > 0
      ? round2(((effectiveAth - effectivePrice) / effectiveAth) * 100)
      : null;

  // Anchor price logic:
  // - 'last_entry' (Fresh Step 1 mode):
  //     * If holding units: anchor from actual last BUY price (next step = lastBuyPrice * (1 - dipInterval%))
  //     * If no active units: anchor from ATH so Step 1 triggers once >= dipInterval% below ATH
  // - 'ath_fixed': always anchor from ATH (step k = ATH * (1 - k * dipInterval%))
  const useLastEntryAnchor =
    anchorMode === 'last_entry' && position.unitsHeld > 0 && position.lastBuyPrice !== null;

  const anchorPrice: number | null = useLastEntryAnchor
    ? position.lastBuyPrice
    : effectiveAth;
  const anchorSource: 'last_entry' | 'ath' | 'none' = useLastEntryAnchor
    ? 'last_entry'
    : effectiveAth !== null
      ? 'ath'
      : 'none';

  const dropFromAnchorPct =
    effectivePrice !== null && anchorPrice !== null && anchorPrice > 0
      ? round2(((anchorPrice - effectivePrice) / anchorPrice) * 100)
      : null;

  const breakoutTargetPrice =
    effectiveAth !== null && effectiveAth > 0
      ? round2(effectiveAth * (1 + breakoutPct / 100))
      : null;

  const nextStep = Math.max(1, position.completedSteps + 1);
  const nextAmount = computeStepAmount(nextStep, config);

  let capReason: string | null = null;
  if (position.unitsHeld > 0 && nextStep > maxSteps) {
    capReason = `Max ${maxSteps} steps reached`;
  } else if (position.unitsHeld > 0 && position.deployedCapital + nextAmount > maxCap * 1.02) {
    capReason = `Cap ₹${Math.round(maxCap).toLocaleString('en-IN')} reached`;
  }
  const isCapped = capReason !== null;

  let nextTargetPrice: number | null = null;
  if (!isCapped) {
    if (useLastEntryAnchor && position.lastBuyPrice !== null) {
      nextTargetPrice = round2(position.lastBuyPrice * (1 - dipInterval / 100));
    } else if (effectiveAth !== null && effectiveAth > 0) {
      const dropSteps = anchorMode === 'last_entry' ? 1 : nextStep;
      const frac = (dropSteps * dipInterval) / 100;
      nextTargetPrice = frac < 0.95 ? round2(effectiveAth * (1 - frac)) : null;
    }
  }

  const refBuyPrice =
    effectivePrice !== null && nextTargetPrice !== null && effectivePrice <= nextTargetPrice
      ? effectivePrice
      : nextTargetPrice;
  const suggestedQty =
    !isCapped && refBuyPrice !== null && refBuyPrice > 0 ? Math.floor(nextAmount / refBuyPrice) : 0;

  const distanceToNextStepPct =
    effectivePrice !== null && nextTargetPrice !== null && effectivePrice > 0
      ? round2(((effectivePrice - nextTargetPrice) / effectivePrice) * 100)
      : null;

  const distanceToBreakoutPct =
    effectivePrice !== null && breakoutTargetPrice !== null && effectivePrice > 0
      ? round2(((breakoutTargetPrice - effectivePrice) / effectivePrice) * 100)
      : null;

  const persistedBreakout =
    effectiveAth !== null &&
    item.breakoutSeenAth !== null &&
    Math.abs(item.breakoutSeenAth - effectiveAth) / effectiveAth < 0.005;
  const recentHighBreakout =
    breakoutTargetPrice !== null &&
    quote?.recentHigh30d !== null &&
    quote?.recentHigh30d !== undefined &&
    quote.recentHigh30d >= breakoutTargetPrice;
  const hasBreakoutSeen = persistedBreakout || recentHighBreakout;

  const trailingRunAlert =
    effectivePrice !== null &&
    effectiveAth !== null &&
    effectiveAth > 0 &&
    effectivePrice >= effectiveAth * (1 + trailingRunPct / 100);

  let rawTriggerHit = false;
  let status: EtfDipStatus = 'WAIT';

  if (effectivePrice !== null && effectiveAth !== null && effectiveAth > 0) {
    if (breakoutTargetPrice !== null && effectivePrice >= breakoutTargetPrice) {
      status = '+5% BREAKOUT';
    } else if (
      hasBreakoutSeen &&
      effectivePrice >= effectiveAth * 0.985 &&
      effectivePrice <= effectiveAth * 1.015
    ) {
      status = 'RETEST BOOK 50%';
    } else if (isCapped) {
      status = 'CAP REACHED';
    } else if (nextTargetPrice !== null && effectivePrice <= nextTargetPrice) {
      rawTriggerHit = true;
      status = marketWindow.canEnterNow ? 'BUY READY' : 'WAIT 9:30 AM';
    } else {
      status = 'WAIT';
    }
  } else if (isCapped) {
    status = 'CAP REACHED';
  }

  const currentValue =
    effectivePrice !== null && position.unitsHeld > 0
      ? round2(position.unitsHeld * effectivePrice)
      : position.deployedCapital;
  const unrealizedPnl =
    effectivePrice !== null && position.unitsHeld > 0
      ? round2(currentValue - position.deployedCapital)
      : 0;
  const unrealizedPnlPct =
    position.deployedCapital > 0 ? round2((unrealizedPnl / position.deployedCapital) * 100) : 0;

  return {
    item,
    quote,
    effectivePrice,
    priceSource,
    effectiveAth,
    athSource,
    dropFromAthPct,
    dropFromAnchorPct,
    anchorPrice,
    anchorSource,
    breakoutTargetPrice,
    distanceToNextStepPct,
    distanceToBreakoutPct,
    completedSteps: position.completedSteps,
    completedStepNumbers: position.completedStepNumbers,
    nextStep,
    nextTargetPrice,
    nextAmount,
    suggestedQty,
    isCapped,
    capReason,
    status,
    rawTriggerHit,
    position,
    currentValue,
    unrealizedPnl,
    unrealizedPnlPct,
    hasBreakoutSeen,
    trailingRunAlert,
  };
}

export function computeBasketSummary(rows: EtfSignalRow[]): EtfBasketSummary {
  let totalDeployedCapital = 0;
  let totalCurrentValue = 0;
  let totalUnrealizedPnl = 0;
  let totalRealizedPnl = 0;
  let cashNeededForNextTrigger = 0;

  for (const row of rows) {
    totalDeployedCapital += row.position.deployedCapital;
    totalCurrentValue += row.currentValue;
    totalUnrealizedPnl += row.unrealizedPnl;
    totalRealizedPnl += row.position.realizedPnl;
    if (!row.isCapped && row.nextTargetPrice !== null) {
      cashNeededForNextTrigger += row.nextAmount;
    }
  }

  return {
    totalDeployedCapital: round2(totalDeployedCapital),
    totalCurrentValue: round2(totalCurrentValue),
    totalUnrealizedPnl: round2(totalUnrealizedPnl),
    totalUnrealizedPnlPct:
      totalDeployedCapital > 0 ? round2((totalUnrealizedPnl / totalDeployedCapital) * 100) : 0,
    totalRealizedPnl: round2(totalRealizedPnl),
    cashNeededForNextTrigger: Math.round(cashNeededForNextTrigger),
  };
}

export function buildGttLadder(
  ath: number | null,
  livePrice: number | null,
  config: EtfDipConfig,
  position: EtfPositionSummary,
  stepsCount = 7
): EtfGttLadderRow[] {
  const interval =
    Number.isFinite(config.dipIntervalPct) && config.dipIntervalPct > 0
      ? config.dipIntervalPct
      : DEFAULT_ETF_DIP_CONFIG.dipIntervalPct;
  const maxSteps = Math.max(
    1,
    Math.min(
      stepsCount,
      Number.isFinite(config.maxStepsPerEtf) && config.maxStepsPerEtf >= 1
        ? Math.floor(config.maxStepsPerEtf)
        : stepsCount
    )
  );
  const anchorMode = config.entryAnchorMode === 'ath_fixed' ? 'ath_fixed' : 'last_entry';
  const useLastEntryAnchor =
    anchorMode === 'last_entry' && position.unitsHeld > 0 && position.lastBuyPrice !== null;

  const baseAnchor = useLastEntryAnchor ? position.lastBuyPrice : ath;
  if (baseAnchor === null || !Number.isFinite(baseAnchor) || baseAnchor <= 0) return [];

  const rows: EtfGttLadderRow[] = [];
  let runningCapital = position.deployedCapital;
  let simQty = position.unitsHeld;
  let simCost = position.deployedCapital;
  const doneSet = new Set(position.completedStepNumbers);

  let lastFuturePrice = useLastEntryAnchor ? (position.lastBuyPrice as number) : null;

  for (let step = 1; step <= maxSteps; step++) {
    const isDone = doneSet.has(step) || step <= position.completedSteps;
    const multiplier = getMultiplierForStep(step, config);
    const buyAmount = computeStepAmount(step, config);

    let dropPct = round2(step * interval);
    let targetPrice = round2(baseAnchor * (1 - dropPct / 100));

    if (useLastEntryAnchor) {
      if (isDone) {
        const doneTrade = position.activeCycleTrades.find(
          (t) => t.side === 'BUY' && t.step === step
        );
        targetPrice = doneTrade ? round2(doneTrade.price) : round2(position.lastBuyPrice as number);
        dropPct =
          ath && ath > 0 ? round2(((ath - targetPrice) / ath) * 100) : round2(step * interval);
      } else {
        const stepsFromLast = step - position.completedSteps;
        dropPct = round2(stepsFromLast * interval);
        targetPrice = round2((lastFuturePrice ?? baseAnchor) * (1 - interval / 100));
        lastFuturePrice = targetPrice;
      }
    } else if (dropPct >= 95) {
      break;
    }

    const qty = targetPrice > 0 ? Math.floor(buyAmount / targetPrice) : 0;
    if (!isDone) {
      runningCapital += buyAmount;
      if (qty > 0) {
        simQty += qty;
        simCost += qty * targetPrice;
      }
    }
    const newAvgPrice = simQty > 0 ? round2(simCost / simQty) : targetPrice;

    const status: 'DONE' | 'HIT' | 'PENDING' = isDone
      ? 'DONE'
      : livePrice !== null && livePrice <= targetPrice
        ? 'HIT'
        : 'PENDING';

    rows.push({
      step,
      dropPct,
      targetPrice,
      multiplier,
      buyAmount,
      cumulativeCapital: round2(runningCapital),
      qty,
      newAvgPrice,
      status,
    });
  }

  return rows;
}
