import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CalendarClock, Info, Radar } from 'lucide-react';
import type {
  CorporateEventStage,
  EvaluatedEventTrade,
  EventV2DecisionJson,
  StrategyConfig,
} from '../events/types';
import {
  applyLiveQuoteToRadarItem,
  archiveAndPruneClosedRadarItems,
  buildClosedSavedLedgerEntry,
  computeRealizedExitOutcome,
  dedupeWatchlistRadarItems,
  evaluateRadarItem,
  getTodayIso,
  loadPersistedClosedSavedLedger,
  loadPersistedFutureRadarState,
  mergeClosedSavedLedgerEntries,
  savePersistedClosedSavedLedger,
  savePersistedFutureRadarState,
} from '../events/radarEngine';
import {
  deleteEventRadarLedger,
  fetchEventRadarLedger,
  fetchLiveBseUpcomingCorpActions,
  fetchLiveQuotesWithRegime,
  runEventV2AiAuditRequest,
  syncEventRadarLedger,
  upsertEventRadarLedger,
  type EventMarketRegimeSnapshot,
} from '../events/liveQuoteSync';
import type { ClosedSavedEventLedgerEntry, FutureRadarItem } from '../events/radarTypes';
import { FutureTradeRadar } from '../events/FutureTradeRadar';
import { TradeAuditDrawer } from '../events/TradeAuditDrawer';
import type { PlannerLang } from '../events/ScreenerCalculator';
import { StrategyRulebook } from '../events/StrategyRulebook';
import { NoticeToMeetingTab } from '../events/NoticeToMeetingTab';

interface EventsViewProps {
  remoteConfig?: unknown;
  onOpenDeepResearch?: (symbol: string) => void;
}

type EventSubView = 'radar' | 'notice_to_meeting' | 'rules';

function mergeLiveBseItems(prev: FutureRadarItem[], liveItems: FutureRadarItem[]): {
  merged: FutureRadarItem[];
  addedCount: number;
} {
  const todayIso = getTodayIso();
  // Auto-archive expired WATCHLIST events into Done (EXITED) and keep all closed events for 90 days
  const activePrev = archiveAndPruneClosedRadarItems(prev, todayIso);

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
      prevClose: match.livePrevClose,
      dayChangePct: match.liveDayChangePct,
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
      priceBandPct: match.record.priceBandPct ?? null,
      marketCapCr: match.record.marketCapCr,
      avgDelivery5dPct: match.record.avgDelivery5dPct,
      preAnnounce15dReturnPct: match.record.preAnnounce15dReturnPct,
      asmGsmFlag: match.record.asmGsmFlag,
      asmGsmDetail: match.record.asmGsmDetail ?? null,
      asmStageLabel: match.record.asmStageLabel ?? null,
      gsmStageLabel: match.record.gsmStageLabel ?? null,
      irpFlag: match.record.irpFlag ?? null,
      bseGroup: match.record.bseGroup ?? null,
      tradingSeries: match.record.tradingSeries ?? null,
      isTradeToTrade: match.record.isTradeToTrade ?? null,
      roePct: match.record.roePct,
      netProfitPositive: match.record.netProfitPositive,
      operatingCashflowCr: match.record.operatingCashflowCr ?? null,
      operatingCashflowPositive: match.record.operatingCashflowPositive ?? null,
      yoyGrowthPositive: match.record.yoyGrowthPositive,
      healthyFreeReserves: match.record.healthyFreeReserves,
      combinedDilutionRedFlag: match.record.combinedDilutionRedFlag ?? null,
      combinedDilutionDetail: match.record.combinedDilutionDetail ?? null,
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
        match.record.eventType === 'BUYBACK' &&
        (match.record.offerType === 'TENDER' || match.record.offerType === 'OPEN_MARKET')
          ? match.record.offerType
          : null,
    });

    // Preserve newly discovered Filing PDF URL, real Announce Date, or official Buyback Offer Price if missing locally
    const nextRec = { ...patched.record };
    if (!nextRec.sourceFilingUrl && match.record.sourceFilingUrl) {
      nextRec.sourceFilingUrl = match.record.sourceFilingUrl;
    }
    if (!nextRec.announceDate && match.record.announceDate) {
      nextRec.announceDate = match.record.announceDate;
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

  // Clean Event Desk: Notice -> Meeting first, Event Radar second, Rules & Tax in right corner
  const [subView, setSubView] = useState<EventSubView>('notice_to_meeting');
  const [lastMainSubView, setLastMainSubView] = useState<'notice_to_meeting' | 'radar'>(
    'notice_to_meeting'
  );
  const [lang, setLang] = useState<PlannerLang>('hinglish');

  const [config, setConfig] = useState<StrategyConfig>(initialPersisted.config);
  const [radarItems, setRadarItems] = useState<FutureRadarItem[]>(initialPersisted.radarItems);
  const [savedLedgerEntries, setSavedLedgerEntries] = useState<ClosedSavedEventLedgerEntry[]>(() =>
    loadPersistedClosedSavedLedger()
  );
  const [isSyncingPrices, setIsSyncingPrices] = useState(false);
  const [isLoadingBseEvents, setIsLoadingBseEvents] = useState(
    initialPersisted.radarItems.length === 0
  );
  const [syncStatusMessage, setSyncStatusMessage] = useState<string | null>(null);
  const [marketRegime, setMarketRegime] = useState<EventMarketRegimeSnapshot | null>(null);
  const [aiAuditingIds, setAiAuditingIds] = useState<Record<string, boolean>>({});
  const [selectedAuditTrade, setSelectedAuditTrade] = useState<EvaluatedEventTrade | null>(null);

  // Persist to isolated Event V3 localStorage key (debounced with guaranteed synchronous flush on hide/unmount — zero data loss)
  const latestPersistPayloadRef = useRef({ config, radarItems });
  latestPersistPayloadRef.current = { config, radarItems };

  useEffect(() => {
    const flushNow = () => {
      const latest = latestPersistPayloadRef.current;
      savePersistedFutureRadarState({
        config: latest.config,
        radarItems: latest.radarItems,
        customBacktestRecords: [],
        initializedDefaults: true,
      });
    };
    const timer = window.setTimeout(flushNow, 300);
    const handleFlushOnHide = () => {
      if (document.visibilityState === 'hidden') flushNow();
    };
    document.addEventListener('visibilitychange', handleFlushOnHide);
    window.addEventListener('pagehide', flushNow);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleFlushOnHide);
      window.removeEventListener('pagehide', flushNow);
      flushNow();
    };
  }, [config, radarItems]);

  // Persist Closed / Saved ledger locally whenever entries change
  useEffect(() => {
    savePersistedClosedSavedLedger(savedLedgerEntries);
  }, [savedLedgerEntries]);

  // Hydrate & merge Closed / Saved ledger from existing server ledger on mount
  const serverLedgerHydratedRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    const hydrateFromServer = async () => {
      try {
        const remote = await fetchEventRadarLedger(remoteApiBaseUrl);
        if (cancelled) return;
        const localSeed: ClosedSavedEventLedgerEntry[] = [];
        const todayIso = getTodayIso();
        for (const it of radarItemsRef.current) {
          if (it.lifecycle === 'EXITED' || it.savedToHistory) {
            const ev = evaluateRadarItem(it, config, todayIso);
            localSeed.push(buildClosedSavedLedgerEntry(ev, null));
          }
        }
        const mergedLocal = mergeClosedSavedLedgerEntries(
          [...savedLedgerEntries, ...localSeed],
          remote
        );
        setSavedLedgerEntries(mergedLocal);
        serverLedgerHydratedRef.current = true;
        if (mergedLocal.length > 0 && mergedLocal.length !== remote.length) {
          const synced = await syncEventRadarLedger(mergedLocal, remoteApiBaseUrl);
          if (!cancelled && synced && synced.length > 0) {
            setSavedLedgerEntries(synced);
          }
        }
      } catch {
        serverLedgerHydratedRef.current = true;
      }
    };
    void hydrateFromServer();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteApiBaseUrl]);

  // Keep Closed / Saved ledger synchronized whenever radarItems update (live prices, auto-exits, manual exits, saved calls)
  useEffect(() => {
    const todayIso = getTodayIso();
    const prevById = new Map(savedLedgerEntries.map((e) => [e.id, e]));
    const updatedFromRadar: ClosedSavedEventLedgerEntry[] = [];
    let hasChanges = false;

    for (const it of radarItems) {
      const existing = prevById.get(it.id);
      if (it.lifecycle === 'EXITED' || it.savedToHistory || existing) {
        const ev = evaluateRadarItem(it, config, todayIso);
        const nextEntry = buildClosedSavedLedgerEntry(ev, existing);
        if (
          !existing ||
          existing.status !== nextEntry.status ||
          existing.exitPrice !== nextEntry.exitPrice ||
          existing.netPnlPct !== nextEntry.netPnlPct ||
          existing.exitReason !== nextEntry.exitReason ||
          existing.entryPrice !== nextEntry.entryPrice
        ) {
          hasChanges = true;
          updatedFromRadar.push(nextEntry);
        }
      }
    }

    if (hasChanges && updatedFromRadar.length > 0) {
      setSavedLedgerEntries((prev) => {
        const merged = mergeClosedSavedLedgerEntries(updatedFromRadar, prev);
        if (serverLedgerHydratedRef.current) {
          void syncEventRadarLedger(merged, remoteApiBaseUrl).catch(() => {});
        }
        return merged;
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [radarItems, config]);

  // Stamp exact date when a stock first passes the filter into BUY / Upcoming list
  useEffect(() => {
    const todayIso = getTodayIso();
    let changed = false;
    const stamped = radarItems.map((it) => {
      if (it.passedDate) return it;
      const ev = evaluateRadarItem(it, config, todayIso);
      if (ev.evaluated.status === 'PASS' || ev.evaluated.status === 'PRE_WATCHLIST') {
        changed = true;
        const createdIso = /^\d{4}-\d{2}-\d{2}/.test(it.createdAt || '')
          ? it.createdAt.slice(0, 10)
          : todayIso;
        return { ...it, passedDate: createdIso || todayIso };
      }
      return it;
    });
    if (changed) {
      setRadarItems(stamped);
    }
  }, [radarItems, config]);

  // Sync live NSE/BSE prices, V2 Technicals/Fundamentals & Market Regime
  const syncLivePricesForItems = async (targetItems: FutureRadarItem[], showToast: boolean) => {
    if (targetItems.length === 0) return;
    setIsSyncingPrices(true);
    try {
      const { quotes, marketRegime: fetchedRegime } = await fetchLiveQuotesWithRegime(
        targetItems.map((it) => {
          let corporateActionFactor: number | undefined;
          if (it.record.eventType === 'SPLIT' && it.record.splitFactor && it.record.splitFactor > 1.05) {
            corporateActionFactor = it.record.splitFactor;
          } else if (
            it.record.eventType === 'BONUS' &&
            it.record.bonusRatioValue &&
            it.record.bonusRatioValue > 0
          ) {
            corporateActionFactor = it.record.bonusRatioValue + 1;
          }
          return {
            symbol: it.record.symbol,
            stockName: it.record.stockName,
            exchange: it.record.exchange,
            scripCode: it.record.bseScripCode,
            eventType: it.record.eventType,
            corporateActionFactor,
            boardMeetingDate: it.record.boardMeetingDate || undefined,
            finalApprovalDate: it.record.finalApprovalDate || undefined,
            fallbackPrice: it.record.entryPrice,
          };
        }),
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

  const handleFetchLivePriceForItem = useCallback(
    async (item: FutureRadarItem): Promise<number | null> => {
      try {
        let corporateActionFactor: number | undefined;
        if (item.record.eventType === 'SPLIT' && item.record.splitFactor && item.record.splitFactor > 1.05) {
          corporateActionFactor = item.record.splitFactor;
        } else if (
          item.record.eventType === 'BONUS' &&
          item.record.bonusRatioValue &&
          item.record.bonusRatioValue > 0
        ) {
          corporateActionFactor = item.record.bonusRatioValue + 1;
        }
        const { quotes } = await fetchLiveQuotesWithRegime(
          [
            {
              symbol: item.record.symbol,
              stockName: item.record.stockName,
              exchange: item.record.exchange,
              scripCode: item.record.bseScripCode,
              eventType: item.record.eventType,
              corporateActionFactor,
              boardMeetingDate: item.record.boardMeetingDate || undefined,
              finalApprovalDate: item.record.finalApprovalDate || undefined,
              fallbackPrice: item.record.entryPrice,
            },
          ],
          remoteApiBaseUrl
        );
        const symUpper = item.record.symbol.toUpperCase();
        const q = quotes.get(`${symUpper}::${item.record.eventType}`) || quotes.get(symUpper);
        if (q && Number.isFinite(q.latestPrice) && q.latestPrice > 0) {
          setRadarItems((prev) =>
            prev.map((it) =>
              it.id === item.id ? applyLiveQuoteToRadarItem(it, q.latestPrice, q.checkedAt, q) : it
            )
          );
          return q.latestPrice;
        }
        return null;
      } catch {
        return null;
      }
    },
    [remoteApiBaseUrl]
  );

  const radarItemsRef = useRef<FutureRadarItem[]>(radarItems);
  useEffect(() => {
    radarItemsRef.current = radarItems;
  }, [radarItems]);

  const subViewRef = useRef<EventSubView>(subView);
  useEffect(() => {
    subViewRef.current = subView;
  }, [subView]);

  const lastAutoSyncMsRef = useRef<number>(0);

  // Auto-load All-India 4,500+ NSE & BSE Buybacks, Splits & Bonuses + live technicals & market regime
  // Runs only when Event Radar sub-tab is active, every 5 minutes while visible, and on tab resume / reconnect.
  useEffect(() => {
    if (subView !== 'radar') return;
    let cancelled = false;

    const runSilentFullEventSync = async (minGapMs = 0) => {
      if (cancelled || subViewRef.current !== 'radar') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (minGapMs > 0 && now - lastAutoSyncMsRef.current < minGapMs) return;
      lastAutoSyncMsRef.current = now;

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

    void runSilentFullEventSync(lastAutoSyncMsRef.current === 0 ? 0 : 2 * 60_000);

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible' && subViewRef.current === 'radar') {
        void runSilentFullEventSync(4 * 60_000);
      }
    }, 5 * 60_000);

    const handleResumeSync = () => {
      if (document.visibilityState === 'visible' && subViewRef.current === 'radar') {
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
  }, [subView]);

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

  const handleSaveToHistory = (id: string) => {
    const target = radarItems.find((x) => x.id === id);
    if (!target) return;

    const todayIso = getTodayIso();
    const nowIso = new Date().toISOString();
    const evalRadar = evaluateRadarItem(target, config, todayIso);
    const savedItem: FutureRadarItem = {
      ...target,
      savedToHistory: true,
      savedAt: target.savedAt || nowIso,
      savedDate: target.savedDate || todayIso,
      savedEntryPrice: target.savedEntryPrice ?? evalRadar.effectiveEntryPrice,
      savedTargetPrice: target.savedTargetPrice ?? evalRadar.evaluated.targetPrice,
      savedStopLossPrice: target.savedStopLossPrice ?? evalRadar.evaluated.stopLossPrice,
      savedQuantity: target.savedQuantity ?? evalRadar.effectiveQuantity,
    };

    const ledgerEntry = buildClosedSavedLedgerEntry(
      evaluateRadarItem(savedItem, config, todayIso),
      savedLedgerEntries.find((e) => e.id === id),
      nowIso
    );

    setRadarItems((prev) => prev.map((it) => (it.id === id ? savedItem : it)));
    setSavedLedgerEntries((prev) => mergeClosedSavedLedgerEntries([ledgerEntry], prev));
    void upsertEventRadarLedger(ledgerEntry, remoteApiBaseUrl).catch(() => {});
    setSyncStatusMessage(
      lang === 'hinglish'
        ? `${target.record.symbol} Closed / Saved history ledger me lock ho gaya.`
        : `${target.record.symbol} saved & locked in Closed / Saved history ledger.`
    );
  };

  const handleDeleteRadarItem = (id: string) => {
    setRadarItems((prev) => prev.filter((x) => x.id !== id));
    setSavedLedgerEntries((prev) => prev.filter((x) => x.id !== id));
    void deleteEventRadarLedger(id, remoteApiBaseUrl).catch(() => {});
  };

  const handleDeleteHistoryEntry = (id: string) => {
    setSavedLedgerEntries((prev) => prev.filter((x) => x.id !== id));
    setRadarItems((prev) =>
      prev.flatMap((x) => {
        if (x.id !== id) return [x];
        if (x.lifecycle === 'EXITED') return [];
        return [{ ...x, savedToHistory: false, savedAt: undefined }];
      })
    );
    void deleteEventRadarLedger(id, remoteApiBaseUrl).catch(() => {});
  };

  const handleLoadLiveBseEvents = async (silent = false): Promise<FutureRadarItem[] | null> => {
    setIsLoadingBseEvents(true);
    if (!silent) setSyncStatusMessage(null);
    try {
      const liveItems = await fetchLiveBseUpcomingCorpActions(remoteApiBaseUrl);
      if (liveItems.length === 0) {
        if (!silent) {
          setSyncStatusMessage(
            'All-India 4,500+ NSE/BSE feed me abhi koi naya upcoming Buyback / Split / Bonus announcement nahi mila.'
          );
        }
        return null;
      }
      let addedCount = 0;
      const mergedResult = mergeLiveBseItems(radarItemsRef.current, liveItems);
      addedCount = mergedResult.addedCount;
      setRadarItems(mergedResult.merged);
      if (!silent) {
        setSyncStatusMessage(
          addedCount > 0
            ? `All-India 4,500+ NSE & BSE scan complete: ${addedCount} naye corporate action${addedCount === 1 ? '' : 's'} add ho gaye (total ${liveItems.length} live events).`
            : `All-India 4,500+ NSE & BSE scan refreshed: ${liveItems.length} live Buyback/Split/Bonus events updated with real CMP, MCap, Delivery %, 15D Return & ASM.`
        );
      }
      return mergedResult.merged;
    } catch {
      if (!silent) {
        setSyncStatusMessage('Live NSE/BSE feed fetch nahi ho paya — kripya dubara try karein.');
      }
      return null;
    } finally {
      setIsLoadingBseEvents(false);
    }
  };

  const handleRefreshAllRadar = async () => {
    const mergedItems = await handleLoadLiveBseEvents(true);
    const itemsToSync = mergedItems ?? radarItemsRef.current;
    if (itemsToSync.length > 0) {
      await syncLivePricesForItems(itemsToSync, true);
    } else if (!mergedItems) {
      setSyncStatusMessage('Abhi koi naya event nahi mila — please retry in a moment.');
    }
  };

  const handleRunAiAudit = async (
    item: FutureRadarItem,
    filingText?: string
  ): Promise<EventV2DecisionJson | null> => {
    setAiAuditingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const deterministicEval = evaluateRadarItem(item, config, getTodayIso());
      const { decision: result, auditedAt } = await runEventV2AiAuditRequest({
        payload: {
          record: item.record,
          config,
          safety_gate_audit: deterministicEval.v2DecisionJson.safety_gate_audit,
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
            (result.extracted_event_details.buyback_route === 'TENDER_OFFER' ||
              result.extracted_event_details.buyback_route === 'OPEN_MARKET')
          ) {
            nextRec.offerType =
              result.extracted_event_details.buyback_route === 'TENDER_OFFER'
                ? 'TENDER'
                : 'OPEN_MARKET';
            nextRec.sebiRetailQuotaApplicable =
              result.extracted_event_details.buyback_route === 'TENDER_OFFER';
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

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-5 lg:px-8 py-3 sm:py-5 space-y-3">
      {/* Unified App Header & 2-Tab Switcher (Rules moved into clean 'i' button beside title) */}
      <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-3 sm:p-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white font-display">
                Events
              </h1>
              <button
                type="button"
                onClick={() =>
                  setSubView((prev) => (prev === 'rules' ? lastMainSubView : 'rules'))
                }
                aria-label="Event Rules & Tax"
                title="Rules & FY 2026-27 Tax"
                className={`w-6 h-6 rounded-full border flex items-center justify-center transition-colors shrink-0 ${
                  subView === 'rules'
                    ? 'border-blue-700 bg-blue-700 text-white'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] hover:bg-blue-50 dark:hover:bg-blue-950/60 text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400'
                }`}
              >
                <Info className="w-3.5 h-3.5" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
              {subView === 'notice_to_meeting'
                ? 'Notice → Meeting · NSE + BSE Board Meetings (Bonus · Buyback · Split)'
                : subView === 'radar'
                  ? 'Event Radar · Live All-India Corporate Actions & Trade Tracker'
                  : 'Event Rules & FY 2026-27 Tax Formula'}
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Events section"
            className="grid grid-cols-2 sm:inline-flex items-center rounded-lg bg-slate-100 dark:bg-[#0B0F17] p-1 border border-slate-200/80 dark:border-slate-800 w-full sm:w-auto shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'notice_to_meeting'}
              onClick={() => {
                setLastMainSubView('notice_to_meeting');
                setSubView('notice_to_meeting');
              }}
              className={`inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 rounded-md text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation ${
                subView === 'notice_to_meeting'
                  ? 'bg-blue-700 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <CalendarClock className="w-3.5 h-3.5 shrink-0" />
              <span>Notice → Meeting</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={subView === 'radar'}
              onClick={() => {
                setLastMainSubView('radar');
                setSubView('radar');
              }}
              className={`inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 rounded-md text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation ${
                subView === 'radar'
                  ? 'bg-blue-700 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Radar className="w-3.5 h-3.5 shrink-0" />
              <span>Event Radar</span>
            </button>
          </div>
        </div>
      </section>

      {/* SUB-VIEW 1: Notice -> Meeting (Simple Backtest-Verified Swing) */}
      {subView === 'notice_to_meeting' && (
        <NoticeToMeetingTab
          remoteApiBaseUrl={remoteApiBaseUrl}
          onOpenDeepResearch={onOpenDeepResearch}
        />
      )}

      {/* SUB-VIEW 2: Live All-India Event Trade Radar (Matches Long/Swing Desk Layout) */}
      {subView === 'radar' && (
        <FutureTradeRadar
          items={radarItems}
          savedLedgerEntries={savedLedgerEntries}
          config={config}
          lang={lang}
          marketRegime={marketRegime}
          onChangeLang={setLang}
          onUpdateConfig={setConfig}
          onOpenRules={() => {
            setLastMainSubView('radar');
            setSubView('rules');
          }}
          onAddOrUpdateItem={handleAddOrUpdateRadarItem}
          onMarkBought={handleMarkBought}
          onMarkExited={handleMarkExited}
          onSaveToHistory={handleSaveToHistory}
          onDeleteItem={handleDeleteRadarItem}
          onDeleteHistoryEntry={handleDeleteHistoryEntry}
          onSyncLivePrices={() => void handleRefreshAllRadar()}
          onLoadLiveBseEvents={() => void handleLoadLiveBseEvents()}
          onFetchLivePrice={handleFetchLivePriceForItem}
          onRunAiAudit={handleRunAiAudit}
          aiAuditingIds={aiAuditingIds}
          isSyncingPrices={isSyncingPrices}
          isLoadingBseEvents={isLoadingBseEvents}
          syncStatusMessage={syncStatusMessage}
          onInspectAudit={(trade) => setSelectedAuditTrade(trade)}
          onOpenDeepResearch={onOpenDeepResearch}
        />
      )}

      {/* SUB-VIEW 3: V2 All-India Rulebook & FY 2026-27 Tax Formula */}
      {subView === 'rules' && (
        <div className="space-y-2.5">
          <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setSubView(lastMainSubView)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>
                {lastMainSubView === 'notice_to_meeting'
                  ? lang === 'hinglish'
                    ? 'Wapas Notice → Meeting'
                    : 'Back to Notice → Meeting'
                  : lang === 'hinglish'
                    ? 'Wapas Event Radar'
                    : 'Back to Event Radar'}
              </span>
            </button>
            <span className="text-xs font-bold text-slate-900 dark:text-white">
              Rules &amp; FY 2026-27 Tax
            </span>
          </div>
          <StrategyRulebook lang={lang} onChangeLang={setLang} />
        </div>
      )}

      {/* Shared Trade Audit Drawer (7 Universal Filters + Strategy Rules Breakdown) */}
      <TradeAuditDrawer
        trade={selectedAuditTrade}
        onClose={() => setSelectedAuditTrade(null)}
      />
    </div>
  );
};
