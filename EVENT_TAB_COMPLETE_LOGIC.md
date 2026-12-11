# HD Deep Research — Event Tab Complete Architecture, Data Flow & Logic Specification

> **Purpose of this file:** Yeh single standalone reference file **Event Tab** ka 100% actual running code, data pipeline, formulas, filtering rules, exit logic, aur known edge-cases document karti hai. Aap is file ko kisi bhi temporary chat, Python/Excel backtester, ya strategy audit me directly copy-paste karke verify kar sakte hain — bina app ke code ko baar-baar change kiye.

---

## 1. Event Tab File Map (Strictly Isolated from Other Tabs)

Event Tab baaki sabhi tabs (`News`, `Swing`, `Long Term`, `Portfolio`, `HD Check`) se 100% isolated hai:

| Layer | File | Responsibility |
| :--- | :--- | :--- |
| **Backend: Exchange Feed** | `server/eventsEngine.ts` | Live BSE Corporate Actions (60d), NSE Corporate Actions, BSE Filings (Corp. Action + Board Meeting) fetch & classify |
| **Backend: Technicals & Milestones** | `server/eventsV2AuditEngine.ts` | Yahoo Finance OHLCV, BSE Scrip/MCap/ROE/Delivery/ASM-GSM, Board Meeting & Final Approval dates, 3 % moves, 15D pre-gain, 1–3D post-notice volume spike, Market Regime, AI V2 Audit |
| **Backend: API Routes** | `server.ts` (`/api/events`, `/api/events/technicals`, `/api/events/ai-audit`) | HTTP endpoints powering Event Tab |
| **Frontend: Sync & Mapping** | `src/events/liveQuoteSync.ts` | Calls backend APIs, parses ratios & buyback prices, maps records |
| **Frontend: Core Rules Engine** | `src/events/engine.ts` | Exact Buyback (4 rules + Dual-Exit), Split (5 rules), Bonus (5 rules), Entry/SL/Target, Position Sizing, Costs, 20% STCG Tax, Holiday Calendar |
| **Frontend: Live Radar Engine** | `src/events/radarEngine.ts` | Dynamic live CMP evaluation, T-1 countdowns, F5 Fresh Entry Window guard, live Buyback Dual-Exit flip, `localStorage` persistence (`event_future_radar_v3`) |
| **Frontend: UI** | `src/components/EventsView.tsx`, `src/events/FutureTradeRadar.tsx` | Event Tab container, auto-sync loop (every 5 min), cards & badges |

---

## 2. End-to-End Data Pipeline (Data Kahan Se Aata Hai & Kaise Process Hota Hai)

### Step A: Corporate Action Discovery (`GET /api/events`)
Server 4 official sources ko parallel me call karta hai (5-minute server cache):
1. **BSE Upcoming Corporate Actions** (`api.bseindia.com/.../DefaultData/w`): Next **60 days** across all ~4,500+ BSE listed equities.
2. **NSE Upcoming Corporate Actions** (`nseindia.com/api/corporates-corporateActions?index=equities`): Opportunistic non-blocking (3.5s timeout).
3. **BSE Corp. Action Filings** (`AnnSubCategoryGetData/w`, `strCat=Corp. Action`): Last **10 days**, up to 4 pages.
4. **BSE Board Meeting Filings** (`AnnSubCategoryGetData/w`, `strCat=Board Meeting`): Last **7 days**.

**Strict Event Classification (Allowed Events ONLY = 3):**
- `BUYBACK`: matches `buyback / buy back / buy-back` (excludes `NCD`, `debenture`, `bond`, `preference share`).
- `SPLIT`: matches `stock split / sub-division / split of shares` (excludes `consolidation`, `reverse split`).
- `BONUS`: matches `bonus` (excludes `NCD`, `debenture`, `employee bonus`, `performance bonus`).
- **Strictly Ignored:** Pure Dividends, Quarterly Results, AGMs, Mergers, Demergers, Spin-offs, standalone Rights/QIPs.

**Client-side Intake Filter (`fetchLiveBseUpcomingCorpActions`):**
- Keeps `UPCOMING` / `TODAY` events (with `eventDateIso >= today`) + fresh filings (`RECENT` within `0..4` calendar days).
- Deduplicates by `${SYMBOL}_${EVENT_TYPE}_${EVENT_DATE_ISO}`, max 60 items per scan.
- Extracts:
  - **Split Ratio**: Regex matches `"Rs 10 to Rs 2"` -> `1:5` or `"1:5"` / `"5:1"`. Default fallback if absent in title: `1:2`.
  - **Bonus Ratio**: Regex matches `"5:1"` / `"1:1"`. Default fallback if absent: `1:1`.
  - **Buyback Offer Price**: Regex matches `@ / Rs. / INR / ₹ <number>` (> 10). If absent in headline -> `0` (missing).
  - **Buyback Route**: If text contains `open market` -> `OPEN_MARKET`, else `TENDER`.

---

### Step B: Live Prices, Technicals, Fundamentals & Milestone Dates (`POST /api/events/technicals`)
Batches up to **50 stocks** at a time (6 concurrent workers):

1. **Market Regime Check (15-min cache):**
   - Fetches 4-month daily closes for **Nifty 50 (`^NSEI`)** and **Nifty Smallcap (`^CNXSC`, fallback `^CRSLDX`)**.
   - Computes 50-EMA for both.
   - `bearish = (Nifty50 < 50-EMA) OR (Smallcap < 50-EMA)`.
   - **Impact:** Bearish regime cuts **Stock Split & Bonus** position sizing by **50%** (Buyback sizing is unaffected).

2. **Price & Chart Metrics (Yahoo Finance + BSE Fallback):**
   - Tries Yahoo Finance daily chart (`.NS` then `.BO`).
   - Calls BSE APIs per scrip code (resolved via `PeerSmartSearch/w` if needed):
     - `getScripHeaderData/w`: LTP, PrevClose, High, Low, ASM Stage 2–4 / GSM / IRP surveillance flags.
     - `StockTrading/w`: Full Market Cap (₹ Cr) and Avg Daily Turnover (₹ Cr).
     - `ComHeadernew/w`: ISIN, **ROE %**, OPM %, NPM %.
     - `StockPriceCSVDownload/w`: 5-Day Avg Delivery %, fallback historical closes/volumes when Yahoo fails (BSE-only smallcaps).
   - If Yahoo direct symbol fails (e.g., BSE-truncated symbol like `GALAXYSURFACTA`), resolves canonical NSE/BSE symbol via **ISIN** or **Yahoo Finance Search** (`GALAXYSURF.NS`).
   - Computes: `CMP`, `prevClose`, `gapPct`, `EMA20`, `EMA50`, `EMA200`, `RSI(14)` (Wilder smoothing), `52W High`, `avgDailyValueCr = max(yahooTurnCr, bseTurnCr)`, `ROE %` (BSE preferred, else Yahoo fundamentals).

3. **Board Meeting Date, Final Approval Date & 3 % Moves (`fetchEventMilestoneTimeline`):**
   - Scans BSE `AnnSubCategoryGetData/w` for the specific `scripCode` over the **last 180 days** (up to 2 pages, cached 6 hours).
   - Filters rows matching event type (`buy-?back`, `split|sub-?division`, `bonus`), ignoring noise (newspaper, trading window, credit rating, investor presentation, etc.).
   - Splits filings into:
     - **Final Approval Date (`finalApprovalDate`)**: Tier-1 (`outcome`, `recommends`, `approved`, `board meeting outcome`, `public announcement`, `letter of offer`) — earliest date in the latest 45-day cluster; fallback Tier-2 (`fixes record date`, `voting results`, `shareholders approval`).
     - **Board Meeting / Announcement Date (`boardMeetingDate`)**: Intimation filings (`board meeting`, `prior intimation`, `board to consider`, `consider and approve`) within 90 days prior to `finalApprovalDate` (earliest in the 35-day cycle cluster).
   - Fetches 1-year daily close & volume series (`YYYY-MM-DD` in IST) from Yahoo (`.NS`/`.BO`) or BSE CSV fallback.
   - Looks up historical closing prices (`lookupCloseForIsoDate`: exact date or nearest prior trading day within 10 days, else nearest next within 7 days):
     - `boardMeetingPrice` = Close on `boardMeetingDate`
     - `finalApprovalPrice` = Close on `finalApprovalDate`
   - Computes the **3 % Moves** (and dynamically refreshes `finalToTodayPct` & `announceToTodayPct` on every live CMP update):
     - `announceToFinalPct = ((finalApprovalPrice - boardMeetingPrice) / boardMeetingPrice) * 100`
     - `finalToTodayPct = ((liveCMP - finalApprovalPrice) / finalApprovalPrice) * 100`
     - `announceToTodayPct = ((liveCMP - boardMeetingPrice) / boardMeetingPrice) * 100`

4. **Announcement-Anchored Pre-Rally & Post-Notice Volume (Used for Buyback, Split & Bonus):**
   - Anchor date: `noticeIso = boardMeetingDate || finalApprovalDate`.
   - Find `noticeIdx` = first trading day in series with `date >= noticeIso`.
   - **15-Trading-Day Pre-Announcement Gain (`preAnnounce15dReturnPct`):**
     - `preEndIdx = noticeIdx - 1` (trading day immediately before notice)
     - `preStartIdx = max(0, preEndIdx - 15)`
     - `preAnnounce15dReturnPct = ((close[preEndIdx] - close[preStartIdx]) / close[preStartIdx]) * 100`
     - *(Fallback if no milestone date found: trailing 15 trading days from latest Yahoo/BSE chart ending `length - 2`.)*
   - **Post-Notice 1–3 Day Volume Spike (`postAnnounceVolumeMultiple`):**
     - `pre20Vols` = volumes from `series[noticeIdx - 20 ... noticeIdx - 1]` (needs >= 5 valid days) -> `avg20 = mean(pre20Vols)`
     - `post1to3Vols` = volumes from `series[noticeIdx ... noticeIdx + 3]` (notice day through +3 trading days) -> `maxPost = max(post1to3Vols)`
     - `postAnnounceVolumeMultiple = maxPost / avg20`
     - *(Fallback if no milestone date found: latest day volume / 20D avg volume from Yahoo/BSE.)*

---

## 3. Exact Stock Selection / Filtering Rules (Current Active Engine)

> **Important:** Every rule below is evaluated deterministically in `src/events/engine.ts` (`evaluateCorporateEvent`). If ANY hard rule fails -> `status = 'SKIP'` (**AVOID**). If Buyback offer price is missing (with `strictAllIndiaV2 = true`) and no other hard rule failed -> `status = 'PENDING_VERIFICATION'`. Also if `quantity <= 0` (1 share costs more than `allocatedCapitalCap`), an extra `cap_qty_check` fails -> `SKIP`.

---

### A. BUYBACK — Exact 4 Backtested Filtering Rules

| # | Rule ID | Condition to PASS | Exact Formula / Input | Failure Tag |
| :-: | :--- | :--- | :--- | :--- |
| **1** | `bb_route` | **Tender Offer ONLY** | `offerType === 'TENDER'` (`OPEN_MARKET` auto-rejected) | `Open Market Buyback` |
| **2** | `bb_spread` | **Offer Premium >= 20%** | `buybackPrice > 0` AND `((buybackPrice - entryPrice) / entryPrice) * 100 >= 20` | `Offer Premium < 20%` (or `PENDING_VERIFICATION` if missing) |
| **3** | `bb_ticket_price` | **Ticket Price <= ₹1,500** | `entryPrice > 0 && entryPrice <= 1500` | `Price > ₹1,500` |
| **4** | `bb_pre_rally_vol` | **Pre-Rally <= +15%, RSI <= 70, Vol >= 1.3x** | `preAnnounce15dReturnPct <= 15` AND `rsi14 <= 70` AND `announcementVolumeMultiple >= 1.3` (all 3 must be present & non-null) | Specific failed sub-metric(s) |

#### Buyback Dual-Action T-1 Strategy Verdict (`computeBuybackDualExitVerdict`)
Evaluated initially in `engine.ts` and **re-evaluated live on every CMP tick** in `radarEngine.ts` (using `liveCmp` if available, else `effectiveEntryPrice`) up to 1 trading day before Record/Ex-Date (**T-1**):

```text
remainingPremiumPct = ((buybackPrice - livePrice) / livePrice) * 100
withinRetailCap     = (effectiveQuantity * buybackPrice) <= 200,000
quotaApplicable     = (sebiRetailQuotaApplicable !== false)

IF remainingPremiumPct >= 18% AND quotaApplicable AND withinRetailCap:
    Mode 2 -> Badge: "HOLD FOR FULL TENDER BUYBACK"
    Advice -> Hold through Record Date to tender shares under 15% Small Shareholder Retail Quota (<= ₹2L).
ELSE:
    Mode 1 -> Badge: "BOOK PROFIT AT T-1"
    Advice -> Remaining Buyback Premium dropped < 18% (or retail cap not met) — exit 100% in open market at T-1 (1 trading day before Record/Ex-Date).
```

---

### B. STOCK SPLIT — Exact 5 Filtering Rules

| # | Rule ID | Condition to PASS | Exact Formula / Input | Failure Tag |
| :-: | :--- | :--- | :--- | :--- |
| **1** | `sp_ratio` | **Ratio >= 5:1** | `splitFactor >= 5` (parsed via `max(a,b) / min(a,b)`, so both `1:5` and `5:1` = `5`; `1:10` / `10:1` = `10`) | `Split Ratio < 5:1` |
| **2** | `sb_price_max_300` | **Announcement Price <= ₹300** | `announcementPrice = boardMeetingPrice > 0 ? boardMeetingPrice : entryPrice`; MUST be `> 0 && <= 300` | `Price > ₹300 at Announcement` |
| **3** | `sb_pre_rally` | **15D Pre-Gain <= +15% AND RSI(14) <= 70** | `preAnnounce15dReturnPct !== null && <= 15` AND `rsi14 !== null && <= 70` | `15D Pre-Gain > +15%` / `RSI(14) > 70` / `Data N/A` |
| **4** | `sb_volume_spike` | **Post-Notice Vol >= 1.5x (1–3D vs 20D Avg)** | `announcementVolumeMultiple >= 1.5` | `Volume Spike < 1.5x 20D Avg` / `Volume Data N/A` |
| **5** | `sb_quality_roe` | **ROE > 0%** | `roePct !== null && roePct > 0` | `ROE <= 0%` / `ROE Data N/A` |

---

### C. BONUS ISSUE — Exact 5 Filtering Rules

| # | Rule ID | Condition to PASS | Exact Formula / Input | Failure Tag |
| :-: | :--- | :--- | :--- | :--- |
| **1** | `bn_ratio` | **Ratio >= 5:1** | `bonusRatioValue >= 5` (parsed as `bonusShares / heldShares`, e.g. `5:1` = `5`, `10:1` = `10`; `1:1` = `1` -> rejected) | `Bonus Ratio < 5:1` |
| **2** | `sb_price_max_300` | **Announcement Price <= ₹300** | `announcementPrice = boardMeetingPrice > 0 ? boardMeetingPrice : entryPrice`; MUST be `> 0 && <= 300` | `Price > ₹300 at Announcement` |
| **3** | `sb_pre_rally` | **15D Pre-Gain <= +15% AND RSI(14) <= 70** | `preAnnounce15dReturnPct !== null && <= 15` AND `rsi14 !== null && <= 70` | `15D Pre-Gain > +15%` / `RSI(14) > 70` / `Data N/A` |
| **4** | `sb_volume_spike` | **Post-Notice Vol >= 1.5x (1–3D vs 20D Avg)** | `announcementVolumeMultiple >= 1.5` | `Volume Spike < 1.5x 20D Avg` / `Volume Data N/A` |
| **5** | `sb_quality_roe` | **ROE > 0%** | `roePct !== null && roePct > 0` | `ROE <= 0%` / `ROE Data N/A` |

---

### D. Live Radar Timing Guard (`F5` in `src/events/radarEngine.ts`)
Applied to **all `WATCHLIST` items** (Buyback, Split, Bonus) that have a confirmed Record/Ex-Date:
- If `daysUntilSell <= 0` OR `tradingDaysUntilSell < 2` OR `effectiveBuyDate >= effectiveSellDate`:
  - Prepends failed rule `timing_entry_window_closed` (`>= 2 Trading Days before T-1 Exit`).
  - Forces `status = 'SKIP'` (`ENTRY CLOSED — T-1 Reached (Do Not Buy Fresh)`).
- Never blocks already-`BOUGHT` Active Holdings (instead sets `isExitAlert = true` when `daysUntilSell <= 1 || tradingDaysUntilSell <= 1`).

---

## 4. Dates, Position Sizing, Entry, Stop-Loss, Target, Costs & Tax Logic

### A. Date Calculation & Indian Market Holiday Calendar
- **Buy Date:** `T+1` business day after `announceDate` (in live feed, defaults to `today` if `tMinus1ExitDate > today`).
- **Record / Ex-Date:** Official declared Ex-Date snapped forward off weekends & holidays. If unconfirmed -> estimated `announceDate + 25 calendar days` snapped to next business day.
- **T-1 Golden Exit Date:** `recordOrExDate - 1 business day`.
- **Hardcoded NSE/BSE Holidays (`INDIAN_MARKET_HOLIDAYS_ISO`):** Covers official Indian equity holidays for **2025, 2026, and 2027**, plus Saturdays & Sundays, so Buy and T-1 Exit never land on a market holiday.

### B. Capital & Position Sizing
Default config: `tradingCapital = ₹2,50,000`, `splitBonusAllocationPct = 25%` (clamped 20%–25%), `maxInvestPerTrade = ₹50,000`.

- **Buyback Sizing:**
  - `allocatedCapitalCap = min(tradingCapital, 185000, maxInvestPerTrade)`
  - `rawQty = floor(allocatedCapitalCap / entryPrice)`
  - **SEBI ₹2,00,000 Retail Quota Auto-Trim:** If `rawQty * buybackPrice > 200000`, auto-trims to `quantity = floor(200000 / buybackPrice)` and shows a red SEBI Cap Guard warning banner.
- **Stock Split & Bonus Sizing:**
  - `baseCap = min(tradingCapital, tradingCapital * (allocPct / 100), maxInvestPerTrade)`
  - `allocatedCapitalCap = bearishRegime ? baseCap * 0.5 : baseCap`
  - `quantity = floor(allocatedCapitalCap / entryPrice)`

### C. Entry Window, Stop-Loss, Target & Backtest Exit Priority

| Strategy | Entry Window (IST) | Ideal Buy Zone | Hard Stop-Loss | Primary Target | Backtest Exit Priority (`engine.ts`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Buyback** | `9:45–10:15 AM` (CMP > VWAP) | `entryPrice` to `+1.5%` (Radar max `+3%`; Gap `> 8%` warning) | **-7%** (`entry * 0.93`) | **95% of Offer Price** (`buybackPrice * 0.95`) | 1) If `lowestPre <= SL` -> `-7% SL`<br>2) Else if `peakPre >= 95% Target` -> `95% Open-Market Target`<br>3) Else -> `Record Date Tender` (`acceptedShares @ buybackPrice + unacceptedShares @ postRecordExitPrice`, default `acceptance = 50%`) |
| **Stock Split** | `9:45–10:15 AM` (CMP > VWAP & > 15m High) | `entryPrice` to `+1.5%` | **-5%** (`entry * 0.95`) | **+12%** (`entry * 1.12`) | 1) If `lowest <= SL` -> `-5% SL`<br>2) Else if `peak >= +12%` -> `50% @ +12% + 50% @ max(entryPrice, tMinus1ExitPrice)`<br>3) Else -> `T-1 3:15 PM Golden Exit` |
| **Bonus Issue** | `9:45–10:15 AM` (CMP > VWAP) | `entryPrice` to `+1.5%` | **-6%** (`entry * 0.94`) | **+14%** (`entry * 1.14`) | 1) If `lowest <= SL` -> `-6% SL`<br>2) Else if `peak >= +14%` -> `+14% Full Exit`<br>3) Else -> `T-1 3:15 PM Golden Exit` |

### D. Statutory Cost & FY 2026-27 STCG Tax Formula (All Strategies)
```text
investedAmount       = quantity * buyPrice
grossProceeds        = quantity * exitPrice
grossPnl             = grossProceeds - investedAmount
brokerageAndSlippage = investedAmount * 0.0035     // 0.35% (STT + stamp + exchange + DP + slippage)
profitAfterCost      = grossPnl - brokerageAndSlippage
stcgTax              = profitAfterCost > 0 ? profitAfterCost * 0.20 : 0   // 20% flat STCG
netPnl               = profitAfterCost - stcgTax
netRoiPct            = (netPnl / investedAmount) * 100
```

### E. Conviction Score (`resolveVerdictAndScore`)
- If `SKIP`: `clamp(5..35, round((passedRules / totalRules) * 40))`
- If `PASS`: Base `78`, plus:
  - `+6` if `avgDailyValueCr >= 50` (else `+3` if `>= 10`)
  - `+4` if `55 <= rsi14 <= 78`
  - `+4` if `marketCapCr >= 2000`
  - `+2` if `avgDelivery5dPct >= 40`
  - `+2` if `roePct >= 0`
  - Capped at **96 / 100**.

---

## 5. Live Radar Lifecycle, Auto-Sync & Persistence

- **Storage Key:** `localStorage['event_future_radar_v3']` (completely separate from Swing/LongTerm/News).
- **Auto-Sync:** Runs automatically on Event Tab open, every **5 minutes** while tab is visible, and on browser tab focus / network reconnect.
- **Auto-Pruning:** Expired `WATCHLIST` items (`recordDateConfirmed && recordOrExDate < today`) are automatically pruned; `BOUGHT` (Active Holding) and `EXITED` (Closed) trades are **never** pruned.
- **Active Holding (`BOUGHT`) Tracking:**
  - Preserves user's actual buy price/date/qty (`actualBuyPrice`, `actualBuyDate`, `actualQuantity`).
  - Updates `liveCmp` & records first timestamp when `slHitAt` or `targetHitAt` triggers.
  - Dynamically recalculates **Buyback Dual-Exit Verdict** (`HOLD FOR FULL TENDER BUYBACK` vs `BOOK PROFIT AT T-1`) on every live price update.
  - Shows `EXIT` pulsing alert badge when `daysUntilSell <= 1 || tradingDaysUntilSell <= 1`.
- **CSV / Text Bulk Import (`parseNseBseCorporateActionsText`):**
  - Supports comma/tab/pipe-delimited paste (`SYMBOL, COMPANY NAME, PURPOSE, EX-DATE, CMP`), auto-skips Dividends/AGMs, and parses Buyback/Split/Bonus.

---

## 6. Important Audit Notes & Edge Cases to Check During Backtesting

Yeh exact observations current live codebase se nikali gayi hain — apni temporary chat / backtest me in points ko zaroor verify karein:

1. **RSI(14) Timing vs Announcement Date:**
   - `preAnnounce15dReturnPct` aur `postAnnounceVolumeMultiple` **announcement date (`boardMeetingDate || finalApprovalDate`)** par anchored hain.
   - Lekin `rsi14` abhi **latest current chart** se aata hai (announcement day ka historical RSI nahi). Agar stock announcement ke 5–10 din baad check ho raha hai, toh current RSI announcement-day RSI se alag ho sakta hai.
2. **Bonus Ratio `>= 5:1` Rarity in India:**
   - `parseBonusRatioValue("5:1")` = `5.0`, `"1:1"` = `1.0`, `"2:1"` = `2.0`.
   - Indian stock market me **Stock Splits `>= 5:1`** (₹10 → ₹2 = `5:1`, ₹10 → ₹1 = `10:1`) kaafi common hote hain, par **Bonus Issues `>= 5:1`** (5 free shares per 1 share) bohot rare hote hain — isliye Bonus me mostly 0 stocks pass honge jab tak 5:1+ bonus na aaye.
3. **Missing Buyback Offer Price in BSE Headlines:**
   - BSE Corporate Actions feed me aksar headline sirf `"Buy Back of Shares"` hoti hai (offer price PDF ke andar hota hai, title me nahi). Tab `buybackPrice = 0` hota hai aur card `PENDING_VERIFICATION` ("Set Offer Price") me ruk jata hai jab tak user price enter na kare.
4. **Optional "AI V2 Audit" Prompt Still Uses Legacy V2 Rules:**
   - Jab user card par optional **"AI V2 Audit"** button dabata hai (`POST /api/events/ai-audit`), uska Gemini system prompt (`EVENT_V2_AI_SYSTEM_INSTRUCTION`) abhi purane V2 thresholds describe karta hai (Buyback >= 15%, Split >= 1:2, Bonus >= 1:1, MCap >= ₹250 Cr, EMA/RSI 45–85), jabki actual live card PASS/AVOID engine naye exact 4-rule Buyback aur 5-rule Split/Bonus par chalta hai.
5. **Rules & Tax Sub-Tab (`StrategyRulebook.tsx`):**
   - Kyunki UI untouched rakhne ka strict scope tha, `Rules & Tax` sub-tab me static text purane V2 summary dikha sakta hai; actual filtering logic upar Section 3 wala hi hai.
6. **Buyback Backtest Exit vs Live Dual-Exit Badge:**
   - Live card par Dual-Exit badge `18%` remaining premium threshold (`BOOK PROFIT AT T-1` vs `HOLD FOR FULL TENDER BUYBACK`) dynamically dikhata hai.
   - Purana `evaluateCorporateEvent` P&L simulation untouched rakha gaya hai (usme Target `95% of Offer Price`, `-7% SL`, aur `50%` acceptance tender model use hota hai).
7. **Board Intimation Stage (`eventStage`):**
   - Buyback, Split, aur Bonus evaluation me `resolveVerdictAndScore` ko `eventStage: undefined` pass kiya gaya hai taaki sirf exact 4 / 5 rules hi stock selection decide karein. Agar koi `INTIMATION_ONLY` event saare 4/5 rules pass kar le, toh wo `PRE_WATCHLIST` ki jagah seedha `PASS` ho sakta hai (Buyback me offer price missing hone par `PENDING_VERIFICATION` hoga).
8. **Fallback Values When Both Yahoo & BSE CSV History Fail:**
   - Agar kisi rare BSE-only stock me dono Yahoo aur BSE CSV history fail ho jayein, toh `server.ts` fallback deta hai `rsi14 = 50` aur `volumeMultiple = 1.0` (jo safely `>= 1.3x / >= 1.5x` volume rule fail kar dega, false pass nahi karega).

---

## 7. Quick Backtest Input Schema (Per Stock Event Row)

Agar aap Python / Excel / temporary chat me exact same logic backtest karna chahte hain, toh har stock event ke liye yeh columns chahiye:

```json
{
  "symbol": "EXAMPLE",
  "eventType": "BUYBACK | SPLIT | BONUS",
  "announceDate": "YYYY-MM-DD",
  "boardMeetingDate": "YYYY-MM-DD",
  "finalApprovalDate": "YYYY-MM-DD",
  "recordOrExDate": "YYYY-MM-DD",
  "boardMeetingPrice": 240.0,
  "entryPrice": 250.0,
  "liveCmp": 265.0,
  "offerType": "TENDER | OPEN_MARKET",
  "buybackPrice": 1250.0,
  "sebiRetailQuotaApplicable": true,
  "splitRatioLabel": "5:1",
  "bonusRatioLabel": "5:1",
  "preAnnounce15dReturnPct": 9.5,
  "rsi14": 63.0,
  "announcementVolumeMultiple": 1.85,
  "roePct": 14.2,
  "marketRegimeBearish": false
}
```
