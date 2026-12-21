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
      factor: 'Universal Safety Gate · ALL Stages',
      title: '1. Surveillance & T2T Block',
      body: hi
        ? 'Kisi bhi stage (Upcoming, Approved, Record Date) par ASM (Stage 1–4), GSM (koi bhi stage), IRP/Insolvency, ya Trade-to-Trade (BE/BZ/Z/T/XT) stock turant HARD AVOID hoga.'
        : 'Runs across ALL stages: hard-rejects ANY ASM stage, ANY GSM stage, IRP/Insolvency, or Trade-to-Trade (BE/BZ/Z/T/XT) stocks.',
    },
    {
      factor: 'Universal Safety Gate · Circuit',
      title: '2. Price Band ≥ 10% & No UC Lock',
      body: hi
        ? '2% aur 5% circuit-band stocks ya Upper Circuit locked stocks automatically HARD AVOID honge. Sirf ≥ 10% daily price band allowed hai.'
        : 'Hard-rejects Upper Circuit locked stocks and daily price bands < 10% (blocks 2% and 5% circuit-band operator traps).',
    },
    {
      factor: 'Hard Blocker · Liquidity & MCap',
      title: '3. MCap ≥ ₹1,000 Cr & Median Turnover',
      body: hi
        ? 'Market Cap >= ₹1,000 Cr aur 20-day median daily turnover Split/Bonus me >= ₹5.0 Cr aur Buyback me >= ₹3.0 Cr mandatory hai.'
        : 'Market Cap MUST be >= ₹1,000 Cr and 20-day median daily turnover >= ₹5.0 Cr (Split/Bonus) or >= ₹3.0 Cr (Buyback).',
    },
    {
      factor: 'Hard Blocker · Dilution & Gap-Up',
      title: '4. No ±60d Dilution & Gap ≤ +5%',
      body: hi
        ? 'Split/Bonus ke ±60 din me QIP, Rights ya Preferential Warrants ho toh HARD AVOID. T+1 gap > +5% ya CMP > +6% above notice close = Gap-Up Exhaustion block.'
        : 'Hard-rejects Split/Bonus paired with QIP, Rights, or Preferential Warrants within ±60 days, and blocks T+1 gap > +5% or CMP > +6% above notice close.',
    },
    {
      factor: 'Momentum · All 3 Events',
      title: '5. Pre-Rally ≤ +15% & RSI ≤ 70',
      body: hi
        ? 'Notice se pehle ke 15 trading din ka gain <= +15% aur RSI(14) <= 70 hona zaroori hai (overheated pre-rally stocks blocked).'
        : 'Last 15 trading days gain prior to notice MUST be <= +15% AND RSI(14) MUST be <= 70 across all 3 events.',
    },
    {
      factor: 'Volume · Post-Notice',
      title: '6. Post-Notice Volume Spike',
      body: hi
        ? 'Notice ke Day 1–3 me volume 20-day average se Split/Bonus me >= 1.5x aur Buyback me >= 1.3x spike hona chahiye (real notice date verified).'
        : 'Post-notice volume (Day 1–3) MUST spike >= 1.5x vs 20-day avg for Split/Bonus, and >= 1.3x for Buybacks (real notice date anchored).',
    },
    {
      factor: 'Timing Guard · F5',
      title: '7. Fresh Entry Guard (≥ 2d)',
      body: hi
        ? 'Aaj T-1 Exit Date se kam se kam 2 trading din pehle hona chahiye (T-1 ya uske baad fresh buy strictly blocked).'
        : 'Today must be at least 2 trading days before T-1 Exit Date (fresh buys blocked on/after T-1).',
    },
    {
      factor: 'Exit Discipline',
      title: '8. T-1 Exit & Buyback Dual-Exit',
      body: hi
        ? 'Split/Bonus me strict T-1 (3:15 PM) exit. Buyback T-1 par: Remaining Premium >= 15% AND Est. Retail Acceptance >= 40% ho toh hi HOLD FOR TENDER, warna BOOK PROFIT AT T-1 (3:15 PM).'
        : 'Split/Bonus strictly exit at T-1 (3:15 PM IST). Buyback at T-1: Hold for Tender ONLY IF Remaining Premium >= 15% AND Est. Retail Acceptance >= 40%; else BOOK PROFIT AT T-1.',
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
      badge: 'STRATEGY 1 · FY 2026-27 PRODUCTION',
      title: 'Share Buyback — Confirmed Tender & Dual-Exit Verdict',
      subtitle: hi
        ? 'Confirmed Tender Offer arbitrage + ₹1.9L SEBI retail quota buffer + live T-1 Dual-Exit verdict'
        : 'Confirmed Tender Offer arbitrage with ₹1.9L SEBI retail quota buffer and live T-1 Dual-Exit verdict',
      entry: hi
        ? [
            '1. Confirmed Route Filter: Sirf confirmed "TENDER" route allow hai (Open Market = HARD AVOID; unconfirmed/missing route = VERIFY, kabhi default Tender nahi).',
            '2. Offer Premium Filter: Announcement par Buyback Offer Price CMP se >= 20% upar hona chahiye (Offer Price missing ho toh VERIFY).',
            '3. Ticket Price & Affordability: CMP <= ₹6,000 aur floor(₹1,90,000 / max(Offer, CMP × 1.05)) >= 5 shares hona chahiye.',
            '4. Safety, Liquidity & Momentum: MCap >= ₹1,000 Cr, 20D median turnover >= ₹3.0 Cr, Price Band >= 10%, No ASM/GSM/T2T, Pre-15D <= +15%, RSI <= 70, Post-notice vol >= 1.3x.',
          ]
        : [
            '1. Confirmed Route Filter: Confirmed "TENDER" only (Open Market = hard reject; ambiguous/missing = PENDING_VERIFICATION — never defaulted to TENDER).',
            '2. Offer Premium Filter: Buyback Offer Price MUST be >= 20% above CMP (missing Offer Price triggers VERIFY).',
            '3. Ticket Price & Affordability: CMP <= ₹6,000 AND floor(₹1,90,000 / max(OfferPrice, CMP × 1.05)) >= 5 shares.',
            '4. Safety, Liquidity & Momentum: MCap >= ₹1,000 Cr, 20D median turnover >= ₹3.0 Cr, Band >= 10%, No ASM/GSM/T2T, Pre-15D <= +15%, RSI <= 70, Vol >= 1.3x.',
          ],
      sizing: hi
        ? 'SEBI ₹2,00,000 Retail Quota Buffer: floor(₹1,90,000 / max(OfferPrice, CMP × 1.05)) par auto-trim taaki Record Date price spike se position ₹2L cross na kare.'
        : 'SEBI ₹2,00,000 Retail Quota Buffer: auto-trims to floor(₹1,90,000 / max(OfferPrice, CMP × 1.05)) to guard against Record-Date close spikes breaching ₹2L.',
      plan: hi
        ? [
            'Entry Window: T+1 Day, 9:45 AM – 10:15 AM IST, CMP > Intraday VWAP (T+1 gap > +5% ya CMP > +6% vs notice close = HARD BLOCK).',
            'Mode 1 ("BOOK PROFIT AT T-1 (3:15 PM IST)"): Agar Remaining Premium < 15% YA Estimated Retail Acceptance Ratio < 40% ho, toh T-1 3:15 PM par open market me 100% exit karein.',
            'Mode 2 ("HOLD FOR FULL TENDER BUYBACK"): Sirf tab jab Remaining Premium >= 15% AND Est. Retail Acceptance >= 40% ho (SEBI ₹2L quota ke andar).',
            'Hard Stop Loss: -7% (Pre-Record Date).',
          ]
        : [
            'Entry Window: T+1 Day, 9:45 AM – 10:15 AM IST, CMP > Intraday VWAP (T+1 gap > +5% or CMP > +6% vs notice close = HARD BLOCK).',
            'Mode 1 ("BOOK PROFIT AT T-1 (3:15 PM IST)"): Triggered if Remaining Premium < 15% OR Estimated Retail Acceptance Ratio < 40% (conservative 30% default unless edited).',
            'Mode 2 ("HOLD FOR FULL TENDER BUYBACK"): ONLY IF Remaining Premium >= 15% AND Estimated Retail Acceptance Ratio >= 40% within SEBI ₹2L quota.',
            'Hard Stop Loss: -7% (Pre-Record Date).',
          ],
    },
    {
      type: 'SPLIT',
      badge: 'STRATEGY 2 · FY 2026-27 PRODUCTION',
      title: 'Stock Split — Pre-Split Momentum Swing (₹250 – ₹5,000)',
      subtitle: hi
        ? 'Practical mid/largecap splits (ratio >= 2:1, price ₹250–₹5,000) + strict Universal Safety Gate & T-1 3:15 PM exit'
        : 'Practical mid/largecap splits (ratio >= 2:1, price ₹250–₹5,000) with Universal Safety Gate and compulsory T-1 3:15 PM exit',
      entry: hi
        ? [
            '1. Ratio Filter: Split ratio >= 2:1 (jaise ₹10 → ₹5, ₹2, ya ₹1). Reverse splits aur < 2:1 reject honge.',
            '2. Price Band Filter: Announcement / Current price ₹250 – ₹5,000 ke beech hona chahiye (₹250 se niche penny operator traps blocked).',
            '3. Safety, Liquidity & Dilution: MCap >= ₹1,000 Cr, 20D median turnover >= ₹5.0 Cr, Band >= 10%, No ASM/GSM/IRP/T2T, No ±60d QIP/Rights/Warrants.',
            '4. Momentum & Volume: Pre-15D gain <= +15%, RSI(14) <= 70, Post-notice volume >= 1.5x, Entry Gap <= +5% (CMP <= +6% vs notice close).',
            '5. Quality Filter: Return on Equity (ROE) > 0%.',
          ]
        : [
            '1. Ratio Filter: Split ratio MUST be >= 2:1 (e.g., ₹10 to ₹5, ₹2, or ₹1; reverse splits rejected).',
            '2. Price Range Filter: Price MUST be ₹250 – ₹5,000 (eliminates sub-₹250 penny operator traps while capturing real mid/largecap splits).',
            '3. Safety, Liquidity & Dilution: MCap >= ₹1,000 Cr, 20D median turnover >= ₹5.0 Cr, Band >= 10%, No ASM/GSM/IRP/T2T, No ±60d QIP/Rights/Warrants.',
            '4. Momentum & Volume: Pre-15D gain <= +15%, RSI(14) <= 70, Post-notice vol >= 1.5x, Entry Gap <= +5% (CMP <= +6% vs notice close).',
            '5. Quality Filter: Return on Equity (ROE) > 0%.',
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
      badge: 'STRATEGY 3 · FY 2026-27 PRODUCTION',
      title: 'Bonus Issue — High-Quality Pre-Bonus Swing (₹300 – ₹6,000)',
      subtitle: hi
        ? 'Quality bonus issues (ratio >= 1:1, price ₹300–₹6,000, ROE >= 12% + positive PAT & OCF) — compulsory T-1 3:15 PM exit'
        : 'High-quality bonus issues (ratio >= 1:1, price ₹300–₹6,000, ROE >= 12% + positive PAT & OCF) with compulsory T-1 3:15 PM exit',
      entry: hi
        ? [
            '1. Ratio Filter: Bonus ratio >= 1:1 (1:1, 2:1, 3:1, etc.). < 1:1 reject hoga.',
            '2. Price Range Filter: Price ₹300 – ₹6,000 ke beech hona chahiye.',
            '3. Quality Filter: ROE >= 12% AND positive Net Profit + positive Operating Cash Flow (OCF) mandatory hai.',
            '4. Safety, Liquidity & Dilution: MCap >= ₹1,000 Cr, 20D median turnover >= ₹5.0 Cr, Band >= 10%, No ASM/GSM/IRP/T2T, No ±60d QIP/Rights/Warrants.',
            '5. Momentum & Volume: Pre-15D gain <= +15%, RSI(14) <= 70, Post-notice vol >= 1.5x, Entry Gap <= +5% (CMP <= +6% vs notice close).',
          ]
        : [
            '1. Ratio Filter: Bonus ratio MUST be >= 1:1 (1:1, 2:1, 3:1, etc.). Reject < 1:1.',
            '2. Price Range Filter: Price MUST be ₹300 – ₹6,000.',
            '3. Quality Filter: ROE >= 12% AND positive Net Profit + positive Operating Cash Flow (OCF).',
            '4. Safety, Liquidity & Dilution: MCap >= ₹1,000 Cr, 20D median turnover >= ₹5.0 Cr, Band >= 10%, No ASM/GSM/IRP/T2T, No ±60d QIP/Rights/Warrants.',
            '5. Momentum & Volume: Pre-15D gain <= +15%, RSI(14) <= 70, Post-notice vol >= 1.5x, Entry Gap <= +5% (CMP <= +6% vs notice close).',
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
              FY 2026-27 Production Corporate Events Rulebook
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {hi
                ? 'Universal Safety Gate (ALL Stages) + Practical Indian Market Thresholds: Confirmed Tender Buyback, Split (≥2:1 · ₹250–₹5k), Bonus (≥1:1 · ₹300–₹6k · ROE ≥12%).'
                : 'Universal Safety Gate across ALL stages + practical FY 2026-27 NSE/BSE thresholds for Confirmed Tender Buybacks, Stock Splits, and Bonus Issues.'}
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

      {/* Notice -> Meeting Rules (Unified under Events i button) */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 space-y-3">
        <div className="flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-blue-700 dark:text-blue-400" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            {hi ? 'Notice → Meeting Swing Rules' : 'Notice → Meeting Swing Rules'}
          </h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
            <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
              1 · Qualifying Events
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
              {hi
                ? 'Sirf NSE/BSE Bonus, Buyback aur Split Board Meeting notices jisme meeting date me ≥ 2 trading din bache hon.'
                : 'Only NSE/BSE Board Meeting intimations for Bonus, Buyback, or Stock Split with ≥ 2 trading days to Meeting Date.'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
            <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
              2 · Universal Safety Block
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
              {hi
                ? 'ASM/GSM surveillance, Trade-to-Trade (BE/BZ/Z/T/XT/MT/ST) aur <10% circuit-band stocks auto-blocked.'
                : 'Auto-excludes ASM/GSM surveillance, Trade-to-Trade (BE/BZ/Z/T/XT/MT/ST), and <10% circuit-band stocks.'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
            <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
              3 · Max +8% Entry Gate
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
              {hi
                ? 'Agli subah 09:15 AM Open agar Day Closing se +8.0% se zyada upar khule toh no entry (Watch Only).'
                : 'Next-day 09:15 AM max entry ceiling is Closing + 8.0%. If Open exceeds +8.0%, moves to Watch Only (no entry).'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
            <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
              4 · SL -5% &amp; 03:15 PM Exit
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
              {hi
                ? 'Strict -5.0% SL actual 09:15 AM Open se lock hota hai. SL safe rahe toh Meeting Day 03:15 PM IST par compulsory exit (90D log saved).'
                : 'Strict -5.0% Hard SL locks from the actual 09:15 AM Open. If SL holds, compulsory exit on Board Meeting day at 03:15 PM IST (90D log saved).'}
            </p>
          </div>
        </div>
      </div>

      {/* Universal Safety Gate & Event Gates Overview */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            {hi
              ? 'Universal Safety Gate & Core Rules (1 Bhi Fail = HARD AVOID)'
              : 'Universal Safety Gate & Core Rules (Even 1 Fail = HARD AVOID)'}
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
              0.45% of Invested Capital
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              {hi
                ? 'Round-trip delivery STT, stamp duty, exchange txn charges, DP charges aur midcap entry/exit slippage cover karta hai.'
                : 'Covers round-trip delivery STT, stamp duty, exchange fees, DP charges, and midcap entry/exit slippage.'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5 space-y-1">
            <div className="text-[10px] font-mono font-bold uppercase text-blue-700 dark:text-blue-400">
              2 · STCG Tax + 4% Cess (FY 2026-27)
            </div>
            <div className="text-sm font-mono font-bold text-slate-900 dark:text-white">
              20.8% Effective on Positive Gain
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              {hi
                ? 'Finance Act 2026: 20% STCG + 4% Health & Education Cess = 20.8% (STT-paid exits & Tender Buybacks par). Loss hone par Tax = ₹0.'
                : 'Finance Act 2026: 20% STCG + 4% Health & Education Cess = 20.8% effective for STT-paid exits and tender buybacks. Zero tax if gain <= 0.'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5 space-y-1 font-mono">
            <div className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400">
              3 · Exact Net P&amp;L Formula
            </div>
            <div className="text-[11px] text-slate-700 dark:text-slate-300 space-y-0.5 pt-0.5">
              <div>Cost = Invested × 0.0045</div>
              <div>Taxable = Gross_PnL − Cost</div>
              <div>STCG = max(0, Taxable × 0.208)</div>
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
