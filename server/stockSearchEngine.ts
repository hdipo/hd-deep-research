import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getOfficialNifty500Stocks,
  getNifty500BrandAliases,
} from './nifty500Universe.ts';

export interface StockDirectoryEntry {
  symbol: string;
  bseCode?: string;
  bseSymbol?: string;
  name: string;
  sector: string;
  exchange: 'NSE' | 'BSE';
  mktCapCr: number;
  aliases: string[];
  isin?: string;
}

export interface StockSearchSuggestion {
  symbol: string;
  bseCode?: string;
  name: string;
  sector: string;
  exchange: 'NSE' | 'BSE';
  mktCapCr: number;
  matchType: 'exact' | 'prefix' | 'alias' | 'contains' | 'spelling';
  matchedVia?: string;
  score: number;
}

export interface StockSearchResponse {
  query: string;
  totalUniverseCount: number;
  didYouMean: StockSearchSuggestion | null;
  suggestions: StockSearchSuggestion[];
}

interface IndexedStockEntry {
  stock: StockDirectoryEntry;
  symUpper: string;
  symNorm: string;
  symPhonetic: string;
  bseSymNorm: string;
  bseCode: string;
  nameNorm: string;
  nameCompact: string;
  nameWords: string[];
  namePhonetic: string;
  aliasNorms: Array<{ raw: string; norm: string; compact: string; phonetic: string }>;
  mktCapBoost: number;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_FILE_PATH = path.resolve(__dirname, '..', 'data', 'india-all-stocks-cache.json');
const BSE_ALL_ACTIVE_URL =
  'https://api.bseindia.com/BseIndiaAPI/api/ListofScripData/w?Group=&Scripcode=&industry=&segment=Equity&status=Active';
const NSE_TOTAL_MARKET_CSV_URL =
  'https://www.niftyindices.com/IndexConstituent/ind_niftytotalmarket_list.csv';

const DISK_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const RETRY_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes between failed network retries

const CORPORATE_STOP_WORDS = new Set([
  'LTD',
  'LIMITED',
  'INDIA',
  'INDS',
  'INDUSTRIES',
  'ENTERPRISES',
  'HOLDINGS',
  'CORPORATION',
  'CORP',
  'COMPANY',
  'CO',
  'PVT',
  'PRIVATE',
  'AND',
  'THE',
  'OF',
]);

let indexedDirectory: IndexedStockEntry[] = [];
let directoryLoadedFromFullSource = false;
let lastDiskHydrateMs = 0;
let lastRefreshAttemptMs = 0;
let inflightRefresh: Promise<void> | null = null;

function normalizeText(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCompact(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '')
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Lightweight Indian-English phonetic normalizer for stock names & symbols.
 * Collapses common vowel/consonant confusions (e.g. infosis/infosys, relianse/reliance,
 * mahendra/mahindra, sujlon/suzlon, ph/f, double letters ee/oo/ss/ll/tt).
 */
function phoneticFold(compactUpper: string): string {
  if (!compactUpper) return '';
  return compactUpper
    .replace(/PH/g, 'F')
    .replace(/CK/g, 'K')
    .replace(/SH/g, 'S')
    .replace(/CH/g, 'C')
    .replace(/BH/g, 'B')
    .replace(/DH/g, 'D')
    .replace(/GH/g, 'G')
    .replace(/KH/g, 'K')
    .replace(/TH/g, 'T')
    .replace(/ZH|Z/g, 'S')
    .replace(/Y/g, 'I')
    .replace(/W/g, 'V')
    .replace(/Q/g, 'K')
    .replace(/([A-Z0-9])\1+/g, '$1');
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * Bounded Optimal String Alignment (Damerau-Levenshtein) distance.
 * Counts insertion, deletion, substitution, AND adjacent transposition (e.g. "REILANCE" -> "RELIANCE" = 1).
 * Returns maxDist + 1 early when impossible to stay within maxDist.
 */
function damerauLevenshtein(a: string, b: string, maxDist: number): number {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (lenA === 0) return lenB <= maxDist ? lenB : maxDist + 1;
  if (lenB === 0) return lenA <= maxDist ? lenA : maxDist + 1;

  let prevPrev = new Array<number>(lenB + 1);
  let prev = new Array<number>(lenB + 1);
  let curr = new Array<number>(lenB + 1);

  for (let j = 0; j <= lenB; j += 1) prev[j] = j;

  for (let i = 1; i <= lenA; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);

    for (let j = 1; j <= lenB; j += 1) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let val = Math.min(
        prev[j] + 1,      // deletion
        curr[j - 1] + 1,  // insertion
        prev[j - 1] + cost // substitution
      );
      if (
        i > 1 &&
        j > 1 &&
        ca === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === cb
      ) {
        val = Math.min(val, prevPrev[j - 2] + 1); // adjacent transposition
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }

    if (rowMin > maxDist) return maxDist + 1;

    const tmp = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[lenB] <= maxDist ? prev[lenB] : maxDist + 1;
}

/**
 * Checks whether all characters of `needle` appear in order inside `haystack`
 * (e.g. "HDCBNK" in "HDFCBANK", "RLNC" in "RELIANCE").
 * Returns compactness ratio (0..1) if matched, else 0.
 */
function orderedSubsequenceRatio(needle: string, haystack: string): number {
  if (needle.length < 3 || needle.length > haystack.length) return 0;
  let ni = 0;
  let firstMatch = -1;
  let lastMatch = -1;
  let contiguousHits = 0;
  let prevIdx = -2;

  for (let hi = 0; hi < haystack.length && ni < needle.length; hi += 1) {
    if (haystack.charCodeAt(hi) === needle.charCodeAt(ni)) {
      if (firstMatch === -1) firstMatch = hi;
      if (hi === prevIdx + 1) contiguousHits += 1;
      prevIdx = hi;
      lastMatch = hi;
      ni += 1;
    }
  }
  if (ni !== needle.length) return 0;
  // Require first character alignment or high coverage so random letters don't match unrelated names
  const span = Math.max(1, lastMatch - firstMatch + 1);
  const density = needle.length / span;
  const coverage = needle.length / haystack.length;
  const startsSame = firstMatch === 0 ? 1 : 0;
  if (!startsSame && density < 0.65) return 0;
  if (coverage < 0.4 && density < 0.7) return 0;
  return Math.min(1, density * 0.55 + coverage * 0.3 + (contiguousHits / needle.length) * 0.15);
}

function allowedEditDistance(len: number): number {
  if (len <= 2) return 0;
  if (len <= 4) return 1;
  if (len <= 8) return 2;
  return 3;
}

const FLAGSHIP_BRAND_SHORTCUTS: Record<string, string[]> = {
  HDFCBANK: ['HDFC', 'HDFC BANK'],
  ICICIBANK: ['ICICI', 'ICICI BANK'],
  SBIN: ['SBI', 'STATE BANK', 'STATE BANK OF INDIA'],
  LT: ['L&T', 'LNT', 'LARSEN', 'LARSEN AND TOUBRO'],
  KOTAKBANK: ['KOTAK', 'KOTAK BANK'],
  AXISBANK: ['AXIS', 'AXIS BANK'],
  TMPV: ['TATA MOTORS', 'TATAMOTORS'],
  ETERNAL: ['ZOMATO'],
  BAJFINANCE: ['BAJAJ FINANCE'],
  BAJAJFINSV: ['BAJAJ FINSERV'],
};

function buildIndexedEntries(stocks: StockDirectoryEntry[]): IndexedStockEntry[] {
  return stocks.map((stock) => {
    const symUpper = stock.symbol.toUpperCase();
    const symNorm = normalizeCompact(symUpper);
    const bseSymNorm = stock.bseSymbol ? normalizeCompact(stock.bseSymbol) : '';
    const nameNorm = normalizeText(stock.name);
    const nameCompact = normalizeCompact(stock.name);
    const nameWords = nameNorm
      .split(' ')
      .filter((w) => w.length >= 2 && !CORPORATE_STOP_WORDS.has(w));
    const mergedRawAliases = Array.from(
      new Set([...(stock.aliases || []), ...(FLAGSHIP_BRAND_SHORTCUTS[symUpper] || [])])
    );
    const aliasNorms = mergedRawAliases
      .map((raw) => {
        const norm = normalizeText(raw);
        const compact = normalizeCompact(raw);
        return { raw, norm, compact, phonetic: phoneticFold(compact) };
      })
      .filter((a) => a.compact.length >= 2);

    // Smooth market-cap priority boost (0 to ~18 points)
    const mktCapBoost =
      stock.mktCapCr > 0
        ? Math.min(18, Math.log10(stock.mktCapCr + 10) * 3.1)
        : stock.exchange === 'NSE'
          ? 7.5
          : 1.5;

    return {
      stock,
      symUpper,
      symNorm,
      symPhonetic: phoneticFold(symNorm),
      bseSymNorm,
      bseCode: stock.bseCode ? String(stock.bseCode).trim() : '',
      nameNorm,
      nameCompact,
      nameWords: nameWords.length > 0 ? nameWords : nameNorm.split(' ').filter(Boolean),
      namePhonetic: phoneticFold(nameCompact),
      aliasNorms,
      mktCapBoost,
    };
  });
}

function buildFallbackSeedDirectory(): StockDirectoryEntry[] {
  const nifty500 = getOfficialNifty500Stocks();
  const brandAliases = getNifty500BrandAliases();
  return nifty500.map((s) => ({
    symbol: s.symbol,
    name: s.name,
    sector: s.sector || 'Equities',
    exchange: 'NSE' as const,
    mktCapCr: 0,
    aliases: brandAliases[s.symbol] || [],
    isin: s.isin,
  }));
}

function loadCachedDirectoryFromDisk(): { stocks: StockDirectoryEntry[]; fresh: boolean } | null {
  try {
    if (!fs.existsSync(CACHE_FILE_PATH)) return null;
    const stat = fs.statSync(CACHE_FILE_PATH);
    const fresh = Date.now() - stat.mtimeMs < DISK_TTL_MS;
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE_PATH, 'utf-8')) as unknown;
    if (!Array.isArray(raw) || raw.length < 500) return null;
    return { stocks: raw as StockDirectoryEntry[], fresh };
  } catch {
    return null;
  }
}

function hydrateSyncFromDiskOrSeed(): void {
  if (indexedDirectory.length > 0 && Date.now() - lastDiskHydrateMs < 60_000) return;
  lastDiskHydrateMs = Date.now();

  const disk = loadCachedDirectoryFromDisk();
  if (disk && disk.stocks.length >= 500) {
    indexedDirectory = buildIndexedEntries(disk.stocks);
    directoryLoadedFromFullSource = disk.stocks.length >= 1500;
    return;
  }

  if (indexedDirectory.length === 0) {
    indexedDirectory = buildIndexedEntries(buildFallbackSeedDirectory());
  }
}

async function fetchNseTotalMarket750(): Promise<
  Array<{ symbol: string; name: string; sector: string; isin?: string }>
> {
  try {
    const res = await fetch(NSE_TOTAL_MARKET_CSV_URL, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return [];
    const csv = await res.text();
    const lines = csv
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 500) return [];
    const out: Array<{ symbol: string; name: string; sector: string; isin?: string }> = [];
    for (let i = 1; i < lines.length; i += 1) {
      const [companyName, industry, symbol, series, isin] = parseCsvLine(lines[i]);
      const cleanSym = String(symbol || '')
        .trim()
        .toUpperCase();
      if (!cleanSym) continue;
      if (series && series.toUpperCase() !== 'EQ' && series.toUpperCase() !== 'BE') continue;
      out.push({
        symbol: cleanSym,
        name: String(companyName || cleanSym).trim(),
        sector: String(industry || 'Equities').trim(),
        isin: String(isin || '').trim() || undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

interface BseRawScripRow {
  SCRIP_CD?: string;
  Scrip_Name?: string;
  Issuer_Name?: string;
  scrip_id?: string;
  ISIN_NUMBER?: string;
  INDUSTRY?: string | null;
  Mktcap?: string | number;
  Status?: string;
  Segment?: string;
}

async function fetchBseAllActiveEquities(): Promise<BseRawScripRow[]> {
  try {
    const res = await fetch(BSE_ALL_ACTIVE_URL, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
        Referer: 'https://www.bseindia.com/',
        Origin: 'https://www.bseindia.com',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as unknown;
    return Array.isArray(json) ? (json as BseRawScripRow[]) : [];
  } catch {
    return [];
  }
}

async function refreshAllIndiaStocksDirectory(): Promise<void> {
  const now = Date.now();
  if (directoryLoadedFromFullSource && now - lastRefreshAttemptMs < DISK_TTL_MS) return;
  if (!directoryLoadedFromFullSource && now - lastRefreshAttemptMs < RETRY_COOLDOWN_MS) return;
  if (inflightRefresh) return inflightRefresh;

  lastRefreshAttemptMs = now;

  inflightRefresh = (async () => {
    try {
      const [nse750, bseAll] = await Promise.all([
        fetchNseTotalMarket750(),
        fetchBseAllActiveEquities(),
      ]);

      const brandAliases = getNifty500BrandAliases();
      const nifty500 = getOfficialNifty500Stocks();

      // Master map keyed by ISIN (primary) and normalized symbol (secondary)
      const byIsin = new Map<string, StockDirectoryEntry>();
      const bySym = new Map<string, StockDirectoryEntry>();

      const addOrMergeNse = (row: {
        symbol: string;
        name: string;
        sector: string;
        isin?: string;
      }) => {
        const sym = row.symbol.trim().toUpperCase();
        if (!sym) return;
        const isin = row.isin?.trim().toUpperCase() || undefined;
        const existing = (isin && byIsin.get(isin)) || bySym.get(sym);
        const aliases = brandAliases[sym] ? [...brandAliases[sym]] : [];
        if (existing) {
          existing.exchange = 'NSE';
          existing.symbol = sym;
          if (row.name && row.name.length > existing.name.length) existing.name = row.name;
          if (row.sector && row.sector !== 'Equities' && row.sector !== 'Diversified') {
            existing.sector = row.sector;
          }
          for (const a of aliases) {
            if (!existing.aliases.includes(a)) existing.aliases.push(a);
          }
          if (isin) {
            existing.isin = isin;
            byIsin.set(isin, existing);
          }
          bySym.set(sym, existing);
          return;
        }
        const entry: StockDirectoryEntry = {
          symbol: sym,
          name: row.name || sym,
          sector: row.sector || 'Equities',
          exchange: 'NSE',
          mktCapCr: 0,
          aliases,
          isin,
        };
        if (isin) byIsin.set(isin, entry);
        bySym.set(sym, entry);
      };

      // 1. Seed with Official Nifty 500 + Nifty Total Market 750
      for (const s of nifty500) addOrMergeNse(s);
      for (const s of nse750) addOrMergeNse(s);

      // 2. Merge ALL 5,100+ Active BSE Listed Equities (fills mktCapCr, bseCode, and adds every mid/small/microcap stock!)
      for (const row of bseAll) {
        const bseCode = String(row.SCRIP_CD || '').trim();
        const bseSym = String(row.scrip_id || '')
          .trim()
          .toUpperCase();
        const scripName = String(row.Scrip_Name || row.Issuer_Name || '').trim();
        const issuerName = String(row.Issuer_Name || '').trim();
        const isin = String(row.ISIN_NUMBER || '')
          .trim()
          .toUpperCase();
        const mktCap = Number(row.Mktcap);
        const mktCapCr = Number.isFinite(mktCap) && mktCap > 0 ? Math.round(mktCap * 100) / 100 : 0;

        if (!bseSym && !bseCode) continue;
        const matched = (isin && byIsin.get(isin)) || (bseSym && bySym.get(bseSym));

        if (matched) {
          if (bseCode && /^\d{6}$/.test(bseCode)) matched.bseCode = bseCode;
          if (bseSym && bseSym !== matched.symbol) {
            matched.bseSymbol = bseSym;
            if (!matched.aliases.includes(bseSym)) matched.aliases.push(bseSym);
          }
          if (mktCapCr > matched.mktCapCr) matched.mktCapCr = mktCapCr;
          if (scripName && scripName.toLowerCase() !== matched.name.toLowerCase()) {
            // Keep cleaner full name if needed, add shorter brand name as alias
            if (scripName.length >= 4 && !matched.aliases.includes(scripName)) {
              matched.aliases.push(scripName);
            }
          }
          continue;
        }

        const primarySym = bseSym || bseCode;
        const displayName = scripName || issuerName || primarySym;
        const aliases: string[] = [];
        if (brandAliases[primarySym]) aliases.push(...brandAliases[primarySym]);
        if (
          issuerName &&
          issuerName.toLowerCase() !== displayName.toLowerCase() &&
          issuerName.length >= 4
        ) {
          aliases.push(issuerName);
        }

        const entry: StockDirectoryEntry = {
          symbol: primarySym,
          bseCode: /^\d{6}$/.test(bseCode) ? bseCode : undefined,
          bseSymbol: bseSym || undefined,
          name: displayName,
          sector: String(row.INDUSTRY || '').trim() || 'Equities',
          exchange: 'BSE',
          mktCapCr,
          aliases,
          isin: isin || undefined,
        };
        if (isin) byIsin.set(isin, entry);
        bySym.set(primarySym, entry);
      }

      // Deduplicate final list cleanly
      const uniqueList = Array.from(new Set(bySym.values())).sort(
        (a, b) => b.mktCapCr - a.mktCapCr || a.symbol.localeCompare(b.symbol)
      );

      if (uniqueList.length >= 500) {
        indexedDirectory = buildIndexedEntries(uniqueList);
        directoryLoadedFromFullSource = uniqueList.length >= 1500;

        try {
          const dir = path.dirname(CACHE_FILE_PATH);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          const tmp = `${CACHE_FILE_PATH}.${Date.now()}.tmp`;
          fs.writeFileSync(tmp, JSON.stringify(uniqueList), 'utf-8');
          fs.renameSync(tmp, CACHE_FILE_PATH);
        } catch {
          // Non-fatal disk cache failure
        }
      }
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

/**
 * Ensures the full 5,000+ All-India stock directory is loaded (uses fast disk cache,
 * refreshes live from BSE + NSE if not yet fetched).
 */
export async function ensureAllIndiaStockDirectory(): Promise<void> {
  hydrateSyncFromDiskOrSeed();
  const disk = loadCachedDirectoryFromDisk();
  if (directoryLoadedFromFullSource && disk?.fresh) return;
  if (!directoryLoadedFromFullSource) {
    // Wait up to 4.5s on first-ever cold boot so the very first search already has all 5,100+ stocks
    await Promise.race([
      refreshAllIndiaStocksDirectory(),
      new Promise<void>((resolve) => setTimeout(resolve, 4500)),
    ]);
  } else {
    // Stale disk cache (>24h): refresh silently in background
    void refreshAllIndiaStocksDirectory();
  }
}

export function warmUpAllIndiaStockDirectory(): void {
  hydrateSyncFromDiskOrSeed();
  void refreshAllIndiaStocksDirectory();
}

function scoreEntryAgainstQuery(
  entry: IndexedStockEntry,
  qNorm: string,
  qCompact: string,
  qWords: string[],
  qPhonetic: string
): { score: number; matchType: StockSearchSuggestion['matchType']; matchedVia?: string } | null {
  let bestScore = 0;
  let bestType: StockSearchSuggestion['matchType'] = 'spelling';
  let matchedVia: string | undefined;

  const updateBest = (
    score: number,
    type: StockSearchSuggestion['matchType'],
    via?: string
  ) => {
    if (score > bestScore) {
      bestScore = score;
      bestType = type;
      matchedVia = via;
    }
  };

  // 1. Exact matches (symbol, BSE 6-digit code, BSE scrip_id, alias, full company name)
  if (qCompact === entry.symNorm || (entry.bseCode && qCompact === entry.bseCode)) {
    updateBest(1000, 'exact');
  } else if (entry.bseSymNorm && qCompact === entry.bseSymNorm) {
    updateBest(985, 'exact', entry.stock.bseSymbol);
  } else if (qCompact === entry.nameCompact || qNorm === entry.nameNorm) {
    updateBest(970, 'exact');
  }

  for (const al of entry.aliasNorms) {
    if (qCompact === al.compact || qNorm === al.norm) {
      updateBest(960, 'alias', al.raw);
    }
  }

  // If already an exact match, add market-cap tie-breaker and return immediately
  if (bestScore >= 960) {
    return { score: bestScore + entry.mktCapBoost, matchType: bestType, matchedVia };
  }

  // 2. Prefix matches (symbol, BSE code, alias, company name)
  if (entry.symNorm.startsWith(qCompact)) {
    const closeness = qCompact.length / Math.max(1, entry.symNorm.length);
    updateBest(860 + closeness * 24, 'prefix');
  } else if (entry.bseCode && entry.bseCode.startsWith(qCompact) && /^\d+$/.test(qCompact)) {
    updateBest(850, 'prefix', `BSE ${entry.bseCode}`);
  } else if (entry.bseSymNorm && entry.bseSymNorm.startsWith(qCompact)) {
    updateBest(840, 'prefix', entry.stock.bseSymbol);
  }

  const firstWordLen = entry.nameWords[0]?.length ?? 0;
  const compactSpillsByOneChar =
    firstWordLen >= 3 && qCompact.length === firstWordLen + 1 && !entry.nameNorm.startsWith(qNorm);

  if (entry.nameNorm.startsWith(qNorm) || (!compactSpillsByOneChar && entry.nameCompact.startsWith(qCompact))) {
    const closeness = qCompact.length / Math.max(1, entry.nameCompact.length);
    updateBest(825 + closeness * 55, 'prefix');
  }

  for (const al of entry.aliasNorms) {
    const alFirstWordLen = al.norm.split(' ')[0]?.length ?? 0;
    const alCompactSpillsByOne =
      alFirstWordLen >= 3 && qCompact.length === alFirstWordLen + 1 && !al.norm.startsWith(qNorm);
    if (al.norm.startsWith(qNorm) || (!alCompactSpillsByOne && al.compact.startsWith(qCompact))) {
      const closeness = qCompact.length / Math.max(1, al.compact.length);
      updateBest(820 + closeness * 55, 'alias', al.raw);
    }
  }

  // Word-prefix match in company name (e.g. "steel" -> Tata Steel, "motors" -> Tata Motors)
  if (qWords.length === 1 && qCompact.length >= 3) {
    for (let wi = 0; wi < entry.nameWords.length; wi += 1) {
      const w = entry.nameWords[wi];
      if (w === qCompact) {
        updateBest(wi === 0 ? 830 : 770, 'contains');
      } else if (w.startsWith(qCompact)) {
        updateBest(wi === 0 ? 805 : 735, 'prefix');
      }
    }
  }

  // 3. Substring contains match
  if (qCompact.length >= 3) {
    if (entry.symNorm.includes(qCompact)) {
      updateBest(745, 'contains');
    } else if (entry.nameNorm.includes(qNorm) || entry.nameCompact.includes(qCompact)) {
      updateBest(720, 'contains');
    } else {
      for (const al of entry.aliasNorms) {
        if (al.norm.includes(qNorm) || al.compact.includes(qCompact)) {
          updateBest(715, 'alias', al.raw);
        }
      }
    }
  }

  // 4. Multi-word fuzzy match (e.g. "tata stel", "hdfc bnk", "prozon realty", "asian pant")
  if (qWords.length >= 2) {
    let matchedWords = 0;
    let totalWordQuality = 0;
    let hadSpellingFix = false;

    const targetPool = [
      entry.symNorm,
      ...entry.nameWords,
      ...entry.aliasNorms.flatMap((a) => a.norm.split(' ').filter(Boolean)),
    ];

    for (const qw of qWords) {
      let bestWordScore = 0;
      let wordFixed = false;
      const qwPhon = phoneticFold(qw);
      const maxD = allowedEditDistance(qw.length);

      for (const tw of targetPool) {
        if (!tw) continue;
        if (tw === qw) {
          bestWordScore = 1.0;
          wordFixed = false;
          break;
        }
        if (tw.startsWith(qw) && qw.length >= 2) {
          if (0.9 > bestWordScore) {
            bestWordScore = 0.9;
            wordFixed = false;
          }
          continue;
        }
        if (maxD > 0) {
          const d = damerauLevenshtein(qw, tw, maxD);
          if (d <= maxD) {
            const sim = 1 - d / Math.max(qw.length, tw.length);
            const s = 0.65 + sim * 0.25;
            if (s > bestWordScore) {
              bestWordScore = s;
              wordFixed = true;
            }
          } else if (qwPhon.length >= 3 && phoneticFold(tw) === qwPhon) {
            if (0.82 > bestWordScore) {
              bestWordScore = 0.82;
              wordFixed = true;
            }
          } else if (qw.length >= 3 && orderedSubsequenceRatio(qw, tw) >= 0.72) {
            if (0.76 > bestWordScore) {
              bestWordScore = 0.76;
              wordFixed = true;
            }
          }
        }
      }

      if (bestWordScore > 0) {
        matchedWords += 1;
        totalWordQuality += bestWordScore;
        if (wordFixed) hadSpellingFix = true;
      }
    }

    if (matchedWords === qWords.length) {
      const avgQuality = totalWordQuality / qWords.length;
      const multiScore = (hadSpellingFix ? 645 : 785) + avgQuality * 85;
      updateBest(multiScore, hadSpellingFix ? 'spelling' : 'contains');
    } else if (matchedWords >= qWords.length - 1 && qWords.length >= 3) {
      const avgQuality = totalWordQuality / qWords.length;
      updateBest(540 + avgQuality * 80, 'spelling');
    }
  }

  // 5. True Spelling Correction (Damerau-Levenshtein + Phonetic + Subsequence on symbol, aliases & words)
  if (qCompact.length >= 3 && bestScore < 760) {
    const maxD = allowedEditDistance(qCompact.length);

    // 5a. Against primary trading symbol (e.g. REILANCE -> RELIANCE, TATASTEL -> TATASTEEL, HDFCBNK -> HDFCBANK)
    if (maxD > 0) {
      const dSym = damerauLevenshtein(qCompact, entry.symNorm, maxD);
      if (dSym <= maxD) {
        const sim = 1 - dSym / Math.max(qCompact.length, entry.symNorm.length);
        // Penalize distance 2 on very short tickers so "ABC" doesn't match random 4-letter tickers
        if (sim >= 0.58) {
          const sameFirstBonus = qCompact[0] === entry.symNorm[0] ? 28 : 0;
          updateBest(560 + sim * 165 + sameFirstBonus, 'spelling');
        }
      }
      // Also check prefix of longer symbol (e.g. "RELIANC" or "BAJFINAN" -> "BAJFINANCE")
      if (entry.symNorm.length > qCompact.length && qCompact.length >= 4) {
        const symSlice = entry.symNorm.slice(0, qCompact.length);
        const dSlice = damerauLevenshtein(qCompact, symSlice, Math.min(2, maxD));
        if (dSlice <= Math.min(2, maxD)) {
          const sim = 1 - dSlice / qCompact.length;
          if (sim >= 0.65) {
            const sameFirstBonus = qCompact[0] === entry.symNorm[0] ? 20 : 0;
            updateBest(520 + sim * 145 + sameFirstBonus, 'spelling');
          }
        }
      }
    }

    // 5b. Phonetic match on symbol (e.g. SUJLON -> SUZLON, INFOSIS -> INFY via alias, RELIANSE -> RELIANCE)
    if (qPhonetic.length >= 3) {
      if (entry.symPhonetic === qPhonetic) {
        updateBest(705, 'spelling');
      } else if (
        entry.symPhonetic.startsWith(qPhonetic) &&
        qPhonetic.length >= 4 &&
        qPhonetic.length / Math.max(1, entry.symPhonetic.length) >= 0.6
      ) {
        updateBest(635, 'spelling');
      } else if (qPhonetic.length >= 4) {
        const dp = damerauLevenshtein(qPhonetic, entry.symPhonetic, 1);
        if (dp === 1 && qPhonetic[0] === entry.symPhonetic[0]) {
          updateBest(615, 'spelling');
        }
      }
    }

    // 5c. Against brand aliases (e.g. ZOMTO -> Zomato/ETERNAL, INFOSSIS -> Infosys/INFY, MAHENDRA -> M&M)
    for (const al of entry.aliasNorms) {
      if (maxD > 0) {
        const dAl = damerauLevenshtein(qCompact, al.compact, maxD);
        if (dAl <= maxD) {
          const sim = 1 - dAl / Math.max(qCompact.length, al.compact.length);
          if (sim >= 0.6) {
            const sameFirstBonus = qCompact[0] === al.compact[0] ? 24 : 0;
            updateBest(555 + sim * 160 + sameFirstBonus, 'spelling', al.raw);
          }
        }
      }
      if (qPhonetic.length >= 3 && al.phonetic === qPhonetic) {
        updateBest(695, 'spelling', al.raw);
      } else if (
        qPhonetic.length >= 4 &&
        al.phonetic.length >= 4 &&
        damerauLevenshtein(qPhonetic, al.phonetic, 1) === 1 &&
        qPhonetic[0] === al.phonetic[0]
      ) {
        updateBest(610, 'spelling', al.raw);
      }
    }

    // 5d. Against primary company name words (e.g. "PROZON" -> Prozone Realty, "ALLDIG" -> Alldigi Tech, "MARUTII" -> Maruti Suzuki)
    for (let wi = 0; wi < entry.nameWords.length; wi += 1) {
      const w = entry.nameWords[wi];
      if (w.length < 3) continue;
      const wordMaxD = allowedEditDistance(Math.min(qCompact.length, w.length));
      if (wordMaxD > 0) {
        const dw = damerauLevenshtein(qCompact, w, wordMaxD);
        if (dw <= wordMaxD) {
          const sim = 1 - dw / Math.max(qCompact.length, w.length);
          if (sim >= 0.62) {
            const firstWordBonus = wi === 0 ? 32 : 0;
            const sameFirstBonus = qCompact[0] === w[0] ? 20 : 0;
            updateBest(530 + sim * 145 + firstWordBonus + sameFirstBonus, 'spelling');
          }
        }
      }
      const wPhon = phoneticFold(w);
      if (qPhonetic.length >= 4 && wPhon === qPhonetic) {
        updateBest(wi === 0 ? 675 : 620, 'spelling');
      }
    }

    // 5e. Against compact full company name (e.g. "TATASTEEL" typed as "TATASTEL" or "HDFCBANK" as "HDFCBNK")
    if (qCompact.length >= 5) {
      const compactPrefix = entry.nameCompact.slice(0, Math.min(entry.nameCompact.length, qCompact.length + 2));
      const dComp = damerauLevenshtein(qCompact, compactPrefix, Math.min(2, maxD));
      if (dComp <= Math.min(2, maxD)) {
        const sim = 1 - dComp / Math.max(qCompact.length, compactPrefix.length);
        if (sim >= 0.68 && qCompact[0] === compactPrefix[0]) {
          updateBest(545 + sim * 140, 'spelling');
        }
      }
    }

    // 5f. Ordered subsequence for compressed typing (e.g. "HDCBNK" -> HDFCBANK, "RLNC" -> RELIANCE)
    const subSym = orderedSubsequenceRatio(qCompact, entry.symNorm);
    if (subSym >= 0.68 && qCompact[0] === entry.symNorm[0]) {
      updateBest(520 + subSym * 135, 'spelling');
    }
  }

  if (bestScore < 500) return null;

  return {
    score: bestScore + entry.mktCapBoost,
    matchType: bestType,
    matchedVia,
  };
}

/**
 * Searches the full 5,100+ NSE & BSE Indian equity master with instant spelling correction.
 */
export async function searchIndiaStocksWithSpellCheck(
  rawQuery: string,
  limit = 8
): Promise<StockSearchResponse> {
  await ensureAllIndiaStockDirectory();
  const query = String(rawQuery || '').trim();
  const totalUniverseCount = indexedDirectory.length;

  if (query.length < 1) {
    return { query, totalUniverseCount, didYouMean: null, suggestions: [] };
  }

  const qNorm = normalizeText(query);
  const qCompact = normalizeCompact(query);
  const qWords = qNorm.split(' ').filter((w) => w.length >= 2);
  const qPhonetic = phoneticFold(qCompact);

  if (!qCompact) {
    return { query, totalUniverseCount, didYouMean: null, suggestions: [] };
  }

  const scored: StockSearchSuggestion[] = [];
  for (let i = 0; i < indexedDirectory.length; i += 1) {
    const entry = indexedDirectory[i];
    const hit = scoreEntryAgainstQuery(entry, qNorm, qCompact, qWords, qPhonetic);
    if (!hit) continue;
    scored.push({
      symbol: entry.stock.symbol,
      bseCode: entry.stock.bseCode,
      name: entry.stock.name,
      sector: entry.stock.sector,
      exchange: entry.stock.exchange,
      mktCapCr: entry.stock.mktCapCr,
      matchType: hit.matchType,
      matchedVia: hit.matchedVia,
      score: Math.round(hit.score * 10) / 10,
    });
  }

  scored.sort(
    (a, b) => b.score - a.score || b.mktCapCr - a.mktCapCr || a.symbol.localeCompare(b.symbol)
  );

  const clampedLimit = Math.max(1, Math.min(20, limit));
  const suggestions = scored.slice(0, clampedLimit);

  // Trigger a clear "Did you mean ...?" banner when the user typed a misspelling (no exact/prefix hit)
  const top = suggestions[0] || null;
  const hasExactOrPrefix = suggestions.some(
    (s) => s.matchType === 'exact' || s.matchType === 'prefix' || s.matchType === 'alias'
  );
  const didYouMean =
    top && !hasExactOrPrefix && top.matchType === 'spelling' && top.score >= 580 ? top : null;

  return {
    query,
    totalUniverseCount,
    didYouMean,
    suggestions,
  };
}

/**
 * High-confidence spelling auto-corrector used when the user directly submits a query
 * (e.g. presses Enter with "relaince" or "tatastel" or "hdfcbnk") in HD Check.
 */
export async function findBestStockSpellingMatch(
  rawQuery: string
): Promise<StockSearchSuggestion | null> {
  const result = await searchIndiaStocksWithSpellCheck(rawQuery, 3);
  const top = result.suggestions[0];
  if (!top) return null;
  if (
    top.matchType === 'exact' ||
    top.matchType === 'alias' ||
    (top.matchType === 'prefix' && top.score >= 830) ||
    (top.matchType === 'spelling' && top.score >= 620) ||
    (top.matchType === 'contains' && top.score >= 760)
  ) {
    return top;
  }
  return null;
}
