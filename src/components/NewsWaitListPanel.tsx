import React from 'react';
import { Clock, ExternalLink, Info, LineChart, Search } from 'lucide-react';
import type { NewsWaitItem } from '../types';

export const WAIT_LIST_UI_CONTRACT = {
  tabLabel: 'WAIT list (research ke liye, aaj call nahi)',
  badgeLabel: 'WAIT · Aaj entry nahi',
  allowedActions: ['FULL_HD_CHECK', 'CHART'] as const,
  allowsBuyOrPortfolio: false,
} as const;

interface NewsWaitListPanelProps {
  items: NewsWaitItem[];
  onOpenDeepResearch: (symbol: string) => void;
}

function formatIstShort(iso?: string | null): string {
  if (!iso) return 'DATA NOT AVAILABLE';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'DATA NOT AVAILABLE';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return iso;
  }
}

function buildTradingViewChartUrl(symbol: string): string {
  const clean = encodeURIComponent(
    String(symbol || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9&-]/g, '')
  );
  return `https://www.tradingview.com/chart/?symbol=NSE%3A${clean}`;
}

/**
 * PART 2f — WAIT list panel (strictly behind VITE_WAIT_LIST_1DAY_ENABLED, default OFF).
 * - Never displays "Reject" wording.
 * - Badge is strictly "WAIT · Aaj entry nahi".
 * - Strictly NO Buy / Add Portfolio / Track buttons — ONLY [Full HD Check] and [Chart].
 */
export const NewsWaitListPanel: React.FC<NewsWaitListPanelProps> = ({
  items,
  onOpenDeepResearch,
}) => {
  if (items.length === 0) {
    return (
      <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-1.5">
        <div className="text-base font-semibold text-slate-900 dark:text-white">
          Abhi WAIT list me koi stock nahi hai
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
          Filter ya pre-open shart poori na hone par stocks sirf research ke liye yahan dikhte hain aur agle trading din 09:15 IST par apne aap hat jate hain.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
        <Info className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <span>
          Ye stocks sirf research ke liye hain — aaj inme entry call nahi hai. Server IST samay ke hisaab se 09:15 par apne aap clear ho jate hain.
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {items.map((item) => (
          <article
            key={item.id}
            className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between gap-3 shadow-2xs"
          >
            <div className="space-y-2.5">
              {/* Row 1: Symbol + Side + WAIT Badge */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h2 className="text-[18px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display leading-tight">
                      {item.symbol}
                    </h2>
                    {item.side !== 'NEUTRAL' && (
                      <span
                        className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10.5px] font-extrabold ${
                          item.side === 'BUY'
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900'
                            : 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900'
                        }`}
                      >
                        {item.side}
                      </span>
                    )}
                    <span className="inline-flex items-center rounded-md px-2 py-0.5 text-[10.5px] font-bold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-200 border border-amber-300/80 dark:border-amber-800">
                      {WAIT_LIST_UI_CONTRACT.badgeLabel}
                    </span>
                  </div>
                  {item.companyName && (
                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                      {item.companyName} · {item.tradeDate}
                    </div>
                  )}
                </div>

                {typeof item.score === 'number' && (
                  <div className="text-right shrink-0 text-[11px] font-bold text-slate-600 dark:text-slate-300 tabular-nums">
                    Score {item.score.toFixed(1)}/10
                  </div>
                )}
              </div>

              {/* Row 2: 1-line News + Source */}
              <div className="space-y-1">
                <p className="text-xs sm:text-[13px] font-medium text-slate-800 dark:text-slate-200 line-clamp-2 leading-snug">
                  {item.news}
                </p>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                  {item.newsSource && <span>Source: {item.newsSource}</span>}
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3 text-slate-400" />
                    News: {formatIstShort(item.newsTime)}
                  </span>
                  <span>Filter: {formatIstShort(item.filterTime)}</span>
                </div>
              </div>

              {/* Row 3: Easy Hinglish Reason + Optional Cancel Order Notice */}
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3 py-2 space-y-1 text-xs text-slate-700 dark:text-slate-200">
                <p className="leading-snug">{item.reasonText}</p>
                {item.removalNotice && (
                  <p className="text-[11.5px] font-semibold text-amber-800 dark:text-amber-300">
                    {item.removalNotice}
                  </p>
                )}
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                  Hata: {formatIstShort(item.removedAt)} · Auto-clear: {formatIstShort(item.expiresAt)} IST
                </div>
              </div>
            </div>

            {/* Footer: STRICTLY ONLY [Full HD Check] and [Chart] — NO Buy / Add Portfolio */}
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onOpenDeepResearch(item.symbol)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold transition-colors"
              >
                <Search className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Full HD Check</span>
              </button>

              <a
                href={buildTradingViewChartUrl(item.symbol)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors"
              >
                <LineChart className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Chart</span>
                <ExternalLink className="w-3 h-3 opacity-70" />
              </a>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
};
