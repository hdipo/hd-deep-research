import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Radar } from 'lucide-react';
import type {
  CorporateEventStage,
  EvaluatedEventTrade,
  EventV2DecisionJson,
  StrategyConfig,
} from '../events/types';
import { formatInr } from '../events/engine';
import {
  applyLiveQuoteToRadarItem,
  computeRealizedExitOutcome,
  dedupeWatchlistRadarItems,
  evaluateRadarItem,
  getTodayIso,
  loadPersistedFutureRadarState,
  savePersistedFutureRadarState,
} from '../events/radarEngine';
import {
  fetchLiveBseUpcomingCorpActions,
  fetchLiveQuotesWithRegime,
  runEventV2AiAuditRequest,
  type EventMarketRegimeSnapshot,
} from '../events/liveQuoteSync';
import type { FutureRadarItem } from '../events/radarTypes';
import { FutureTradeRadar } from '../events/FutureTradeRadar';
import { TradeAuditDrawer } from '../events/TradeAuditDrawer';
import type { PlannerLang } from '../events/ScreenerCalculator';
import { StrategyRulebook } from '../events/StrategyRulebook';

interface EventsViewProps {
  remoteConfig?: unknown;
  onOpenDeepResearch?: (symbol: string) => void;
}

type EventSubView = 'radar' | 'rules';

const CAPITAL_PRESETS = [
  { label: '₹50K', value: 50_000 },
  { label: '₹1L', value: 100_000 },
  { label: '₹2.5L', value: 250_000 },
  { label: '₹5L', value: 500_000 },
  { label: '₹10L', value: 1_000_000 },
  { label: '₹25L', value: 2_500_000 },
];

const MAX_INVEST_PRESETS = [
  { label: '₹25K', value: 25_000 },
  { label: '₹50K', value: 50_000 },
  { label: '₹1L', value: 100_000 },
  { label: '₹1.85L', value: 185_000 },
  { label: '₹2.5L', value: 250_000 },
];

function mergeLiveBseItems(prev: FutureRadarItem[], liveItems: FutureRadarItem[]): {
  merged: FutureRadarItem[];
  addedCount: number;
} {
  const todayIso = getTodayIso();
  // Prune any expired WATCHLIST items (keep BOUGHT & EXITED) and strip any stale demo cards
  const activePrev = prev.filter((p) => {
    if (p.isSample || p.id.startsWith('radar_sample_')) return false;
    if (
      p.lifecycle === 'WATCHLIST' &&
      p.recordDateConfirmed &&
      p.record.recordOrExDate &&
      p.record.recordOrExDate < todayIso
    ) {
      return false;
    }
    return true;
  });

  const existingKeys = new Set(
    activePrev.map((p) => `${p.record.symbol}_${p.record.eventType}_${p.record.recordOrExDate}`)
  );

  const updatedPrev = activePrev.map((p) => {
    const key = `${p.record.symbol}_${p.record.eventType}_${p.record.recordOrExDate}`;
    const match = liveItems.find(
      (li) => `${li.record.symbol}_${li.record.eventType}_${li.record.recordOrExDate}` === key
    );
    if (!match || !match.liveCmp) return p;

    const patched = applyLiveQuoteToRadarItem(p, match.liveCmp, match.liveCmpUpdatedAt, {
      exchange: match.record.exchange,
      scripCode: match.record.bseScripCode,
      isin: match.record.isin,
      gapPct: match.record.entryDayGapUpPct,
      aboveEma20: match.record.aboveEma20,
      aboveEma50: match.record.aboveEma50,
      aboveEma200: match.record.aboveEma200,
      rsi14: match.record.rsi14,
      avgDailyValueCr: match.record.avgDailyValueCr,
      high52W: match.record.high52W,
      distanceFrom52WHighPct: match.record.distanceFrom52WHighPct,
      volumeMultiple: match.record.announcementVolumeMultiple,
      closeInTop30PctRange: match.record.closeInTop30PctRange,
      upperCircuitLocked: match.record.upperCircuitLocked,
      marketCapCr: match.record.marketCapCr,
      avgDelivery5dPct: match.record.avgDelivery5dPct,
      preAnnounce15dReturnPct: match.record.preAnnounce15dReturnPct,
      asmGsmFlag: match.record.asmGsmFlag,
      roePct: match.record.roePct,
      netProfitPositive: match.record.netProfitPositive,
      yoyGrowthPositive: match.record.yoyGrowthPositive,
      healthyFreeReserves: match.record.healthyFreeReserves,
      boardMeetingDate: match.record.boardMeetingDate ?? null,
      finalApprovalDate: match.record.finalApprovalDate ?? null,
      boardMeetingPrice: match.record.boardMeetingPrice ?? null,
      finalApprovalPrice: match.record.finalApprovalPrice ?? null,
      announceToFinalPct: match.record.announceToFinalPct ?? null,
      finalToTodayPct: match.record.finalToTodayPct ?? null,
      announceToTodayPct: match.record.announceToTodayPct ?? null,
      buybackOfferPrice:
        match.record.eventType === 'BUYBACK' && match.record.buybackPrice && match.record.buybackPrice > 0
          ? match.record.buybackPrice
          : null,
      buybackOfferType:
        match.record.eventType === 'BUYBACK' && match.record.offerType
          ? match.record.offerType
          : null,
    });

    // Preserve newly discovered Filing PDF URL or official Buyback Offer Price if missing locally
    const nextRec = { ...patched.record };
    if (!nextRec.sourceFilingUrl && match.record.sourceFilingUrl) {
      nextRec.sourceFilingUrl = match.record.sourceFilingUrl;
    }
    if (
      nextRec.eventType === 'BUYBACK' &&
      (!nextRec.buybackPrice || nextRec.buybackPrice <= 0) &&
      match.record.buybackPrice &&
      match.record.buybackPrice > 0
    ) {
      nextRec.buybackPrice = match.record.buybackPrice;
      nextRec.preRecordPeakPrice = Math.round(match.record.buybackPrice * 0.95);
    }
    return { ...patched, record: nextRec };
  });

  const existingConfirmedStockKinds = new Set<string>();
  for (const p of activePrev) {
    if (p.lifecycle !== 'WATCHLIST' || !p.recordDateConfirmed) continue;
    existingConfirmedStockKinds.add(`sym:${p.record.symbol.toUpperCase()}::${p.record.eventType}`);
    if (p.record.bseScripCode?.trim()) {
      existingConfirmedStockKinds.add(`sc:${p.record.bseScripCode.trim()}::${p.record.eventType}`);
    }
  }

  const brandNew = liveItems.filter((li) => {
    const exactKey = `${li.record.symbol}_${li.record.eventType}_${li.record.recordOrExDate}`;
    if (existingKeys.has(exactKey)) return false;
    // Never add an unconfirmed auto-synced filing card if a confirmed Ex-Date card already exists for the same stock+eventType
    if (!li.recordDateConfirmed && li.id.startsWith('radar_bse_')) {
      const symKind = `sym:${li.record.symbol.toUpperCase()}::${li.record.eventType}`;
      const scKind = li.record.bseScripCode?.trim()
        ? `sc:${li.record.bseScripCode.trim()}::${li.record.eventType}`
        : '';
      if (
        existingConfirmedStockKinds.has(symKind) ||
        (scKind && existingConfirmedStockKinds.has(scKind))
      ) {
        return false;
      }
    }
    return true;
  });

  const combined = brandNew.length > 0 ? [...brandNew, ...updatedPrev] : updatedPrev;
  const deduped = dedupeWatchlistRadarItems(combined);

  return {
    merged: deduped,
    addedCount: brandNew.length,
  };
}

export const EventsView: React.FC<EventsViewProps> = ({ remoteConfig, onOpenDeepResearch }) => {
  const initialPersisted = useMemo(() => loadPersistedFutureRadarState(), []);
  const remoteApiBaseUrl =
    remoteConfig && typeof remoteConfig === 'object' && 'apiBaseUrl' in remoteConfig
      ? String((remoteConfig as { apiBaseUrl?: string }).apiBaseUrl || '')
      : undefined;

  // Clean 2-Tab Event Desk: Live Radar + Rules & Tax
  const [subView, setSubView] = useState<EventSubView>('radar');
  const [lang, setLang] = useState<PlannerLang>('hinglish');

  const [config, setConfig] = useState<StrategyConfig>(initialPersisted.config);
  const [radarItems, setRadarItems] = useState<FutureRadarItem[]>(initialPersisted.radarItems);
  const [isSyncingPrices, setIsSyncingPrices] = useState(false);
  const [isLoadingBseEvents, setIsLoadingBseEvents] = useState(
    initialPersisted.radarItems.length === 0
  );
  const [syncStatusMessage, setSyncStatusMessage] = useState<string | null>(null);
  const [showCapitalControls, setShowCapitalControls] = useState(false);
  const [marketRegime, setMarketRegime] = useState<EventMarketRegimeSnapshot | null>(null);
  const [aiAuditingIds, setAiAuditingIds] = useState<Record<string, boolean>>({});
  const [selectedAuditTrade, setSelectedAuditTrade] = useState<EvaluatedEventTrade | null>(null);

  // Persist to isolated Event V3 localStorage key
  useEffect(() => {
    savePersistedFutureRadarState({
      config,
      radarItems,
      customBacktestRecords: [],
      initializedDefaults: true,
    });
  }, [config, radarItems]);

  // Sync live NSE/BSE prices, V2 Technicals/Fundamentals & Market Regime
  const syncLivePricesForItems = async (targetItems: FutureRadarItem[], showToast: boolean) => {
    if (targetItems.length === 0) return;
    setIsSyncingPrices(true);
    try {
      const { quotes, marketRegime: fetchedRegime } = await fetchLiveQuotesWithRegime(
        targetItems.map((it) => ({
          symbol: it.record.symbol,
          stockName: it.record.stockName,
          exchange: it.record.exchange,
          scripCode: it.record.bseScripCode,
          eventType: it.record.eventType,
          boardMeetingDate: it.record.boardMeetingDate || undefined,
          finalApprovalDate: it.record.finalApprovalDate || undefined,
          fallbackPrice: it.record.entryPrice,
        })),
        remoteApiBaseUrl
      );
      if (fetchedRegime) {
        setMarketRegime(fetchedRegime);
        setConfig((prev) =>
          prev.marketRegimeBearish === fetchedRegime.bearish
            ? prev
            : { ...prev, marketRegimeBearish: fetchedRegime.bearish }
        );
      }
      if (quotes.size > 0) {
        setRadarItems((prev) =>
          prev.map((it) => {
            const symUpper = it.record.symbol.toUpperCase();
            const q =
              quotes.get(`${symUpper}::${it.record.eventType}`) || quotes.get(symUpper);
            return q ? applyLiveQuoteToRadarItem(it, q.latestPrice, q.checkedAt, q) : it;
          })
        );
        if (showToast) {
          const regimeNote = fetchedRegime
            ? fetchedRegime.bearish
              ? ' · Bearish Regime (-50% Split/Bonus)'
              : ' · Bullish Regime (100%)'
            : '';
          setSyncStatusMessage(
            `Live NSE/BSE V2 CMP, EMA/RSI, MCap, Delivery, 15D Return & ASM synced for ${quotes.size} stock${quotes.size === 1 ? '' : 's'}${regimeNote}.`
          );
        }
      } else if (showToast) {
        setSyncStatusMessage('Live quote feed abhi respond nahi kar raha — existing prices retained.');
      }
    } catch {
      if (showToast) {
        setSyncStatusMessage('Live CMP sync failed — please retry in a moment.');
      }
    } finally {
      setIsSyncingPrices(false);
    }
  };

  const radarItemsRef = useRef<FutureRadarItem[]>(radarItems);
  useEffect(() => {
    radarItemsRef.current = radarItems;
  }, [radarItems]);

  // Auto-load All-India 4,500+ NSE & BSE Buybacks, Splits & Bonuses + live technicals & market regime
  // Runs on open, every 5 minutes while visible, and on tab resume / reconnect.
  useEffect(() => {
    let cancelled = false;
    let lastAutoSyncMs = 0;

    const runSilentFullEventSync = async (minGapMs = 0) => {
      if (cancelled) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (minGapMs > 0 && now - lastAutoSyncMs < minGapMs) return;
      lastAutoSyncMs = now;

      if (radarItemsRef.current.length > 0) {
        await syncLivePricesForItems(radarItemsRef.current, false);
      }
      if (cancelled) return;
      setIsLoadingBseEvents(true);
      try {
        const liveBseItems = await fetchLiveBseUpcomingCorpActions(remoteApiBaseUrl);
        if (!cancelled && liveBseItems.length > 0) {
          setRadarItems((prev) => mergeLiveBseItems(prev, liveBseItems).merged);
        }
        // Also fetch Market Regime if radarItems was initially empty so header shows live Bullish/Bearish regime
        if (!cancelled && radarItemsRef.current.length === 0 && liveBseItems.length > 0) {
          const { marketRegime: fetchedRegime } = await fetchLiveQuotesWithRegime(
            liveBseItems.slice(0, 1).map((li) => ({
              symbol: li.record.symbol,
              exchange: li.record.exchange,
              scripCode: li.record.bseScripCode,
            })),
            remoteApiBaseUrl
          );
          if (!cancelled && fetchedRegime) {
            setMarketRegime(fetchedRegime);
            setConfig((prev) =>
              prev.marketRegimeBearish === fetchedRegime.bearish
                ? prev
                : { ...prev, marketRegimeBearish: fetchedRegime.bearish }
            );
          }
        }
      } catch {
        // Non-blocking: keep existing items if feed temporarily fails
      } finally {
        if (!cancelled) setIsLoadingBseEvents(false);
      }
    };

    void runSilentFullEventSync(0);

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void runSilentFullEventSync(4 * 60_000);
      }
    }, 5 * 60_000);

    const handleResumeSync = () => {
      if (document.visibilityState === 'visible') {
        void runSilentFullEventSync(2 * 60_000);
      }
    };
    document.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('online', handleResumeSync);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('online', handleResumeSync);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const radarAlertCount = useMemo(() => {
    const today = getTodayIso();
    return radarItems.filter((it) => !it.isSample && evaluateRadarItem(it, config, today).isExitAlert)
      .length;
  }, [radarItems, config]);

  // === Radar Handlers ===
  const handleAddOrUpdateRadarItem = (item: FutureRadarItem) => {
    setRadarItems((prev) => {
      const idx = prev.findIndex((x) => x.id === item.id);
      if (idx >= 0) {
        const next = prev.slice();
        next[idx] = item;
        return next;
      }
      return [item, ...prev];
    });
    const rec = item.record;
    const needsMilestoneSync =
      (rec.boardMeetingDate && rec.boardMeetingPrice == null) ||
      (rec.finalApprovalDate && rec.finalApprovalPrice == null) ||
      (!rec.boardMeetingDate && !rec.finalApprovalDate);
    if (needsMilestoneSync && rec.symbol) {
      void syncLivePricesForItems([item], false);
    }
  };

  const handleMarkBought = (id: string, buyPrice: number, buyDate: string, quantity: number) => {
    setRadarItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              lifecycle: 'BOUGHT',
              actualBuyPrice: buyPrice,
              actualBuyDate: buyDate,
              actualQuantity: quantity,
            }
          : item
      )
    );
  };

  const handleMarkExited = (id: string, exitPrice: number, exitDate: string) => {
    const target = radarItems.find((x) => x.id === id);
    if (!target) return;

    const evalRadar = evaluateRadarItem(target, config, getTodayIso());
    const outcome = computeRealizedExitOutcome({
      buyPrice: evalRadar.effectiveEntryPrice,
      sellPrice: exitPrice,
      quantity: evalRadar.effectiveQuantity,
    });

    setRadarItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              lifecycle: 'EXITED',
              actualExitPrice: exitPrice,
              actualExitDate: exitDate,
              realizedNetPnl: outcome.netPnl,
              realizedNetRoiPct: outcome.netRoiPct,
              realizedCost: outcome.cost,
              realizedStcgTax: outcome.stcgTax,
            }
          : item
      )
    );
  };

  const handleDeleteRadarItem = (id: string) => {
    setRadarItems((prev) => prev.filter((x) => x.id !== id));
  };

  const handleLoadLiveBseEvents = async () => {
    setIsLoadingBseEvents(true);
    setSyncStatusMessage(null);
    try {
      const liveItems = await fetchLiveBseUpcomingCorpActions(remoteApiBaseUrl);
      if (liveItems.length === 0) {
        setSyncStatusMessage(
          'All-India 4,500+ NSE/BSE feed me abhi koi naya upcoming Buyback / Split / Bonus announcement nahi mila.'
        );
        return;
      }
      let addedCount = 0;
      setRadarItems((prev) => {
        const res = mergeLiveBseItems(prev, liveItems);
        addedCount = res.addedCount;
        return res.merged;
      });
      setSyncStatusMessage(
        addedCount > 0
          ? `All-India 4,500+ NSE & BSE scan complete: ${addedCount} naye corporate action${addedCount === 1 ? '' : 's'} add ho gaye (total ${liveItems.length} live events).`
          : `All-India 4,500+ NSE & BSE scan refreshed: ${liveItems.length} live Buyback/Split/Bonus events updated with real CMP, MCap, Delivery %, 15D Return & ASM.`
      );
    } catch {
      setSyncStatusMessage('Live NSE/BSE feed fetch nahi ho paya — kripya dubara try karein.');
    } finally {
      setIsLoadingBseEvents(false);
    }
  };

  const handleRunAiAudit = async (
    item: FutureRadarItem,
    filingText?: string
  ): Promise<EventV2DecisionJson | null> => {
    setAiAuditingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const { decision: result, auditedAt } = await runEventV2AiAuditRequest({
        payload: {
          record: item.record,
          config,
        },
        filingText,
        remoteApiBaseUrl,
      });

      setRadarItems((prev) =>
        prev.map((it) => {
          if (it.id !== item.id) return it;
          const nextRec = { ...it.record };
          const aiStage = result.stock_info.event_stage as CorporateEventStage | undefined;
          if (
            aiStage === 'INTIMATION_ONLY' ||
            aiStage === 'BOARD_APPROVED' ||
            aiStage === 'RECORD_DATE_DECLARED'
          ) {
            nextRec.eventStage = aiStage;
          }
          if (result.extracted_event_details.combined_dilution_red_flag) {
            nextRec.combinedDilutionRedFlag = true;
          }
          if (typeof result.extracted_event_details.promoter_participating === 'boolean') {
            nextRec.promoterParticipating = result.extracted_event_details.promoter_participating;
          }
          if (
            nextRec.eventType === 'BUYBACK' &&
            (!nextRec.buybackPrice || nextRec.buybackPrice <= 0)
          ) {
            const priceMatch = result.extracted_event_details.ratio_or_offer_price.match(
              /(\d[\d,]*(?:\.\d+)?)/
            );
            if (priceMatch) {
              const parsedOffer = Number(priceMatch[1].replace(/,/g, ''));
              if (Number.isFinite(parsedOffer) && parsedOffer > 0) {
                nextRec.buybackPrice = parsedOffer;
              }
            }
          }
          if (
            result.stock_info.market_cap_cr > 0 &&
            (nextRec.marketCapCr == null || nextRec.marketCapCr <= 0)
          ) {
            nextRec.marketCapCr = result.stock_info.market_cap_cr;
          }
          return {
            ...it,
            record: nextRec,
            aiAuditResult: result,
            aiAuditedAt: auditedAt,
          };
        })
      );
      return result;
    } finally {
      setAiAuditingIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const navItems: Array<{
    id: EventSubView;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    {
      id: 'radar',
      label: 'Live Radar',
      icon: <Radar className="w-3.5 h-3.5" />,
      badge: radarAlertCount > 0 ? radarAlertCount : undefined,
    },
    {
      id: 'rules',
      label: 'Rules & Tax',
      icon: <BookOpen className="w-3.5 h-3.5" />,
    },
  ];

  return (
    <div className="space-y-3.5">
      {/* Compact Header, Clean 2-Tab Navigation & Collapsible Capital Bar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h1 className="text-lg sm:text-xl font-display font-bold tracking-tight text-slate-900 dark:text-white">
                {lang === 'hinglish' ? 'Event Trade Radar (V2)' : 'Corporate Event Radar (V2)'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                All-India 4,500+ NSE &amp; BSE · Buyback · Stock Split · Bonus Issue
              </p>
            </div>

            {/* Compact Hinglish / EN Toggle */}
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-[#0B0F17] shrink-0 sm:hidden">
              <button
                type="button"
                onClick={() => setLang('hinglish')}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                  lang === 'hinglish'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Hinglish
              </button>
              <button
                type="button"
                onClick={() => setLang('english')}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                  lang === 'english'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                EN
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Clean 2-Tab Sub-Navigation */}
            <nav
              aria-label="Event Tab Sub-Views"
              className="grid grid-cols-2 sm:inline-flex flex-1 sm:flex-none rounded-xl border border-slate-200 dark:border-slate-800 p-1 bg-slate-50 dark:bg-[#0B0F17] gap-1"
            >
              {navItems.map((item) => {
                const active = subView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSubView(item.id)}
                    className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-blue-700 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                    {item.badge !== undefined && (
                      <span
                        className={`px-1 py-0.2 rounded text-[10px] font-mono font-bold ${
                          active
                            ? 'bg-amber-400 text-slate-950'
                            : 'bg-amber-500 text-white'
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="hidden sm:inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-[#0B0F17] shrink-0">
              <button
                type="button"
                onClick={() => setLang('hinglish')}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                  lang === 'hinglish'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Hinglish
              </button>
              <button
                type="button"
                onClick={() => setLang('english')}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                  lang === 'english'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                EN
              </button>
            </div>
          </div>
        </div>

        {/* One-line Capital & Market Regime Bar */}
        <div className="pt-2.5 border-t border-slate-200/80 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600 dark:text-slate-400">
              <span>
                Max Invest:{' '}
                <strong className="font-mono text-blue-700 dark:text-blue-400">
                  {formatInr(config.maxInvestPerTrade ?? 50_000)}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Capital:{' '}
                <strong className="font-mono text-slate-900 dark:text-white">
                  {formatInr(config.tradingCapital)}
                </strong>
              </span>
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span className="hidden sm:inline text-slate-500 dark:text-slate-400">
                Per Trade:{' '}
                {formatInr(
                  Math.min(
                    (config.tradingCapital * config.splitBonusAllocationPct) / 100,
                    config.maxInvestPerTrade ?? 50_000
                  ) * (config.marketRegimeBearish ? 0.5 : 1)
                )}{' '}
                ({config.splitBonusAllocationPct}%)
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={`font-mono font-semibold ${
                  config.marketRegimeBearish
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
                title={
                  marketRegime
                    ? marketRegime.summary
                    : 'Market Regime (Nifty 50 & Smallcap vs 50-EMA)'
                }
              >
                {config.marketRegimeBearish ? 'Bearish (-50% Split/Bonus)' : 'Bullish Regime'}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShowCapitalControls((prev) => !prev)}
              className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-blue-700 dark:text-blue-400 transition-colors"
            >
              {showCapitalControls
                ? lang === 'hinglish'
                  ? 'Band Karein'
                  : 'Done'
                : lang === 'hinglish'
                  ? 'Limit Badlein'
                  : 'Edit Limit'}
            </button>
          </div>

          {showCapitalControls && (
            <div className="space-y-3 pt-1">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs tabular-nums">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    {lang === 'hinglish' ? 'Max Invest / Trade (Limit)' : 'Max Invest per Trade'}
                  </span>
                  <span className="font-mono font-bold text-blue-700 dark:text-blue-400">
                    {formatInr(config.maxInvestPerTrade ?? 50_000)}
                  </span>
                </div>
                <input
                  type="range"
                  min={10_000}
                  max={250_000}
                  step={5_000}
                  value={Math.min(250_000, config.maxInvestPerTrade ?? 50_000)}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, maxInvestPerTrade: Number(e.target.value) }))
                  }
                  aria-label="Max Invest Per Trade"
                  className="w-full accent-blue-700 cursor-pointer"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  {MAX_INVEST_PRESETS.map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() =>
                        setConfig((prev) => ({ ...prev, maxInvestPerTrade: preset.value }))
                      }
                      className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border transition-colors ${
                        (config.maxInvestPerTrade ?? 50_000) === preset.value
                          ? 'border-blue-700 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-center pt-2 border-t border-slate-200/80 dark:border-slate-800">
                <div className="lg:col-span-8 flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-xs tabular-nums">
                    <span className="text-slate-600 dark:text-slate-400">Total Trading Capital</span>
                    <span className="font-mono font-semibold text-slate-900 dark:text-white">
                      {formatInr(config.tradingCapital)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={50_000}
                    max={5_000_000}
                    step={50_000}
                    value={Math.min(5_000_000, config.tradingCapital)}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, tradingCapital: Number(e.target.value) }))
                    }
                    aria-label="Trading Capital"
                    className="w-full accent-blue-700 cursor-pointer"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    {CAPITAL_PRESETS.map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() =>
                          setConfig((prev) => ({ ...prev, tradingCapital: preset.value }))
                        }
                        className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border transition-colors ${
                          config.tradingCapital === preset.value
                            ? 'border-blue-700 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-4 flex flex-col gap-2 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 pt-2.5 lg:pt-0 lg:pl-4">
                  <div className="flex items-center justify-between lg:justify-end gap-2.5">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Split / Bonus %:
                    </span>
                    <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-[#0B0F17]">
                      {[20, 22, 25].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() =>
                            setConfig((prev) => ({ ...prev, splitBonusAllocationPct: pct }))
                          }
                          className={`px-2.5 py-1 rounded-md text-xs font-mono font-semibold transition-colors ${
                            config.splitBonusAllocationPct === pct
                              ? 'bg-blue-700 text-white'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {pct}%
                        </button>
                      ))}
                    </div>
                  </div>
                  <label className="flex items-center justify-between lg:justify-end gap-2 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                    <span>Bearish Regime (-50% Split/Bonus)</span>
                    <input
                      type="checkbox"
                      checked={Boolean(config.marketRegimeBearish)}
                      onChange={(e) =>
                        setConfig((prev) => ({ ...prev, marketRegimeBearish: e.target.checked }))
                      }
                      className="rounded border-slate-300 text-amber-600"
                    />
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* SUB-VIEW 1: Live All-India Event Trade Radar */}
      {subView === 'radar' && (
        <FutureTradeRadar
          items={radarItems}
          config={config}
          lang={lang}
          onAddOrUpdateItem={handleAddOrUpdateRadarItem}
          onMarkBought={handleMarkBought}
          onMarkExited={handleMarkExited}
          onDeleteItem={handleDeleteRadarItem}
          onSyncLivePrices={() => void syncLivePricesForItems(radarItems, true)}
          onLoadLiveBseEvents={() => void handleLoadLiveBseEvents()}
          onRunAiAudit={handleRunAiAudit}
          aiAuditingIds={aiAuditingIds}
          isSyncingPrices={isSyncingPrices}
          isLoadingBseEvents={isLoadingBseEvents}
          syncStatusMessage={syncStatusMessage}
          onInspectAudit={(trade) => setSelectedAuditTrade(trade)}
          onOpenDeepResearch={onOpenDeepResearch}
        />
      )}

      {/* SUB-VIEW 2: V2 All-India Rulebook & FY 2026-27 Tax Formula */}
      {subView === 'rules' && (
        <StrategyRulebook lang={lang} onChangeLang={setLang} />
      )}

      {/* Shared Trade Audit Drawer (7 Universal Filters + Strategy Rules Breakdown) */}
      <TradeAuditDrawer
        trade={selectedAuditTrade}
        onClose={() => setSelectedAuditTrade(null)}
      />
    </div>
  );
};
