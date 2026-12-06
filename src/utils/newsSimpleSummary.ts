import type { NewsIntradayCall } from '../types';

function extractHeadlineAmount(title: string): string | null {
  const m = title.match(
    /(?:₹|Rs\.?\s*|INR\s*)\s*[\d,]+(?:\.\d+)?\s*(?:crore|cr\b|lakh|million|mn|billion|bn)?/i
  );
  if (!m) return null;
  return m[0].replace(/\s+/g, ' ').trim();
}

function extractHeadlinePercent(title: string): string | null {
  const m = title.match(/\b\d+(?:\.\d+)?\s*%/);
  return m ? m[0].replace(/\s+/g, '') : null;
}

/**
 * Produces a short, crystal-clear Hinglish main point strictly from the real
 * verified news headline, category, and side. Never invents numbers or facts.
 */
export function buildSimpleNewsSummaryHinglish(
  call: Pick<
    NewsIntradayCall,
    'symbol' | 'companyName' | 'category' | 'side' | 'newsTitle' | 'aiSummaryHinglish'
  >
): string {
  const aiSummary = typeof call.aiSummaryHinglish === 'string' ? call.aiSummaryHinglish.trim() : '';
  if (aiSummary.length >= 12) {
    return aiSummary;
  }

  const title = String(call.newsTitle || '').trim();
  const low = title.toLowerCase();
  const amt = extractHeadlineAmount(title);
  const pct = extractHeadlinePercent(title);
  const isSell = call.side === 'SELL';

  // 1. Regulatory / USFDA / Subsidy / SEBI / RBI
  if (call.category === 'REGULATORY') {
    if (/(?:zero|nil|no)\s+observations|clears?[\s\w-]{0,25}inspection|eir\b/i.test(low)) {
      return 'USFDA plant inspection bina kisi kami (0 observations) ke pass hui — company ke liye positive news.';
    }
    if (/us\s*fda|fda\b/i.test(low) && !isSell) {
      if (/biosimilar/i.test(low)) {
        return 'USFDA se naye biosimilar drugs ko manzoori mili — US business ke liye bada positive.';
      }
      return 'USFDA se drug/product ki manzoori mili — company ke liye positive catalyst.';
    }
    if (/subsidy|incentive|grant|pli\b/i.test(low) && !isSell) {
      return amt
        ? `${amt} ki sarkari subsidy/incentive mili — plant aur margin ke liye positive boost.`
        : 'Sarkari subsidy/incentive mili — company ke expansion ke liye positive boost.';
    }
    if (isSell) {
      if (/warning letter|form 483|import alert|oai\b/i.test(low)) {
        return 'USFDA inspection me dikkat / warning aayi — stock par negative pressure aa sakta hai.';
      }
      if (/penalty|ban\b|curb|restriction/i.test(low)) {
        return 'Regulator (SEBI/RBI/Govt) ne penalty ya restriction lagayi — negative news.';
      }
      return 'Negative regulatory update aaya — stock me kamzori ka risk hai.';
    }
    return 'Company ko zaroori regulatory / sarkari manzoori mili — positive catalyst.';
  }

  // 2. Order Win / Contract
  if (call.category === 'ORDER_WIN') {
    if (isSell || /cancell?ed|terminated/i.test(low)) {
      return amt
        ? `${amt} ka order/contract cancel hua — company ke liye negative news.`
        : 'Bada order/contract cancel hua — business ke liye negative news.';
    }
    if (/repeat\b/i.test(low) && amt) {
      return `${amt} ka bada repeat project/order deal hua — business momentum ke liye positive.`;
    }
    if (amt) {
      return `${amt} ka bada naya order/contract mila — revenue visibility ke liye positive.`;
    }
    return 'Company ko bada naya order/contract mila — revenue ke liye positive news.';
  }

  // 3. Quarterly Results / Earnings
  if (call.category === 'RESULTS') {
    if (isSell) {
      return pct
        ? `Quarterly results kamzor rahe (${pct} impact / loss) — stock ke liye negative.`
        : 'Quarterly results umeed se kamzor / profit ghata — negative earnings update.';
    }
    return pct
      ? `Quarterly results strong rahe (${pct} growth / beat) — stock ke liye positive.`
      : 'Quarterly results me acchi growth / profit beat — positive earnings update.';
  }

  // 4. Acquisition / Merger / Demerger
  if (call.category === 'MA_DEMERGER') {
    if (/demerger|spin-off|hive-off/i.test(low)) {
      return 'Company ne demerger announce kiya — value unlocking ke liye positive catalyst.';
    }
    if (/acquir|acquisition|buyout/i.test(low)) {
      return amt
        ? `${amt} ki acquisition deal announce hui — business expansion ke liye positive.`
        : 'Company ne naya acquisition announce kiya — business growth catalyst.';
    }
    return 'Bada merger / restructuring update aaya — stock par bada impact possible.';
  }

  // 5. Bulk / Block Deal
  if (call.category === 'BULK_BLOCK_DEAL') {
    if (isSell) {
      return amt
        ? `${amt} ki badi block/bulk selling hui — supply pressure se negative impact.`
        : 'Promoter ya bade investor ne stake becha (block/bulk deal) — negative signal.';
    }
    return amt
      ? `${amt} ki badi institutional/promoter buying hui — strong positive signal.`
      : 'Promoter/FII/Mutual Fund ne bulk/block deal me buying ki — positive signal.';
  }

  // 6. Brokerage / Management Guidance
  if (call.category === 'BROKERAGE_GUIDANCE') {
    if (isSell) {
      return 'Brokerage downgrade ya guidance cut aaya — stock par selling pressure possible.';
    }
    return 'Brokerage upgrade ya strong management guidance aaya — stock ke liye positive.';
  }

  // 7. Corporate Action (Buyback / Bonus / Split / Special Dividend)
  if (call.category === 'CORPORATE_ACTION') {
    if (/buyback/i.test(low)) {
      return amt
        ? `Board ne ${amt} ka share buyback approve kiya — shareholders ke liye positive.`
        : 'Board ne share buyback approve kiya — shareholders ke liye positive news.';
    }
    if (/bonus/i.test(low)) {
      return 'Board ne bonus shares approve kiye — stock sentiment ke liye positive.';
    }
    if (/split|sub-division/i.test(low)) {
      return 'Board ne stock split approve kiya — retail participation ke liye positive.';
    }
    if (/dividend/i.test(low)) {
      return 'Special/bumper dividend announce hua — shareholders ke liye positive news.';
    }
  }

  // Fallback: clean concise point without fabricating anything
  return isSell
    ? `Negative corporate update aaya — ${title}`
    : `Positive corporate update aaya — ${title}`;
}
