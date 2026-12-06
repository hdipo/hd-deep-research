import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Info,
  ListChecks,
  X,
  XCircle,
} from 'lucide-react';
import { ParameterCheck, ParameterStatus } from '../types';
import { downloadSectionRulesPdf } from '../utils/pdfExport';

export interface BlueprintRule {
  category: string;
  name: string;
  target: string;
}

export type ChecklistSection = 'swing' | 'long_term' | 'deep_research' | 'news_desk';

export const SECTION_DAILY_PARAMETERS: Record<ChecklistSection, BlueprintRule[]> = {
  swing: [
    { category: 'Technical', name: '20, 50 & 200 EMA Alignment', target: 'Price rising 20, 50 & 200 EMA ke upar clean uptrend me' },
    { category: 'Technical', name: 'RSI (14) Sweet Spot', target: '45 se 65 zone & 20 EMA ke 3% ke andar CMP entry; >68 par sirf EMA20 pullback wait' },
    { category: 'Technical', name: 'MACD & Relative Strength', target: 'Positive MACD histogram + Benchmark se outperformance' },
    { category: 'Technical', name: 'Volume & Institutional Surge', target: 'Healthy volume confirmation — dry volume rallies reject' },
    { category: 'Price Action', name: 'Multi-Angle Dynamic Expiry', target: 'ATR speed, 5D velocity, Volume aur EMA alignment se exact 10–48d expiry (flat 2 month nahi)' },
    { category: 'Price Action', name: 'ATR Volatility Discipline', target: 'Controlled 1.3%–4.2% daily ATR — wild whipsaw avoid' },
    { category: 'Fundamental', name: 'Earnings & ROE Quality Filter', target: 'Profitable company, healthy ROE & growth — trap reject' },
    { category: 'Safety', name: 'Liquidity & Multi-Year Safety', target: 'High daily turnover + no multi-year weak trend + R:R >= 1:2' },
  ],
  long_term: [
    { category: 'Fundamental', name: 'Sales & Profit Compounding', target: 'Consistent YoY revenue aur net profit compounding' },
    { category: 'Fundamental', name: 'ROE Capital Efficiency (>= 16%)', target: 'High sustainable ROE/ROCE capital efficiency' },
    { category: 'Fundamental', name: 'Debt-to-Equity & Margin Health', target: 'Low debt balance sheet + strong net profit margins' },
    { category: 'Fundamental', name: 'Fair Value & Valuation Comfort', target: 'Reasonable P/E / P/B vs Fair Value — bubble valuation avoid' },
    { category: 'Price Action', name: '50 & 200 DMA Accumulation', target: 'Rising 200 DMA ke upar disciplined structural accumulation' },
    { category: 'Technical', name: 'Multi-Year Compounding (1Y & 3Y)', target: 'Proven 1Y & 3Y wealth creation trend' },
    { category: 'Safety', name: 'Peak Drawdown & Trap Shield', target: 'Chronic laggard / deep drawdown value-trap strictly blocked' },
    { category: 'Safety', name: 'Institutional Liquidity & Exit', target: 'High daily institutional turnover + clear 200 DMA thesis SL' },
  ],
  deep_research: [
    { category: 'Technical', name: 'Prev Close vs 20 / 50 / 200 EMA', target: 'Trend alignment & 200 EMA slope check' },
    { category: 'Technical', name: 'Multi-Year Trend (3Y & Peak)', target: '3-year compounding vs chronic laggard filter' },
    { category: 'Technical', name: 'RSI (14), MACD & Volume', target: 'Buying conviction vs overbought trap check' },
    { category: 'Price Action', name: 'Support & Resistance Structure', target: 'Exact breakout / pullback & ATR stop zones' },
    { category: 'Fundamental', name: 'Quarterly Revenue & Profit', target: 'Latest YoY / QoQ earnings growth' },
    { category: 'Fundamental', name: 'ROE Efficiency & Margins', target: 'Capital return & margin quality' },
    { category: 'Fundamental', name: 'Debt-to-Equity & Fair Value', target: 'Balance sheet & conservative P/E / P/B valuation' },
    { category: 'Safety', name: 'Liquidity & Slippage Safety', target: 'Daily turnover aur clean entry/exit safety' },
  ],
  news_desk: [
    { category: 'News', name: 'After-Close Batch & 09:00 AM Freeze', target: '03:30 PM close se subah 09:00 AM tak verified corporate news Intraday calls lock hote hain (Entry 09:15 AM → Exit 03:30 PM); live market (09:00–03:30) me naye call band' },
    { category: 'News', name: 'Accuracy Ranking & 90-Day Record', target: 'Highest accuracy call #1 Top Pick sabse upar · 03:30 PM Close, T2 ya SL par auto CLOSED record' },
    { category: 'Technical', name: '20 & 50 EMA Uptrend Structure', target: 'Price 20 & 50 EMA ke upar strong uptrend me hona chahiye' },
    { category: 'Safety', name: 'Multi-Year Trend Guard (3Y)', target: '3-year weak laggards par 1-day news bounce reject' },
    { category: 'Technical', name: 'RSI (14) & Volume Surge', target: 'Healthy 45–65 RSI (>68 par pullback wait) + strong buying volume confirmation' },
    { category: 'Technical', name: 'MACD & Relative Strength', target: 'Bullish MACD impulse & market outperformance' },
    { category: 'Fundamental', name: 'Fundamental Quality (ROE · PAT)', target: 'Healthy ROE/PAT growth & low debt — Banking me PAT/ROE/P/B priority' },
    { category: 'Safety', name: 'Liquidity & Strict Risk:Reward', target: 'Strong daily turnover + ATR/Swing support SL + 30% T1 profit & 50% SL trail' },
  ],
};

function renderStatus(status: ParameterStatus) {
  if (status === 'pass') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>Pass</span>
      </span>
    );
  }
  if (status === 'fail') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-400 whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5 shrink-0" />
        <span>Fail</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400 whitespace-nowrap">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
      <span>Caution</span>
    </span>
  );
}

interface ParameterAuditListProps {
  parameters: ParameterCheck[];
  title?: string;
  defaultOpen?: boolean;
}

export const ParameterAuditList: React.FC<ParameterAuditListProps> = ({
  parameters,
  title = 'Parameters Checked',
  defaultOpen = false,
}) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  if (!parameters || parameters.length === 0) return null;

  const passCount = parameters.filter((p) => p.status === 'pass').length;
  const cautionCount = parameters.filter((p) => p.status === 'caution').length;
  const failCount = parameters.filter((p) => p.status === 'fail').length;

  return (
    <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800/80 space-y-3">
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        className="w-full flex flex-wrap items-center justify-between gap-2 text-left min-h-[36px]"
      >
        <div className="flex items-center gap-2">
          <ListChecks className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
          <span className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
            {title} ({parameters.length})
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
          <span className="text-emerald-700 dark:text-emerald-400">{passCount} Pass</span>
          <span aria-hidden="true" className="text-slate-400">·</span>
          <span className="text-amber-700 dark:text-amber-400">{cautionCount} Caution</span>
          <span aria-hidden="true" className="text-slate-400">·</span>
          <span className="text-red-600 dark:text-red-400">{failCount} Fail</span>
          {isOpen ? (
            <ChevronUp className="w-4 h-4 text-slate-400 ml-1" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400 ml-1" />
          )}
        </div>
      </button>

      {isOpen && (
        <div className="divide-y divide-slate-100 dark:divide-slate-800/80 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3.5">
          {parameters.map((param, idx) => (
            <div
              key={`${param.name}-${idx}`}
              className="py-3 grid grid-cols-1 sm:grid-cols-12 gap-1.5 sm:gap-3 items-start"
            >
              <div className="sm:col-span-4 min-w-0">
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {param.name}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {param.category}
                </div>
              </div>

              <div className="sm:col-span-3 text-xs font-mono font-medium text-slate-800 dark:text-slate-200 tabular-nums">
                {param.value}
              </div>

              <div className="sm:col-span-2 flex sm:justify-start">
                {renderStatus(param.status)}
              </div>

              <div className="sm:col-span-3 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                {param.note}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

interface SectionParameterBlueprintProps {
  section: ChecklistSection;
  heading?: string;
}

export const SectionParameterBlueprint: React.FC<SectionParameterBlueprintProps> = ({
  section,
  heading,
}) => {
  const [expanded, setExpanded] = useState(false);
  const rules = SECTION_DAILY_PARAMETERS[section];

  return (
    <div className="pt-3.5 border-t border-slate-200 dark:border-slate-800">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between gap-3 text-left min-h-[40px]"
      >
        <div className="flex items-center gap-2 min-w-0">
          <ListChecks className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
            {heading || `High-Accuracy Rules (${rules.length} Strict Checks)`}
          </span>
        </div>
        <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-blue-400 shrink-0 whitespace-nowrap">
          <span>{expanded ? 'Hide List' : 'View Rules'}</span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </span>
      </button>

      {expanded && (
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5 pt-3 border-t border-slate-100 dark:border-slate-800/80">
          {rules.map((r, i) => (
            <div key={r.name} className="text-xs leading-relaxed">
              <div className="flex items-baseline gap-1.5">
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {String(i + 1).padStart(2, '0')}.
                </span>
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {r.name}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  · {r.category}
                </span>
              </div>
              <div className="pl-5 text-slate-600 dark:text-slate-400">
                {r.target}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

function getRuleCategoryStyle(category: string): {
  card: string;
  badge: string;
  num: string;
} {
  switch (category) {
    case 'Technical':
      return {
        card: 'border-l-blue-600 bg-blue-50/40 dark:bg-blue-950/20 border-slate-200/80 dark:border-slate-800',
        badge: 'bg-blue-100 dark:bg-blue-950/80 text-blue-800 dark:text-blue-300',
        num: 'bg-blue-600 text-white',
      };
    case 'Price Action':
      return {
        card: 'border-l-indigo-600 bg-indigo-50/40 dark:bg-indigo-950/20 border-slate-200/80 dark:border-slate-800',
        badge: 'bg-indigo-100 dark:bg-indigo-950/80 text-indigo-800 dark:text-indigo-300',
        num: 'bg-indigo-600 text-white',
      };
    case 'Fundamental':
      return {
        card: 'border-l-emerald-600 bg-emerald-50/40 dark:bg-emerald-950/20 border-slate-200/80 dark:border-slate-800',
        badge: 'bg-emerald-100 dark:bg-emerald-950/80 text-emerald-800 dark:text-emerald-300',
        num: 'bg-emerald-600 text-white',
      };
    case 'News':
      return {
        card: 'border-l-rose-600 bg-rose-50/40 dark:bg-rose-950/20 border-slate-200/80 dark:border-slate-800',
        badge: 'bg-rose-100 dark:bg-rose-950/80 text-rose-800 dark:text-rose-300',
        num: 'bg-rose-600 text-white',
      };
    default:
      return {
        card: 'border-l-amber-500 bg-amber-50/45 dark:bg-amber-950/20 border-slate-200/80 dark:border-slate-800',
        badge: 'bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300',
        num: 'bg-amber-600 text-white',
      };
  }
}

export interface RulesHighlight {
  label: string;
  value: string;
  tone: 'blue' | 'emerald' | 'amber';
}

interface SectionRulesModalProps {
  open: boolean;
  onClose: () => void;
  section: ChecklistSection;
  title: string;
  subtitle: string;
  highlights: RulesHighlight[];
  footerNote?: string;
}

export const SectionRulesModal: React.FC<SectionRulesModalProps> = ({
  open,
  onClose,
  section,
  title,
  subtitle,
  highlights,
  footerNote = 'Sirf high-conviction A+ checks pass hone par hi strong rating milti hai.',
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const rules = SECTION_DAILY_PARAMETERS[section];
  const categories = Array.from(new Set(rules.map((r) => r.category)));

  const toneBox = (tone: RulesHighlight['tone']) => {
    if (tone === 'emerald') {
      return {
        box: 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200/70 dark:border-emerald-900/50',
        label: 'text-emerald-700 dark:text-emerald-400',
      };
    }
    if (tone === 'amber') {
      return {
        box: 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200/70 dark:border-amber-900/50',
        label: 'text-amber-700 dark:text-amber-400',
      };
    }
    return {
      box: 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-200/70 dark:border-blue-900/50',
      label: 'text-blue-700 dark:text-blue-400',
    };
  };

  const dotColor = (cat: string) => {
    if (cat === 'Technical') return 'bg-blue-600';
    if (cat === 'Price Action') return 'bg-indigo-600';
    if (cat === 'Fundamental') return 'bg-emerald-600';
    if (cat === 'News') return 'bg-rose-600';
    return 'bg-amber-500';
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <button
        type="button"
        aria-label="Close rules"
        onClick={onClose}
        className="fixed inset-0 bg-slate-900/50 dark:bg-black/70 backdrop-blur-[2px]"
      />

      <div className="relative z-10 w-full sm:max-w-2xl max-h-[88vh] bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 shrink-0">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="w-7 h-7 rounded-lg bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-400 flex items-center justify-center shrink-0">
                <Info className="w-4 h-4" />
              </span>
              <h2 className="text-lg font-extrabold tracking-tight text-slate-900 dark:text-white font-display">
                {title}
              </h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close rules"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          {highlights.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {highlights.map((h) => {
                const t = toneBox(h.tone);
                return (
                  <div key={h.label} className={`rounded-xl border p-2.5 ${t.box}`}>
                    <div className={`text-[10.5px] font-semibold uppercase tracking-wide ${t.label}`}>
                      {h.label}
                    </div>
                    <div className="mt-0.5 text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white">
                      {h.value}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Category Color Legend */}
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
            {categories.map((cat) => {
              const s = getRuleCategoryStyle(cat);
              return (
                <span
                  key={cat}
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md ${s.badge}`}
                >
                  <span className={`w-2 h-2 rounded-full ${dotColor(cat)}`} />
                  {cat}
                </span>
              );
            })}
          </div>

          {/* 8 Color-Coded Easy-to-Read Rule Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {rules.map((rule, idx) => {
              const style = getRuleCategoryStyle(rule.category);
              return (
                <div
                  key={rule.name}
                  className={`rounded-xl border border-l-4 p-3 space-y-1.5 ${style.card}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-5 h-5 rounded-md text-[11px] font-bold flex items-center justify-center shrink-0 tabular-nums ${style.num}`}
                      >
                        {idx + 1}
                      </span>
                      <h3 className="text-[13px] font-bold text-slate-900 dark:text-white leading-snug">
                        {rule.name}
                      </h3>
                    </div>
                    <span
                      className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md whitespace-nowrap shrink-0 ${style.badge}`}
                    >
                      {rule.category}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed pl-7">
                    {rule.target}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] flex flex-wrap items-center justify-between gap-2.5 pb-safe shrink-0">
          <span className="text-[11px] text-slate-500 dark:text-slate-400 flex-1 min-w-[160px]">
            {footerNote}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() =>
                downloadSectionRulesPdf({
                  sectionKey: section,
                  title,
                  subtitle,
                  highlights: highlights.map((h) => ({ label: h.label, value: h.value })),
                  rules,
                  footerNote,
                })
              }
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Full Rules PDF</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[36px] px-4 rounded-xl bg-slate-900 dark:bg-blue-700 text-white text-xs font-semibold hover:opacity-90 transition-opacity shrink-0"
            >
              Got it
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
