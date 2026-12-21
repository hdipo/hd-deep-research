import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  FileSpreadsheet,
  HelpCircle,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type {
  BuybackOfferType,
  CorporateEventRecord,
  CorporateEventStage,
  CorporateEventType,
  EventV2DecisionJson,
  StrategyConfig,
} from './types';
import {
  evaluateCorporateEvent,
  eventTypeLabel,
  formatInr,
  formatPct,
  formatPrice,
  parseBonusRatioValue,
  parseSplitRatioFactor,
} from './engine';
import {
  computeRealizedExitOutcome,
  deriveFutureEventDates,
  getTodayIso,
  parseNseBseCorporateActionsText,
  SAMPLE_NSE_BSE_CSV,
} from './radarEngine';
import type { EvaluatedRadarItem, FutureRadarItem } from './radarTypes';
import type { PlannerLang } from './ScreenerCalculator';

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/* ============================================================================
 * 1. Quick Smart Form Modal: Add Upcoming Event OR Edit Dates / V2 Setup
 * ============================================================================ */
interface AddEditUpcomingEventModalProps {
  open: boolean;
  editingItem?: FutureRadarItem | null;
  config: StrategyConfig;
  lang: PlannerLang;
  onClose: () => void;
  onSave: (item: FutureRadarItem) => void;
}

export const AddEditUpcomingEventModal: React.FC<AddEditUpcomingEventModalProps> = ({
  open,
  editingItem,
  config,
  lang,
  onClose,
  onSave,
}) => {
  const hi = lang === 'hinglish';
  const todayIso = getTodayIso();

  const [stockName, setStockName] = useState(editingItem?.record.stockName ?? '');
  const [symbol, setSymbol] = useState(editingItem?.record.symbol ?? '');
  const [exchange, setExchange] = useState<'NSE' | 'BSE'>(editingItem?.record.exchange ?? 'NSE');
  const [eventType, setEventType] = useState<CorporateEventType>(
    editingItem?.record.eventType ?? 'SPLIT'
  );
  const [eventStage, setEventStage] = useState<CorporateEventStage>(
    editingItem?.record.eventStage ?? 'BOARD_APPROVED'
  );
  const [announceDate, setAnnounceDate] = useState(
    editingItem ? (editingItem.record.announceDate ?? '') : todayIso
  );
  const [boardMeetingDate, setBoardMeetingDate] = useState(
    editingItem?.record.boardMeetingDate ?? ''
  );
  const [finalApprovalDate, setFinalApprovalDate] = useState(
    editingItem?.record.finalApprovalDate ?? ''
  );
  const [declaredExDate, setDeclaredExDate] = useState(
    editingItem
      ? editingItem.recordDateConfirmed
        ? editingItem.record.recordOrExDate
        : ''
      : ''
  );
  const [entryPrice, setEntryPrice] = useState(
    editingItem ? String(editingItem.record.entryPrice) : '1850'
  );

  // Strategy specific
  const [offerType, setOfferType] = useState<BuybackOfferType>(
    editingItem?.record.offerType ?? 'UNKNOWN'
  );
  const [buybackPrice, setBuybackPrice] = useState(
    editingItem?.record.buybackPrice ? String(editingItem.record.buybackPrice) : '2350'
  );
  const [promoterParticipating, setPromoterParticipating] = useState(
    editingItem?.record.promoterParticipating ?? false
  );
  const [acceptanceRatioPct, setAcceptanceRatioPct] = useState(
    editingItem?.record.estAcceptanceRatio != null
      ? String(editingItem.record.estAcceptanceRatio)
      : editingItem?.record.acceptanceRatioPct != null
        ? String(editingItem.record.acceptanceRatioPct)
        : '30'
  );

  const [splitRatioLabel, setSplitRatioLabel] = useState(
    editingItem?.record.splitRatioLabel ?? '1:5'
  );
  const [volMult, setVolMult] = useState(
    editingItem?.record.announcementVolumeMultiple
      ? String(editingItem.record.announcementVolumeMultiple)
      : '2.2'
  );
  const [closeTop30, setCloseTop30] = useState(
    editingItem?.record.closeInTop30PctRange ?? true
  );
  const [yoyPositive, setYoyPositive] = useState(
    editingItem?.record.yoyGrowthPositive ?? true
  );

  const [bonusRatioLabel, setBonusRatioLabel] = useState(
    editingItem?.record.bonusRatioLabel ?? '1:1'
  );
  const [roePct, setRoePct] = useState(
    editingItem?.record.roePct != null ? String(editingItem.record.roePct) : '24'
  );
  const [near52WHigh, setNear52WHigh] = useState(
    editingItem ? (editingItem.record.distanceFrom52WHighPct ?? 4) <= 10 : true
  );

  // Universal Safety Gate & V2 Filters (FY 2026-27)
  const [aboveEma50And200, setAboveEma50And200] = useState(
    editingItem ? editingItem.record.aboveEma50 && editingItem.record.aboveEma200 : true
  );
  const [rsi14, setRsi14] = useState(
    editingItem ? String(editingItem.record.rsi14) : '65'
  );
  const [avgDailyValueCr, setAvgDailyValueCr] = useState(
    editingItem ? String(editingItem.record.avgDailyValueCr) : '85'
  );
  const [entryGapPct, setEntryGapPct] = useState(
    editingItem ? String(editingItem.record.entryDayGapUpPct) : '2.0'
  );
  const [priceBandPct, setPriceBandPct] = useState(
    editingItem?.record.priceBandPct != null ? String(editingItem.record.priceBandPct) : '20'
  );
  const [promoterPledgePct, setPromoterPledgePct] = useState(
    editingItem
      ? editingItem.record.promoterPledgePct != null
        ? String(editingItem.record.promoterPledgePct)
        : ''
      : '0'
  );
  const [netProfitPositive, setNetProfitPositive] = useState(
    editingItem?.record.netProfitPositive ?? true
  );
  const [operatingCashflowPositive, setOperatingCashflowPositive] = useState(
    editingItem?.record.operatingCashflowPositive ?? true
  );
  const [upperCircuitLocked, setUpperCircuitLocked] = useState(
    editingItem?.record.upperCircuitLocked ?? false
  );
  // All-Market Fields
  const [marketCapCr, setMarketCapCr] = useState(
    editingItem
      ? editingItem.record.marketCapCr != null
        ? String(editingItem.record.marketCapCr)
        : ''
      : '2500'
  );
  const [avgDelivery5dPct, setAvgDelivery5dPct] = useState(
    editingItem
      ? editingItem.record.avgDelivery5dPct != null
        ? String(editingItem.record.avgDelivery5dPct)
        : ''
      : '52'
  );
  const [preAnnounce15dReturnPct, setPreAnnounce15dReturnPct] = useState(
    editingItem
      ? editingItem.record.preAnnounce15dReturnPct != null
        ? String(editingItem.record.preAnnounce15dReturnPct)
        : ''
      : '8.5'
  );
  const [asmGsmFlag, setAsmGsmFlag] = useState(
    editingItem?.record.asmGsmFlag ?? false
  );
  const [combinedDilutionRedFlag, setCombinedDilutionRedFlag] = useState(
    editingItem?.record.combinedDilutionRedFlag ?? false
  );
  const [notes, setNotes] = useState(editingItem?.record.notes ?? '');

  const derivedDates = useMemo(
    () =>
      deriveFutureEventDates({
        announceDate: announceDate.trim() || null,
        declaredRecordOrExDate: declaredExDate,
      }),
    [announceDate, declaredExDate]
  );

  const previewRecord: CorporateEventRecord = useMemo(() => {
    const cmp = Math.max(0.05, Number(entryPrice) || 0);
    const bbPrice = Math.max(0, Number(buybackPrice) || 0);
    const dist52W = near52WHigh ? 4.2 : 16.5;
    const high52W = Math.round((cmp / (1 - dist52W / 100)) * 100) / 100;
    const parsedPledge = parseOptionalNumber(promoterPledgePct);
    const parsedMcap = parseOptionalNumber(marketCapCr);
    const parsedDelivery = parseOptionalNumber(avgDelivery5dPct);
    const parsedPre15d = parseOptionalNumber(preAnnounce15dReturnPct);
    const parsedRoe = parseOptionalNumber(roePct);
    const parsedBand = parseOptionalNumber(priceBandPct);
    const parsedEstAcc = parseOptionalNumber(acceptanceRatioPct);

    const effectiveStage: CorporateEventStage =
      eventStage === 'BOARD_APPROVED' && derivedDates.recordDateConfirmed
        ? 'RECORD_DATE_DECLARED'
        : eventStage;

    return {
      id: editingItem?.id ?? `radar_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      stockName: stockName.trim() || symbol.trim().toUpperCase() || 'Upcoming Stock',
      symbol: (symbol.trim() || stockName.trim().slice(0, 8) || 'NEW').toUpperCase().replace(/\s+/g, ''),
      exchange,
      bseScripCode: editingItem?.record.bseScripCode,
      isin: editingItem?.record.isin,
      eventType,
      eventStage: effectiveStage,
      combinedDilutionRedFlag,
      strictAllIndiaV2: true,
      sourceFilingUrl: editingItem?.record.sourceFilingUrl,
      announceDate: announceDate.trim() || null,
      boardMeetingDate: boardMeetingDate.trim() || undefined,
      finalApprovalDate: finalApprovalDate.trim() || undefined,
      boardMeetingPrice:
        boardMeetingDate.trim() === (editingItem?.record.boardMeetingDate ?? '')
          ? (editingItem?.record.boardMeetingPrice ?? null)
          : null,
      finalApprovalPrice:
        finalApprovalDate.trim() === (editingItem?.record.finalApprovalDate ?? '')
          ? (editingItem?.record.finalApprovalPrice ?? null)
          : null,
      announceToFinalPct:
        boardMeetingDate.trim() === (editingItem?.record.boardMeetingDate ?? '') &&
        finalApprovalDate.trim() === (editingItem?.record.finalApprovalDate ?? '')
          ? (editingItem?.record.announceToFinalPct ?? null)
          : null,
      finalToTodayPct:
        finalApprovalDate.trim() === (editingItem?.record.finalApprovalDate ?? '')
          ? (editingItem?.record.finalToTodayPct ?? null)
          : null,
      announceToTodayPct:
        boardMeetingDate.trim() === (editingItem?.record.boardMeetingDate ?? '')
          ? (editingItem?.record.announceToTodayPct ?? null)
          : null,
      buyDate: derivedDates.buyDate,
      recordOrExDate: derivedDates.recordOrExDate,
      tMinus1ExitDate: derivedDates.tMinus1ExitDate,
      entryPrice: cmp,
      isCustom: true,
      notes: notes.trim() || undefined,

      upperCircuitLocked,
      priceBandPct: parsedBand,
      tradingSeries: editingItem?.record.tradingSeries ?? null,
      bseGroup: editingItem?.record.bseGroup ?? null,
      isTradeToTrade: editingItem?.record.isTradeToTrade ?? null,
      entryDayGapUpPct: Number(entryGapPct) || 0,
      avgDailyValueCr: Number(avgDailyValueCr) || 0,
      aboveEma50: aboveEma50And200,
      aboveEma200: aboveEma50And200,
      rsi14: Number(rsi14) || 64,
      promoterPledgePct: parsedPledge,
      netProfitPositive,
      operatingCashflowPositive,
      operatingCashflowCr: editingItem?.record.operatingCashflowCr ?? null,
      asmGsmFlag,
      asmGsmDetail: editingItem?.record.asmGsmDetail ?? null,
      asmStageLabel: editingItem?.record.asmStageLabel ?? null,
      gsmStageLabel: editingItem?.record.gsmStageLabel ?? null,
      irpFlag: editingItem?.record.irpFlag ?? null,
      marketCapCr: parsedMcap,
      avgDelivery5dPct: parsedDelivery,
      preAnnounce15dReturnPct: parsedPre15d,

      offerType,
      buybackPrice: bbPrice,
      promoterParticipating,
      sebiRetailQuotaApplicable: offerType === 'TENDER',
      acceptanceRatioPct: parsedEstAcc ?? 30,
      estAcceptanceRatio: parsedEstAcc ?? 30,
      preRecordPeakPrice: Math.round(bbPrice * 0.95 * 100) / 100,
      lowestPreRecordPrice: Math.round(cmp * 0.97 * 100) / 100,
      postRecordExitPrice: Math.round(cmp * 1.03 * 100) / 100,

      splitRatioLabel,
      splitFactor: parseSplitRatioFactor(splitRatioLabel),
      announcementVolumeMultiple: Number(volMult) || 0,
      closeInTop30PctRange: closeTop30,
      yoyGrowthPositive: yoyPositive,

      bonusRatioLabel,
      bonusRatioValue: parseBonusRatioValue(bonusRatioLabel),
      roePct: parsedRoe,
      healthyFreeReserves: parsedRoe !== null ? parsedRoe >= 12 : null,
      high52W,
      distanceFrom52WHighPct: dist52W,
      aboveEma20: aboveEma50And200,

      peakPriceBeforeExit: Math.round(cmp * (eventType === 'BONUS' ? 1.14 : 1.12) * 100) / 100,
      lowestPriceBeforeExit: Math.round(cmp * 0.97 * 100) / 100,
      tMinus1ExitPrice: Math.round(cmp * 1.1 * 100) / 100,
    };
  }, [
    editingItem?.id,
    editingItem?.record.bseScripCode,
    editingItem?.record.isin,
    editingItem?.record.sourceFilingUrl,
    editingItem?.record.boardMeetingDate,
    editingItem?.record.finalApprovalDate,
    editingItem?.record.boardMeetingPrice,
    editingItem?.record.finalApprovalPrice,
    editingItem?.record.announceToFinalPct,
    editingItem?.record.finalToTodayPct,
    editingItem?.record.announceToTodayPct,
    editingItem?.record.tradingSeries,
    editingItem?.record.bseGroup,
    editingItem?.record.isTradeToTrade,
    editingItem?.record.operatingCashflowCr,
    editingItem?.record.asmGsmDetail,
    editingItem?.record.asmStageLabel,
    editingItem?.record.gsmStageLabel,
    editingItem?.record.irpFlag,
    stockName,
    symbol,
    exchange,
    eventType,
    eventStage,
    combinedDilutionRedFlag,
    announceDate,
    boardMeetingDate,
    finalApprovalDate,
    derivedDates,
    entryPrice,
    notes,
    upperCircuitLocked,
    priceBandPct,
    entryGapPct,
    avgDailyValueCr,
    aboveEma50And200,
    rsi14,
    promoterPledgePct,
    netProfitPositive,
    operatingCashflowPositive,
    asmGsmFlag,
    marketCapCr,
    avgDelivery5dPct,
    preAnnounce15dReturnPct,
    offerType,
    buybackPrice,
    promoterParticipating,
    acceptanceRatioPct,
    splitRatioLabel,
    volMult,
    closeTop30,
    yoyPositive,
    bonusRatioLabel,
    roePct,
    near52WHigh,
  ]);

  const previewEval = useMemo(
    () => evaluateCorporateEvent(previewRecord, config),
    [previewRecord, config]
  );

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const item: FutureRadarItem = {
      id: previewRecord.id,
      record: previewRecord,
      lifecycle: editingItem?.lifecycle ?? 'WATCHLIST',
      recordDateConfirmed: derivedDates.recordDateConfirmed,
      actualBuyPrice: editingItem?.actualBuyPrice,
      actualBuyDate: editingItem?.actualBuyDate,
      actualQuantity: editingItem?.actualQuantity,
      actualExitPrice: editingItem?.actualExitPrice,
      actualExitDate: editingItem?.actualExitDate,
      realizedNetPnl: editingItem?.realizedNetPnl,
      realizedNetRoiPct: editingItem?.realizedNetRoiPct,
      realizedCost: editingItem?.realizedCost,
      realizedStcgTax: editingItem?.realizedStcgTax,
      liveCmp: editingItem?.liveCmp,
      liveCmpUpdatedAt: editingItem?.liveCmpUpdatedAt,
      targetHitAt: editingItem?.targetHitAt,
      slHitAt: editingItem?.slHitAt,
      aiAuditResult: editingItem?.aiAuditResult,
      aiAuditedAt: editingItem?.aiAuditedAt,
      isSample: false,
      createdAt: editingItem?.createdAt ?? todayIso,
    };
    onSave(item);
    onClose();
  };

  const inputCls =
    'w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-xs text-slate-900 dark:text-slate-100 font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600';
  const labelCls = 'block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1';

  const previewTone =
    previewEval.status === 'PASS'
      ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/25'
      : previewEval.status === 'PRE_WATCHLIST' || previewEval.status === 'PENDING_VERIFICATION'
        ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/25'
        : 'border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/25';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] shadow-2xl"
      >
        {/* Header */}
        <div className="sticky top-0 z-10 bg-white dark:bg-[#131A26] px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-display font-bold text-slate-900 dark:text-white">
              {editingItem
                ? `Edit V2 Setup & Verify Data — ${editingItem.record.symbol}`
                : hi
                  ? '+ Add Upcoming Corporate Action (All-India V2 Smart Form)'
                  : '+ Add Upcoming Corporate Action (All-India V2 Smart Form)'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {hi
                ? 'Blank metric chhodne par V2 engine PENDING_VERIFICATION mark karke buy block karega.'
                : 'Leaving any required V2 metric blank marks status as PENDING_VERIFICATION and blocks fresh buy.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Live Instant V2 Verdict Preview Strip */}
          <div className={`rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${previewTone}`}>
            <div className="flex items-center gap-2">
              {previewEval.status === 'PASS' ? (
                <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
              ) : previewEval.status === 'PRE_WATCHLIST' ||
                previewEval.status === 'PENDING_VERIFICATION' ? (
                <HelpCircle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" />
              )}
              <div className="text-xs">
                <span
                  className={`font-bold ${
                    previewEval.status === 'PASS'
                      ? 'text-emerald-800 dark:text-emerald-300'
                      : previewEval.status === 'PRE_WATCHLIST' ||
                          previewEval.status === 'PENDING_VERIFICATION'
                        ? 'text-amber-800 dark:text-amber-300'
                        : 'text-red-800 dark:text-red-300'
                  }`}
                >
                  {previewEval.status === 'PASS'
                    ? `READY TO BUY (Score ${previewEval.aiConvictionScore}/100)`
                    : previewEval.status === 'PRE_WATCHLIST'
                      ? 'PRE-WATCHLIST (Board Intimation Only — Wait Approval)'
                      : previewEval.status === 'PENDING_VERIFICATION'
                        ? `VERIFY DATA (${previewEval.missingUnverifiedFields.slice(0, 2).join(', ')})`
                        : `AVOID / TRAP (SKIP: ${previewEval.rejectionTags.slice(0, 2).join(', ')})`}
                </span>
                <div className="text-[11px] text-slate-600 dark:text-slate-300 font-mono tabular-nums mt-0.5">
                  Buy: {derivedDates.buyDate} · T-1 Exit: {derivedDates.tMinus1ExitDate} (3:15 PM) ·{' '}
                  {derivedDates.recordDateConfirmed ? 'Ex-Date Confirmed' : 'Est. +25d'}
                </div>
              </div>
            </div>
            <div className="text-right text-xs font-mono tabular-nums shrink-0">
              <div className="font-bold text-slate-900 dark:text-white">
                {previewEval.quantity} Qty · {formatInr(previewEval.investedAmount)}
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                SL {formatPrice(previewEval.stopLossPrice)} · Tgt {formatPrice(previewEval.targetPrice)}
              </div>
            </div>
          </div>

          {/* Core Identification & Dates */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="col-span-2">
              <label className={labelCls}>Stock Name *</label>
              <input
                type="text"
                required
                value={stockName}
                onChange={(e) => setStockName(e.target.value)}
                className={`${inputCls} font-sans`}
                placeholder="e.g., Bajaj Auto Ltd"
              />
            </div>
            <div>
              <label className={labelCls}>Symbol *</label>
              <input
                type="text"
                required
                value={symbol}
                onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                className={inputCls}
                placeholder="BAJAJ-AUTO"
              />
            </div>
            <div>
              <label className={labelCls}>Event Type</label>
              <select
                value={eventType}
                onChange={(e) => setEventType(e.target.value as CorporateEventType)}
                className={`${inputCls} font-sans`}
              >
                <option value="BUYBACK">Buyback</option>
                <option value="SPLIT">Stock Split</option>
                <option value="BONUS">Bonus Issue</option>
              </select>
            </div>

            <div>
              <label className={labelCls}>Event Stage (V2)</label>
              <select
                value={eventStage}
                onChange={(e) => setEventStage(e.target.value as CorporateEventStage)}
                className={`${inputCls} font-sans`}
              >
                <option value="BOARD_APPROVED">Board Approved</option>
                <option value="RECORD_DATE_DECLARED">Record Date Declared</option>
                <option value="INTIMATION_ONLY">Intimation Only (Pre-Watchlist)</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Current CMP (₹) *</label>
              <input
                type="number"
                step="0.05"
                required
                value={entryPrice}
                onChange={(e) => setEntryPrice(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Announce Date (Notice)</label>
              <input
                type="date"
                value={announceDate}
                onChange={(e) => setAnnounceDate(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Declared Ex / Rec Date</label>
              <input
                type="date"
                value={declaredExDate}
                onChange={(e) => setDeclaredExDate(e.target.value)}
                className={inputCls}
              />
            </div>
            <div className="col-span-2">
              <label className={labelCls}>Board Meeting / Announcement Date (Optional)</label>
              <input
                type="date"
                value={boardMeetingDate}
                onChange={(e) => setBoardMeetingDate(e.target.value)}
                className={inputCls}
              />
            </div>
            <div className="col-span-2">
              <label className={labelCls}>Final Approval Date (Board Outcome — Optional)</label>
              <input
                type="date"
                value={finalApprovalDate}
                onChange={(e) => setFinalApprovalDate(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>

          {/* Strategy-Specific Parameters */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5 space-y-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400">
              {eventTypeLabel(eventType)} Specific Details
            </div>

            {eventType === 'BUYBACK' && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>Buyback Route</label>
                  <select
                    value={offerType}
                    onChange={(e) => setOfferType(e.target.value as BuybackOfferType)}
                    className={`${inputCls} font-sans`}
                  >
                    <option value="TENDER">Confirmed Tender Offer</option>
                    <option value="UNKNOWN">Unconfirmed / Unknown (VERIFY)</option>
                    <option value="OPEN_MARKET">Open Market (SKIP)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Buyback Offer Price (₹)</label>
                  <input
                    type="number"
                    value={buybackPrice}
                    onChange={(e) => setBuybackPrice(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Est. Acceptance % (≥40% Tender)</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={acceptanceRatioPct}
                    onChange={(e) => setAcceptanceRatioPct(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <label className="col-span-2 sm:col-span-3 flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={promoterParticipating}
                    onChange={(e) => setPromoterParticipating(e.target.checked)}
                    className="rounded border-slate-300 text-red-600 focus:ring-red-600"
                  />
                  <span>Promoters Participating in Buyback (If checked = SKIP)</span>
                </label>
              </div>
            )}

            {eventType === 'SPLIT' && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>Split Ratio</label>
                  <select
                    value={splitRatioLabel}
                    onChange={(e) => setSplitRatioLabel(e.target.value)}
                    className={inputCls}
                  >
                    <option value="1:2">1:2 (Allowed)</option>
                    <option value="2:5">2:5 (Allowed)</option>
                    <option value="1:5">1:5 (Allowed)</option>
                    <option value="1:10">1:10 (Allowed)</option>
                    <option value="2:3">2:3 (SKIP)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Announce Vol vs 20D (x)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={volMult}
                    onChange={(e) => setVolMult(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div className="col-span-2 sm:col-span-1 flex flex-col justify-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={closeTop30}
                      onChange={(e) => setCloseTop30(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>Top 30% Bullish Close</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={yoyPositive}
                      onChange={(e) => setYoyPositive(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>Positive YoY Rev &amp; PAT</span>
                  </label>
                </div>
              </div>
            )}

            {eventType === 'BONUS' && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>Bonus Ratio</label>
                  <select
                    value={bonusRatioLabel}
                    onChange={(e) => setBonusRatioLabel(e.target.value)}
                    className={inputCls}
                  >
                    <option value="1:1">1:1 (Allowed)</option>
                    <option value="2:1">2:1 (Allowed)</option>
                    <option value="3:1">3:1 (Allowed)</option>
                    <option value="4:1">4:1 (Allowed)</option>
                    <option value="2:5">2:5 (SKIP)</option>
                    <option value="1:2">1:2 (SKIP)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Company ROE % (≥ 12% Bonus)</label>
                  <input
                    type="number"
                    step="0.5"
                    value={roePct}
                    onChange={(e) => setRoePct(e.target.value)}
                    placeholder="Blank = Verify"
                    className={inputCls}
                  />
                </div>
                <div className="flex items-end pb-1.5">
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={near52WHigh}
                      onChange={(e) => setNear52WHigh(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>Within 10% of 52W High</span>
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Universal Safety Gate & FY 2026-27 Filters */}
          <div className="space-y-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              FY 2026-27 Universal Safety Gate &amp; Filters (Blank = Pending Verification)
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <label className={labelCls}>20D Med. Turnover (₹ Cr)</label>
                <input
                  type="number"
                  step="0.5"
                  value={avgDailyValueCr}
                  onChange={(e) => setAvgDailyValueCr(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>RSI (14) [≤ 70]</label>
                <input
                  type="number"
                  step="0.5"
                  value={rsi14}
                  onChange={(e) => setRsi14(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Entry Gap % (≤ 5%)</label>
                <input
                  type="number"
                  step="0.5"
                  value={entryGapPct}
                  onChange={(e) => setEntryGapPct(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Price Band % (≥ 10%)</label>
                <input
                  type="number"
                  step="1"
                  value={priceBandPct}
                  onChange={(e) => setPriceBandPct(e.target.value)}
                  placeholder="20 / 10"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Market Cap (₹ Cr ≥ 1000)</label>
                <input
                  type="number"
                  step="50"
                  value={marketCapCr}
                  onChange={(e) => setMarketCapCr(e.target.value)}
                  placeholder="Blank = Verify"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Pre-15D Return % (≤ 15%)</label>
                <input
                  type="number"
                  step="0.5"
                  value={preAnnounce15dReturnPct}
                  onChange={(e) => setPreAnnounce15dReturnPct(e.target.value)}
                  placeholder="Blank = Verify"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Pledge % (&lt; 10%)</label>
                <input
                  type="number"
                  step="0.5"
                  value={promoterPledgePct}
                  onChange={(e) => setPromoterPledgePct(e.target.value)}
                  placeholder="Optional"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Exchange</label>
                <select
                  value={exchange}
                  onChange={(e) => setExchange(e.target.value as 'NSE' | 'BSE')}
                  className={inputCls}
                >
                  <option value="NSE">NSE</option>
                  <option value="BSE">BSE</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-700 dark:text-slate-300">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={aboveEma50And200}
                  onChange={(e) => setAboveEma50And200(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Above 50 &amp; 200 EMA</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={netProfitPositive}
                  onChange={(e) => setNetProfitPositive(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Net Profit +ve</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={operatingCashflowPositive}
                  onChange={(e) => setOperatingCashflowPositive(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Operating Cash Flow +ve</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={upperCircuitLocked}
                  onChange={(e) => setUpperCircuitLocked(e.target.checked)}
                  className="rounded border-slate-300 text-red-600"
                />
                <span className={upperCircuitLocked ? 'text-red-700 dark:text-red-400 font-semibold' : ''}>
                  Upper Circuit (SKIP)
                </span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={asmGsmFlag}
                  onChange={(e) => setAsmGsmFlag(e.target.checked)}
                  className="rounded border-slate-300 text-red-600"
                />
                <span className={asmGsmFlag ? 'text-red-700 dark:text-red-400 font-semibold' : ''}>
                  ASM / GSM / IRP / T2T (SKIP)
                </span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={combinedDilutionRedFlag}
                  onChange={(e) => setCombinedDilutionRedFlag(e.target.checked)}
                  className="rounded border-slate-300 text-red-600"
                />
                <span className={combinedDilutionRedFlag ? 'text-red-700 dark:text-red-400 font-semibold' : ''}>
                  QIP / Rights / Warrant Dilution ±60d (SKIP)
                </span>
              </label>
            </div>

            <div>
              <label className={labelCls}>Optional Note</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className={`${inputCls} font-sans`}
                placeholder="e.g., Board outcome verified; watching 9:45 AM VWAP breakout"
              />
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
          >
            {editingItem ? 'Save V2 Data & Recalculate' : 'Add to Event Radar'}
          </button>
        </div>
      </form>
    </div>
  );
};

/* ============================================================================
 * 2. Free NSE / BSE CSV & Text Bulk Import Modal
 * ============================================================================ */
interface BulkCsvImportModalProps {
  open: boolean;
  onClose: () => void;
  onImport: (items: FutureRadarItem[]) => void;
}

export const BulkCsvImportModal: React.FC<BulkCsvImportModalProps> = ({
  open,
  onClose,
  onImport,
}) => {
  const [rawText, setRawText] = useState('');

  const parsed = useMemo(() => parseNseBseCorporateActionsText(rawText), [rawText]);

  if (!open) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setRawText(String(reader.result || ''));
    };
    reader.readAsText(file);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] shadow-2xl"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="w-5 h-5 text-blue-700 dark:text-blue-400 shrink-0" />
            <div>
              <h3 className="text-base font-display font-bold text-slate-900 dark:text-white">
                Paste NSE / BSE Corporate Action CSV or Text
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Dividends, Rights, Mergers &amp; AGMs automatic ignore honge — sirf Buyback, Stock Split &amp; Bonus Radar me load honge.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>Upload CSV / TXT File</span>
              <input
                type="file"
                accept=".csv,.txt,.tsv"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>

            <button
              type="button"
              onClick={() => setRawText(SAMPLE_NSE_BSE_CSV)}
              className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline"
            >
              Load Sample NSE CSV (5 Rows)
            </button>
          </div>

          <textarea
            rows={6}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={`SYMBOL,COMPANY NAME,PURPOSE,EX-DATE,CMP\nBAJAJ-AUTO,Bajaj Auto Ltd,Buyback Tender @ 10200,28-Dec-2026,8150\nHAL,Hindustan Aeronautics,Split 1:5,30-Dec-2026,4420`}
            className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
          />

          {/* Live Parsed Preview */}
          {rawText.trim().length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 dark:text-white">
                  Detected {parsed.items.length} Corporate Action{parsed.items.length === 1 ? '' : 's'}
                </span>
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                  {parsed.skippedLines} non-target rows ignored (Dividends/Rights/AGM)
                </span>
              </div>

              {parsed.items.length > 0 && (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] overflow-hidden text-xs">
                  {parsed.items.map((it) => (
                    <div
                      key={it.id}
                      className="px-3 py-2 flex items-center justify-between gap-2 tabular-nums"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-bold text-slate-900 dark:text-white">
                          {it.record.symbol}
                        </span>
                        <span className="text-slate-400 mx-1.5">·</span>
                        <span className="text-slate-700 dark:text-slate-300">
                          {eventTypeLabel(it.record.eventType)}
                        </span>
                        <span className="text-slate-400 mx-1.5">·</span>
                        <span className="font-mono text-slate-500 dark:text-slate-400">
                          CMP {formatPrice(it.record.entryPrice)}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-blue-700 dark:text-blue-400 shrink-0">
                        T-1: {it.record.tMinus1ExitDate}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={parsed.items.length === 0}
            onClick={() => {
              onImport(parsed.items);
              onClose();
            }}
            className="px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-40 text-white text-xs font-semibold transition-colors"
          >
            Import {parsed.items.length} Event{parsed.items.length === 1 ? '' : 's'} into Radar
          </button>
        </div>
      </div>
    </div>
  );
};

/* ============================================================================
 * 3. Mark as Bought Modal (Watchlist -> ACTIVE HOLDING)
 * ============================================================================ */
interface MarkBoughtModalProps {
  target: EvaluatedRadarItem | null;
  onClose: () => void;
  onConfirm: (id: string, buyPrice: number, buyDate: string, quantity: number) => void;
}

export const MarkBoughtModal: React.FC<MarkBoughtModalProps> = ({
  target,
  onClose,
  onConfirm,
}) => {
  const [buyPrice, setBuyPrice] = useState(
    target ? String(target.effectiveEntryPrice) : ''
  );
  const [buyDate, setBuyDate] = useState(getTodayIso());
  const [quantity, setQuantity] = useState(
    target ? String(Math.max(1, target.effectiveQuantity)) : '1'
  );

  if (!target) return null;

  const numPrice = Math.max(0.05, Number(buyPrice) || 0);
  const numQty = Math.max(1, Math.floor(Number(quantity) || 0));
  const deployed = numPrice * numQty;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(target.item.id, numPrice, buyDate || getTodayIso(), numQty);
          onClose();
        }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-display font-bold text-slate-900 dark:text-white">
              Mark as Bought — {target.item.record.symbol}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Moves trade to ACTIVE HOLDING with live T-1 ({target.effectiveSellDate}) countdown.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                Actual Buy Price (₹)
              </label>
              <input
                type="number"
                step="0.05"
                required
                value={buyPrice}
                onChange={(e) => setBuyPrice(e.target.value)}
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] font-mono tabular-nums text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                Actual Quantity (Shares)
              </label>
              <input
                type="number"
                min="1"
                required
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] font-mono tabular-nums text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Actual Buy Date
            </label>
            <input
              type="date"
              required
              value={buyDate}
              onChange={(e) => setBuyDate(e.target.value)}
              className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] font-mono tabular-nums text-slate-900 dark:text-white"
            />
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 p-3 flex items-center justify-between tabular-nums">
            <span className="text-slate-500 dark:text-slate-400">Capital Deployed</span>
            <span className="font-mono font-bold text-slate-900 dark:text-white">
              {formatInr(deployed)}
            </span>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
          >
            Confirm Active Holding
          </button>
        </div>
      </form>
    </div>
  );
};

/* ============================================================================
 * 4. Mark as Exited Modal (ACTIVE HOLDING -> EXITED + Save to Ledger)
 * ============================================================================ */
interface MarkExitedModalProps {
  target: EvaluatedRadarItem | null;
  onClose: () => void;
  onConfirm: (id: string, exitPrice: number, exitDate: string) => void;
  onFetchLivePrice?: (item: FutureRadarItem) => Promise<number | null>;
}

export const MarkExitedModal: React.FC<MarkExitedModalProps> = ({
  target,
  onClose,
  onConfirm,
  onFetchLivePrice,
}) => {
  const initialBestPrice = target
    ? target.item.liveCmp && target.item.liveCmp > 0
      ? Math.round(target.item.liveCmp * 100) / 100
      : target.item.record.entryPrice > 0
        ? Math.round(target.item.record.entryPrice * 100) / 100
        : target.evaluated.targetPrice
    : 0;

  const [exitPrice, setExitPrice] = useState(
    target ? String(initialBestPrice) : ''
  );
  const [exitDate, setExitDate] = useState(getTodayIso());
  const [isFetchingLive, setIsFetchingLive] = useState(false);
  const [liveFetchedPrice, setLiveFetchedPrice] = useState<number | null>(
    target?.item.liveCmp && target.item.liveCmp > 0
      ? Math.round(target.item.liveCmp * 100) / 100
      : null
  );
  const [liveFetchError, setLiveFetchError] = useState(false);
  const userEditedPriceRef = useRef(false);
  const isMountedRef = useRef(true);
  const onFetchLivePriceRef = useRef(onFetchLivePrice);
  onFetchLivePriceRef.current = onFetchLivePrice;
  const targetItemRef = useRef(target?.item ?? null);
  targetItemRef.current = target?.item ?? null;
  const autoFetchedIdRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const triggerLivePriceFetch = useCallback(async (forceApply: boolean) => {
    const item = targetItemRef.current;
    const fetchFn = onFetchLivePriceRef.current;
    if (!item || !fetchFn || inFlightRef.current) return;
    inFlightRef.current = true;
    setIsFetchingLive(true);
    setLiveFetchError(false);
    try {
      const fetched = await fetchFn(item);
      if (!isMountedRef.current) return;
      if (fetched !== null && Number.isFinite(fetched) && fetched > 0) {
        const rounded = Math.round(fetched * 100) / 100;
        setLiveFetchedPrice(rounded);
        if (forceApply || !userEditedPriceRef.current) {
          setExitPrice(String(rounded));
          if (forceApply) {
            userEditedPriceRef.current = false;
          }
        }
      } else {
        setLiveFetchError(true);
      }
    } catch {
      if (isMountedRef.current) {
        setLiveFetchError(true);
      }
    } finally {
      inFlightRef.current = false;
      if (isMountedRef.current) {
        setIsFetchingLive(false);
      }
    }
  }, []);

  const targetId = target?.item.id ?? null;
  useEffect(() => {
    if (!targetId || !onFetchLivePriceRef.current) return;
    if (autoFetchedIdRef.current === targetId) return;
    autoFetchedIdRef.current = targetId;
    void triggerLivePriceFetch(false);
  }, [targetId, triggerLivePriceFetch]);

  const preview = useMemo(() => {
    if (!target) return null;
    return computeRealizedExitOutcome({
      buyPrice: target.effectiveEntryPrice,
      sellPrice: Number(exitPrice) || 0,
      quantity: target.effectiveQuantity,
    });
  }, [target, exitPrice]);

  if (!target || !preview) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(target.item.id, Math.max(0.05, Number(exitPrice) || 0), exitDate || getTodayIso());
          onClose();
        }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-display font-bold text-slate-900 dark:text-white">
              Mark as Exited — {target.item.record.symbol}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Calculates exact FY 2026-27 post-tax Net P&amp;L &amp; saves to Completed Trades + Ledger.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between gap-1 mb-1">
                <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Actual Sell Price (₹)
                </label>
                {onFetchLivePrice && (
                  <button
                    type="button"
                    disabled={isFetchingLive}
                    onClick={() => void triggerLivePriceFetch(true)}
                    className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-blue-700 dark:text-blue-400 hover:underline disabled:opacity-60"
                    title="Fetch latest live NSE/BSE CMP"
                  >
                    {isFetchingLive ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    <span>{isFetchingLive ? 'Fetching...' : 'Live CMP'}</span>
                  </button>
                )}
              </div>
              <input
                type="number"
                step="0.05"
                required
                value={exitPrice}
                onChange={(e) => {
                  userEditedPriceRef.current = true;
                  setExitPrice(e.target.value);
                }}
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] font-mono tabular-nums text-slate-900 dark:text-white"
              />
              <div className="mt-1 min-h-[16px] flex items-center justify-between gap-1.5 text-[10.5px] font-mono tabular-nums">
                {isFetchingLive ? (
                  <span className="text-blue-700 dark:text-blue-400">
                    Live price fetch ho raha hai...
                  </span>
                ) : liveFetchedPrice !== null ? (
                  <>
                    <span className="text-emerald-700 dark:text-emerald-400">
                      Live CMP: {formatPrice(liveFetchedPrice)}
                    </span>
                    {Number(exitPrice) !== liveFetchedPrice && (
                      <button
                        type="button"
                        onClick={() => {
                          userEditedPriceRef.current = false;
                          setExitPrice(String(liveFetchedPrice));
                        }}
                        className="text-blue-700 dark:text-blue-400 font-semibold hover:underline"
                      >
                        Use Live
                      </button>
                    )}
                  </>
                ) : liveFetchError ? (
                  <span className="text-amber-700 dark:text-amber-400">
                    Live CMP unavailable — manual fill karein
                  </span>
                ) : null}
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                Actual Exit Date
              </label>
              <input
                type="date"
                required
                value={exitDate}
                onChange={(e) => setExitDate(e.target.value)}
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] font-mono tabular-nums text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 p-3.5 space-y-1.5 tabular-nums">
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>
                Bought {target.effectiveQuantity} Qty @ {formatPrice(target.effectiveEntryPrice)}
              </span>
              <span className="font-mono">{formatInr(preview.invested)}</span>
            </div>
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>Gross P&amp;L</span>
              <span className="font-mono">{formatInr(preview.grossPnl, true)}</span>
            </div>
            <div className="flex justify-between text-amber-700 dark:text-amber-400">
              <span>Statutory Cost, STT, DP &amp; Slippage (0.45%)</span>
              <span className="font-mono">-{formatInr(preview.cost)}</span>
            </div>
            <div className="flex justify-between text-red-700 dark:text-red-400">
              <span>STCG Tax + 4% Cess (20.8% on Positive Gain)</span>
              <span className="font-mono">-{formatInr(preview.stcgTax)}</span>
            </div>
            <div className="flex justify-between pt-2 border-t border-slate-200 dark:border-slate-700 text-sm font-bold">
              <span className="text-slate-900 dark:text-white">Final Net Pocket Profit</span>
              <span
                className={`font-mono ${
                  preview.netPnl >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {formatInr(preview.netPnl, true)} ({formatPct(preview.netRoiPct, true)})
              </span>
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>Close Trade &amp; Log to Ledger</span>
          </button>
        </div>
      </form>
    </div>
  );
};

/* ============================================================================
 * 5. AI V2 Filing & Board Outcome PDF Auditor Modal
 * ============================================================================ */
interface AiFilingAuditModalProps {
  target: FutureRadarItem | null;
  onClose: () => void;
  onRunAiAudit: (item: FutureRadarItem, filingText?: string) => Promise<EventV2DecisionJson | null>;
}

export const AiFilingAuditModal: React.FC<AiFilingAuditModalProps> = ({
  target,
  onClose,
  onRunAiAudit,
}) => {
  const [filingText, setFilingText] = useState('');
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<EventV2DecisionJson | null>(target?.aiAuditResult ?? null);
  const [copied, setCopied] = useState(false);

  if (!target) return null;

  const handleRun = async () => {
    setRunning(true);
    setErrorMsg(null);
    try {
      const res = await onRunAiAudit(target, filingText.trim() || undefined);
      if (res) {
        setResult(res);
      } else {
        setErrorMsg('AI V2 audit unavailable — check Gemini API configuration and retry.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI V2 audit failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleCopy = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] shadow-2xl"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Sparkles className="w-5 h-5 text-blue-700 dark:text-blue-400 shrink-0" />
            <div>
              <h3 className="text-base font-display font-bold text-slate-900 dark:text-white">
                AI V2 Filing &amp; Dilution Trap Auditor — {target.record.symbol}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Paste BSE/NSE Board Outcome PDF text (optional) to audit Dilution Traps, Promoter Opt-Out &amp; 7 All-India V2 Filters.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Board Outcome / Exchange Filing Text (Optional — leave blank to audit live payload directly)
            </label>
            <textarea
              rows={5}
              value={filingText}
              onChange={(e) => setFilingText(e.target.value)}
              placeholder="Paste BSE/NSE Board Meeting Outcome PDF text here (e.g., Buyback Tender Offer @ ₹1,200, Promoters opted out, Record Date, or check for hidden QIP / Preferential Warrants)..."
              className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
            />
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/25 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-300">
              {errorMsg}
            </div>
          )}

          {result && (
            <div className="space-y-3">
              <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/60 dark:bg-blue-950/20 p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-mono font-bold text-blue-800 dark:text-blue-300">
                    Bucket: {result.final_decision.bucket} · Score {result.final_decision.ai_conviction_score}/100
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-300 dark:border-blue-800 bg-white dark:bg-[#131A26] text-[11px] font-semibold text-blue-700 dark:text-blue-400"
                  >
                    {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copied ? 'Copied JSON' : 'Copy V2 JSON'}</span>
                  </button>
                </div>
                <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                  {result.final_decision.summary_hinglish}
                </p>
                {result.final_decision.skip_or_warning_reasons.length > 0 && (
                  <div className="text-[11px] text-amber-800 dark:text-amber-300 font-mono">
                    Flags: {result.final_decision.skip_or_warning_reasons.join(' · ')}
                  </div>
                )}
              </div>

              <pre className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3 text-[11px] font-mono text-slate-700 dark:text-slate-300 overflow-x-auto max-h-72">
                {JSON.stringify(result, null, 2)}
              </pre>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            Close
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRun()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
          >
            {running ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>{running ? 'Running AI V2 Audit...' : 'Run AI V2 Audit'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
