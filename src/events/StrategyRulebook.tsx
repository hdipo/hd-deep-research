import React from 'react';
import { BookOpen, ReceiptText, ShieldCheck } from 'lucide-react';
import type { CorporateEventType } from './types';
import type { PlannerLang } from './ScreenerCalculator';

interface StrategyRulebookProps {
  lang: PlannerLang;
  onChangeLang: (lang: PlannerLang) => void;
}

export const StrategyRulebook: React.FC<StrategyRulebookProps> = ({
  lang,
  onChangeLang,
}) => {
  const hi = lang === 'hinglish';

  const universalRules = [
    {
      factor: 'Split & Bonus · Gate 1',
      title: '1. Ratio Filter (>= 5:1)',
      body: hi
        ? 'Stock Split aur Bonus Issue dono me ratio kam se kam 5:1 (jaise 5:1, 10:1) hona zaroori hai. 5:1 se chota ratio reject hoga.'
        : 'Both Stock Split and Bonus Issue MUST have a ratio >= 5:1 (e.g., 5:1, 10:1). Ratios < 5:1 are rejected.',
    },
    {
      factor: 'Price Cap · Gate 2',
      title: '2. Ticket Price Cap',
      body: hi
        ? 'Split & Bonus me announcement/current price <= ₹300 aur Buyback me stock price <= ₹1,500 hona chahiye.'
        : 'Announcement/Current price MUST be <= ₹300 for Split & Bonus, and <= ₹1,500 for Share Buybacks.',
    },
    {
      factor: 'Momentum · Gate 3',
      title: '3. Pre-Rally <= +15% & RSI <= 70',
      body: hi
        ? 'Notice se pehle ke 15 trading din ka gain <= +15% aur RSI(14) <= 70 hona zaroori hai (overheated pre-rally stocks blocked).'
        : 'Last 15 trading days gain prior to notice MUST be <= +15% AND RSI(14) MUST be <= 70 across all 3 events.',
    },
    {
      factor: 'Volume · Gate 4',
      title: '4. Post-Notice Volume Spike',
      body: hi
        ? 'Notice ke Day 1–3 me volume 20-day average se Split/Bonus me >= 1.5x aur Buyback me >= 1.3x spike hona chahiye.'
        : 'Post-notice volume (Day 1–3) MUST spike >= 1.5x vs 20-day avg for Split/Bonus, and >= 1.3x for Buybacks.',
    },
    {
      factor: 'Split & Bonus · Gate 5',
      title: '5. Quality Filter (ROE > 0%)',
      body: hi
        ? 'Stock Split aur Bonus Issue ke liye company ka Return on Equity (ROE) strictly > 0% hona chahiye.'
        : 'For Stock Split and Bonus Issue, Return on Equity (ROE) MUST be > 0% to filter out loss-making traps.',
    },
    {
      factor: 'Buyback · Gates 1 & 2',
      title: '6. Tender Offer & >= 20% Premium',
      body: hi
        ? 'Buyback sirf Tender Offer route hona chahiye (Open Market reject) aur Offer Price CMP se >= 20% upar ho.'
        : 'Buyback MUST be Tender Offer only (all Open Market buybacks rejected) with Offer Premium >= 20% above CMP.',
    },
    {
      factor: 'Timing Guard · F5',
      title: '7. Fresh Entry Guard (>= 2d)',
      body: hi
        ? 'Aaj T-1 Exit Date se kam se kam 2 trading din pehle hona chahiye (T-1 ya uske baad fresh buy strictly blocked).'
        : 'Today must be at least 2 trading days before T-1 Exit Date (fresh buys blocked on/after T-1).',
    },
    {
      factor: 'Exit Discipline',
      title: '8. T-1 Exit & Buyback Dual-Exit',
      body: hi
        ? 'Split/Bonus me strict T-1 Close exit (Ex-Date kabhi hold nahi). Buyback T-1 par: < 18% premium -> BOOK PROFIT AT T-1; >= 18% (<= ₹2L quota) -> HOLD FOR FULL TENDER.'
        : 'Split/Bonus strictly exit at T-1 Close (never hold through Ex-Date). Buyback at T-1: < 18% premium -> BOOK PROFIT AT T-1; >= 18% (<= ₹2L quota) -> HOLD FOR FULL TENDER.',
    },
  ];

  const strategyCards: Array<{
    type: CorporateEventType;
    badge: string;
    title: string;
    subtitle: string;
    entry: string[];
    sizing: string;
    plan: string[];
  }> = [
    {
      type: 'BUYBACK',
      badge: 'STRATEGY 1 · 4-GATE BACKTESTED',
      title: 'Share Buyback — 4-Gate Filter & Dual-Exit Verdict',
      subtitle: hi
        ? 'Tender Offer arbitrage + live T-1 Dual-Exit decision (BOOK PROFIT AT T-1 vs HOLD FOR FULL TENDER BUYBACK)'
        : 'Tender Offer arbitrage with live T-1 Dual-Exit verdict under SEBI <= ₹2 Lakh Small Shareholder Retail Quota',
      entry: hi
        ? [
            '1. Route Filter: Sirf "Tender Offer" route allow hai — sabhi "Open Market" buybacks automatically reject honge.',
            '2. Offer Premium Filter: Announcement par Buyback Offer Price CMP se >= 20% upar hona chahiye (Offer Price missing ho toh VERIFY DATA).',
            '3. Ticket Price Filter: Stock ka current price <= ₹1,500 hona chahiye.',
            '4. Pre-Rally & Volume Filter: Notice se pehle 15-day gain <= +15%, RSI(14) <= 70, aur post-notice volume >= 1.3x of 20-day average.',
          ]
        : [
            '1. Route Filter: MUST be "Tender Offer". Automatically rejects all "Open Market" buybacks.',
            '2. Offer Premium Filter: Buyback Offer Price at announcement MUST be >= 20% above CMP (missing Offer Price triggers VERIFY DATA).',
            '3. Ticket Price Filter: Current stock price MUST be <= ₹1,500.',
            '4. Pre-Rally & Volume Filter: Last 15-day gain prior to notice <= +15%, RSI(14) <= 70, and post-notice volume >= 1.3x of 20-day average.',
          ],
      sizing: hi
        ? 'min(Total Capital, ₹1,85,000, Max Invest Per Trade). Offer Price par total value ₹2,00,000 se upar jaye toh auto-trim.'
        : 'min(Total Capital, ₹1,85,000, Max Invest Per Trade). Auto-trims quantity so value at Offer Price stays safely under ₹2,00,000 SEBI retail cap.',
      plan: hi
        ? [
            'Entry Window: T+1 Day, 9:45 AM – 10:15 AM IST, CMP > Intraday VWAP (ideal +1.5%, max +3%).',
            'Mode 1 ("BOOK PROFIT AT T-1"): Agar stock rally kare aur T-1 par remaining Buyback Premium 18% se NICHE aa jaye, toh T-1 par 100% open market me profit book karke exit karein.',
            'Mode 2 ("HOLD FOR FULL TENDER BUYBACK"): Agar T-1 par remaining Buyback Premium >= 18% bana rahe (SEBI <= ₹2 Lakh Small Shareholder Retail Quota ke andar), toh Record Date tak hold karke shares tender karein.',
            'Hard Stop Loss: -7% (Pre-Record Date).',
          ]
        : [
            'Entry Window: T+1 Day, 9:45 AM – 10:15 AM IST, CMP > Intraday VWAP (ideal up to +1.5%, max +3%).',
            'Mode 1 ("BOOK PROFIT AT T-1"): If stock rallies and remaining Buyback Premium at T-1 drops BELOW 18%, exit 100% in open market 1 trading day before Record/Ex-Date (T-1).',
            'Mode 2 ("HOLD FOR FULL TENDER BUYBACK"): If remaining Buyback Premium at T-1 is >= 18% (under SEBI <= ₹2 Lakh Small Shareholder Retail Quota), hold through Record Date to tender shares.',
            'Hard Stop Loss: -7% (Pre-Record Date).',
          ],
    },
    {
      type: 'SPLIT',
      badge: 'STRATEGY 2 · 5-GATE BACKTESTED',
      title: 'Stock Split — 5-Gate Pre-Split Momentum Swing',
      subtitle: hi
        ? 'High-ratio (>= 5:1) affordable stocks (<= ₹300) me pre-split swing — strict T-1 Close exit'
        : 'High-ratio (>= 5:1) pre-split momentum swing under <= ₹300 with strict T-1 Close exit',
      entry: hi
        ? [
            '1. Ratio Filter: Split ratio >= 5:1 hona chahiye (e.g., 5:1, 10:1). 5:1 se kam ratio reject hoga.',
            '2. Ticket Price Filter: Announcement / Current stock price <= ₹300 hona chahiye.',
            '3. Pre-Rally Exhaustion Filter: Notice se pehle 15 trading din ka gain <= +15% AND RSI(14) <= 70.',
            '4. Volume Confirmation Filter: Notice ke Day 1–3 me volume 20-day average se >= 1.5x spike hona chahiye.',
            '5. Quality Filter: Return on Equity (ROE) > 0% hona chahiye.',
          ]
        : [
            '1. Ratio Filter: Split ratio MUST be >= 5:1 (e.g., 5:1, 10:1). Reject < 5:1.',
            '2. Ticket Price Filter: Announcement/Current stock price MUST be <= ₹300.',
            '3. Pre-Rally Exhaustion Filter: Last 15 trading days gain prior to notice MUST be <= +15%, AND RSI(14) MUST be <= 70.',
            '4. Volume Confirmation Filter: Post-notice trading volume MUST spike >= 1.5x vs 20-day average (within Day 1–3).',
            '5. Quality Filter: Return on Equity (ROE) MUST be > 0%.',
          ],
      sizing: hi
        ? 'min(25% Capital, Max Invest Per Trade). Bearish Regime (Nifty 50 ya Smallcap 250 < 50-EMA) me size 50% cut.'
        : 'min(25% of Total Capital, Max Invest Per Trade). Cut by 50% if Nifty 50 OR Nifty Smallcap 250 trades below 50-EMA.',
      plan: hi
        ? [
            'Entry Window: Day-1 (T+1), 9:45 AM – 10:15 AM IST, ONLY IF CMP > Intraday VWAP & > First 15-Min High.',
            'Target & Trail: +12% par 50% book karein; bache 50% ko 10-EMA / Prev Day Low (Entry Cost floor) par T-1 tak trail karein.',
            'Strict Exit Rule: Ex-Date se 1 trading din PEHLE (T-1 Close / 3:15 PM IST) compulsory exit — Ex-Date par kabhi hold na karein.',
            'Hard Stop Loss: -5.0%.',
          ]
        : [
            'Entry Window: Day-1 (T+1), 9:45 AM – 10:15 AM IST, ONLY IF CMP > Intraday VWAP and > First 15-Min High.',
            'Target & Trail: Book 50% at +12%; trail remaining 50% via 10-EMA / Prev Day Low (floor at Entry Cost) until T-1.',
            'Strict Exit Rule: Compulsory exit 1 trading day BEFORE Ex-Date (T-1 Close / 3:15 PM IST). Never hold through Ex-Date.',
            'Hard Stop Loss: -5.0%.',
          ],
    },
    {
      type: 'BONUS',
      badge: 'STRATEGY 3 · 5-GATE BACKTESTED',
      title: 'Bonus Issue — 5-Gate Pre-Bonus Momentum Swing',
      subtitle: hi
        ? 'High-ratio (>= 5:1) affordable stocks (<= ₹300) me pre-bonus swing — strict T-1 Close exit'
        : 'High-ratio (>= 5:1) pre-bonus momentum swing under <= ₹300 with strict T-1 Close exit',
      entry: hi
        ? [
            '1. Ratio Filter: Bonus ratio >= 5:1 hona chahiye (e.g., 5:1, 10:1). 5:1 se kam ratio reject hoga.',
            '2. Ticket Price Filter: Announcement / Current stock price <= ₹300 hona chahiye.',
            '3. Pre-Rally Exhaustion Filter: Notice se pehle 15 trading din ka gain <= +15% AND RSI(14) <= 70.',
            '4. Volume Confirmation Filter: Notice ke Day 1–3 me volume 20-day average se >= 1.5x spike hona chahiye.',
            '5. Quality Filter: Return on Equity (ROE) > 0% hona chahiye.',
          ]
        : [
            '1. Ratio Filter: Bonus ratio MUST be >= 5:1 (e.g., 5:1, 10:1). Reject < 5:1.',
            '2. Ticket Price Filter: Announcement/Current stock price MUST be <= ₹300.',
            '3. Pre-Rally Exhaustion Filter: Last 15 trading days gain prior to notice MUST be <= +15%, AND RSI(14) MUST be <= 70.',
            '4. Volume Confirmation Filter: Post-notice trading volume MUST spike >= 1.5x vs 20-day average (within Day 1–3).',
            '5. Quality Filter: Return on Equity (ROE) MUST be > 0%.',
          ],
      sizing: hi
        ? 'min(25% Capital, Max Invest Per Trade). Bearish Regime (Nifty 50 ya Smallcap 250 < 50-EMA) me size 50% cut.'
        : 'min(25% of Total Capital, Max Invest Per Trade). Cut by 50% in Bearish Regime (Nifty 50 or Smallcap 250 < 50-EMA).',
      plan: hi
        ? [
            'Entry Window: T+1 / Breakout, 9:45 AM – 10:15 AM IST, ONLY IF CMP > Intraday VWAP.',
            'Target: +14% Full Exit.',
            'Strict Exit Rule: Ex-Date se 1 trading din PEHLE (T-1 Close / 3:15 PM IST) compulsory exit — Ex-Date par kabhi hold na karein.',
            'Hard Stop Loss: -6.0%.',
          ]
        : [
            'Entry Window: T+1 / Breakout, 9:45 AM – 10:15 AM IST, ONLY IF CMP > Intraday VWAP.',
            'Target: +14% Full Exit.',
            'Strict Exit Rule: Compulsory exit 1 trading day BEFORE Ex-Date (T-1 Close / 3:15 PM IST). Never hold through Ex-Date.',
            'Hard Stop Loss: -6.0%.',
          ],
    },
  ];

  return (
    <div className="space-y-4">
      {/* Header & Language Switch */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <BookOpen className="w-5 h-5 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-display font-bold text-slate-900 dark:text-white">
              Short-Term Corporate Events Rulebook (5-Gate Split/Bonus · 4-Gate Buyback)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {hi
                ? 'Active Backtested Rules: Stock Split & Bonus ke liye 5-Gate Filter + strict T-1 Close exit, aur Share Buyback ke liye 4-Gate Tender Filter + live T-1 Dual-Exit Verdict.'
                : 'Active Backtested Rules: 5-Gate filter with strict T-1 Close exit for Stock Split & Bonus Issue, and 4-Gate Tender filter with live T-1 Dual-Exit verdict for Share Buybacks.'}
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-[#0B0F17] self-start sm:self-auto shrink-0">
          <button
            type="button"
            onClick={() => onChangeLang('hinglish')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
              hi
                ? 'bg-blue-700 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Hinglish
          </button>
          <button
            type="button"
            onClick={() => onChangeLang('english')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
              !hi
                ? 'bg-blue-700 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            English
          </button>
        </div>
      </div>

      {/* Active Backtested Gates Overview */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            {hi
              ? 'Active Backtested Event Gates & Exit Discipline (1 Bhi Fail = HARD SKIP)'
              : 'Active Backtested Event Gates & Exit Discipline (Even 1 Fail = HARD SKIP)'}
          </h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {universalRules.map((rule) => (
            <div
              key={rule.title}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5"
            >
              <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                {rule.factor}
              </div>
              <div className="text-xs font-semibold text-slate-900 dark:text-white mt-1">
                {rule.title}
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
                {rule.body}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* 3 Strategy Playbook Cards */}
      <div className="space-y-3.5">
        {strategyCards.map((card) => (
          <div
            key={card.type}
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 space-y-3"
          >
            <div>
              <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                {card.badge}
              </div>
              <h3 className="text-base font-display font-bold text-slate-900 dark:text-white mt-0.5">
                {card.title}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {card.subtitle}
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/35 p-3.5 space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300">
                  Entry Filters (PASS / SKIP Gate)
                </div>
                <ul className="space-y-1.5 text-slate-600 dark:text-slate-300 leading-relaxed list-disc pl-4">
                  {card.entry.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    Position Sizing:{' '}
                  </span>
                  {card.sizing}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/35 p-3.5 space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300">
                  Execution Plan (Dates, SL &amp; Exit)
                </div>
                <ul className="space-y-1.5 text-slate-600 dark:text-slate-300 leading-relaxed list-disc pl-4">
                  {card.plan.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* FY 2026-27 Realistic Cost & STCG Tax Engine Reference */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 space-y-3">
        <div className="flex items-center gap-2">
          <ReceiptText className="w-4 h-4 text-blue-700 dark:text-blue-400" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            FY 2026-27 Realistic Cost, Slippage &amp; STCG Tax Formula
          </h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5 space-y-1">
            <div className="text-[10px] font-mono font-bold uppercase text-blue-700 dark:text-blue-400">
              1 · Statutory Cost &amp; Slippage
            </div>
            <div className="text-sm font-mono font-bold text-slate-900 dark:text-white">
              0.35% of Invested Capital
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              {hi
                ? '0.20% delivery STT, stamp duty, exchange txn charges, DP charges aur entry/exit market slippage cover karta hai.'
                : 'Covers 0.20% delivery STT, stamp duty, exchange fees, DP charge, and market slippage.'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5 space-y-1">
            <div className="text-[10px] font-mono font-bold uppercase text-blue-700 dark:text-blue-400">
              2 · STCG Tax (FY 2026-27)
            </div>
            <div className="text-sm font-mono font-bold text-slate-900 dark:text-white">
              20% Flat on Net Positive Gain
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              {hi
                ? 'Open-Market Swing aur Non-Promoter Buyback Capital Gains dono par 0.35% cost katne ke baad positive profit par 20% STCG. Loss hone par Tax = ₹0.'
                : 'Applies to both Open-Market Swing exits and Non-Promoter Buyback Capital Gains after 0.35% cost. Zero tax if gain <= 0.'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5 space-y-1 font-mono">
            <div className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400">
              3 · Exact Net P&amp;L Formula
            </div>
            <div className="text-[11px] text-slate-700 dark:text-slate-300 space-y-0.5 pt-0.5">
              <div>Cost = Invested × 0.0035</div>
              <div>Taxable = Gross_PnL − Cost</div>
              <div>STCG = max(0, Taxable × 0.20)</div>
              <div className="font-bold text-slate-900 dark:text-white">
                Net_PnL = Taxable − STCG
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
