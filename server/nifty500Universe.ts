import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface OfficialNifty500Stock {
  symbol: string;
  name: string;
  sector: string;
  isin?: string;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BUNDLED_NIFTY500_PATH = path.resolve(__dirname, 'data', 'nifty500-official.json');
const LIVE_CACHE_PATH = path.resolve(__dirname, '..', 'data', 'nifty500-live-cache.json');
const NSE_NIFTY500_CSV_URL = 'https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv';
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // Refresh official NSE list weekly

let cachedList: OfficialNifty500Stock[] | null = null;
let cachedSymbolMap: Map<string, OfficialNifty500Stock> | null = null;
let cachedMatcherEntries: Array<{
  stock: OfficialNifty500Stock;
  exactUpperTicker: RegExp | null;
  phrasePatterns: RegExp[];
}> | null = null;
let lastRefreshAttemptMs = 0;

function normalizeSym(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

// Common English words that happen to be NSE tickers — never match these as bare tickers
// unless the company's full/brand name appears in the headline.
const AMBIGUOUS_ENGLISH_TICKERS = new Set<string>([
  'OIL',
  'IDEA',
  'FACT',
  'STAR',
  'CLEAN',
  'METRO',
  'ROUTE',
  'CAMPUS',
  'RAINBOW',
  'SIGNATURE',
  'AMBER',
  'DOMS',
  'JUSTDIAL',
  'WESTLIFE',
  'RAYMOND',
  'TRIDENT',
  'PRESTIGE',
  'SOBHA',
  'PHOENIXLTD',
  'CONCOR',
  'GRAPHITE',
  'PRAJIND',
  'ATUL',
  'FINEORG',
  'SONACOMS',
  'NETWORK18',
  'NH',
  'ITI',
  'HEG',
  'UPL',
  'SRF',
  'PIIND',
  'APL',
  'ABB',
  'ACC',
  'BEL',
  'HAL',
  'LT',
  'M&M',
  'SBI',
  'PNB',
  'IOB',
  'UCOBANK',
  'YESBANK',
  'RBLBANK',
  'IDBI',
  'HUDCO',
  'NBCC',
  'NLCINDIA',
  'NMDC',
  'SAIL',
  'BHEL',
  'GAIL',
  'IOC',
  'BPCL',
  'ONGC',
  'NTPC',
  'NHPC',
  'SJVN',
  'IREDA',
  'IRFC',
  'IRCTC',
  'RVNL',
  'MRPL',
  'GSPL',
  'IGL',
  'MGL',
  'PETRONET',
  'CESC',
  'KEC',
  'KEI',
  'KIMS',
  'BSE',
  'MCX',
  'CDSL',
  'CAMS',
  'NUVAMA',
  'ANGELONE',
]);

// High-precision ticker whitelist: 2-4 char uppercase tickers that are unambiguous in Indian financial headlines
const SAFE_SHORT_UPPER_TICKERS = new Set<string>([
  'TCS',
  'INFY',
  'SBIN',
  'HDFC',
  'ICICI',
  'AXIS',
  'LT',
  'L&T',
  'M&M',
  'HAL',
  'BEL',
  'BHEL',
  'NTPC',
  'ONGC',
  'BPCL',
  'GAIL',
  'SAIL',
  'NMDC',
  'DLF',
  'BSE',
  'CDSL',
  'MCX',
  'CAMS',
  'RVNL',
  'IRFC',
  'NBCC',
  'NHPC',
  'SJVN',
  'PNB',
  'IDBI',
  'UPL',
  'SRF',
  'ABB',
  'ACC',
  'IGL',
  'MGL',
  'KEC',
  'KEI',
  'GRSE',
  'BDL',
  'HFCL',
  'MRPL',
  'CESC',
  'HEG',
  'KIMS',
  'IOC',
  'ITC',
]);

// Brand aliases commonly used in NSE/BSE press releases & financial news headlines
const BRAND_ALIASES: Record<string, string[]> = {
  ETERNAL: ['Eternal', 'Zomato'],
  LT: ['Larsen & Toubro', 'Larsen and Toubro', 'L&T'],
  'M&M': ['Mahindra & Mahindra', 'Mahindra and Mahindra'],
  SBIN: ['State Bank of India', 'SBI'],
  HDFCBANK: ['HDFC Bank'],
  ICICIBANK: ['ICICI Bank'],
  KOTAKBANK: ['Kotak Mahindra Bank', 'Kotak Bank'],
  AXISBANK: ['Axis Bank'],
  INDUSINDBK: ['IndusInd Bank'],
  BANKBARODA: ['Bank of Baroda'],
  CANBK: ['Canara Bank'],
  PNB: ['Punjab National Bank'],
  UNIONBANK: ['Union Bank of India'],
  INDIANB: ['Indian Bank'],
  FEDERALBNK: ['Federal Bank'],
  IDFCFIRSTB: ['IDFC First Bank'],
  AUBANK: ['AU Small Finance Bank'],
  BAJFINANCE: ['Bajaj Finance'],
  BAJAJFINSV: ['Bajaj Finserv'],
  JIOFIN: ['Jio Financial'],
  SHRIRAMFIN: ['Shriram Finance'],
  CHOLAFIN: ['Cholamandalam Investment', 'Chola Finance'],
  MUTHOOTFIN: ['Muthoot Finance'],
  RELIANCE: ['Reliance Industries'],
  BHARTIARTL: ['Bharti Airtel', 'Airtel'],
  TCS: ['Tata Consultancy Services'],
  INFY: ['Infosys'],
  HCLTECH: ['HCL Technologies', 'HCL Tech'],
  TECHM: ['Tech Mahindra'],
  LTIM: ['LTIMindtree'],
  SUNPHARMA: ['Sun Pharma', 'Sun Pharmaceutical'],
  DRREDDY: ["Dr Reddy's", 'Dr Reddys', 'Dr. Reddy'],
  DIVISLAB: ["Divi's Lab", 'Divis Lab'],
  AUROPHARMA: ['Aurobindo Pharma'],
  TORNTPHARM: ['Torrent Pharma'],
  ZYDUSLIFE: ['Zydus Lifesciences', 'Zydus Life'],
  MAXHEALTH: ['Max Healthcare'],
  APOLLOHOSP: ['Apollo Hospitals'],
  ULTRACEMCO: ['UltraTech Cement', 'UltraTech'],
  AMBUJACEM: ['Ambuja Cements', 'Ambuja Cement'],
  SHREECEM: ['Shree Cement'],
  GRASIM: ['Grasim Industries'],
  MARUTI: ['Maruti Suzuki'],
  'BAJAJ-AUTO': ['Bajaj Auto'],
  TVSMOTOR: ['TVS Motor'],
  EICHERMOT: ['Eicher Motors', 'Royal Enfield'],
  HEROMOTOCO: ['Hero MotoCorp'],
  HYUNDAI: ['Hyundai Motor India'],
  TMPV: ['Tata Motors'],
  MOTHERSON: ['Samvardhana Motherson'],
  INDIGO: ['InterGlobe Aviation', 'IndiGo'],
  DMART: ['Avenue Supermarts', 'DMart', 'D-Mart'],
  TRENT: ['Trent Ltd', 'Zudio'],
  TITAN: ['Titan Company'],
  DIXON: ['Dixon Technologies', 'Dixon Tech'],
  POLYCAB: ['Polycab India', 'Polycab'],
  CUMMINSIND: ['Cummins India'],
  CGPOWER: ['CG Power'],
  SOLARINDS: ['Solar Industries'],
  HAL: ['Hindustan Aeronautics'],
  BEL: ['Bharat Electronics'],
  BDL: ['Bharat Dynamics'],
  MAZDOCK: ['Mazagon Dock'],
  COCHINSHIP: ['Cochin Shipyard'],
  GRSE: ['Garden Reach Shipbuilders', 'Garden Reach'],
  RVNL: ['Rail Vikas Nigam'],
  IRCTC: ['IRCTC'],
  IRFC: ['Indian Railway Finance'],
  TITAGARH: ['Titagarh Rail'],
  SUZLON: ['Suzlon Energy', 'Suzlon'],
  IREDA: ['IREDA'],
  WAAREEENER: ['Waaree Energies'],
  PREMIERENE: ['Premier Energies'],
  ADANIENT: ['Adani Enterprises'],
  ADANIPORTS: ['Adani Ports'],
  ADANIPOWER: ['Adani Power'],
  ADANIGREEN: ['Adani Green', 'Adani Green Energy'],
  ADANIENSOL: ['Adani Energy Solutions'],
  ATGL: ['Adani Total Gas'],
  TATASTEEL: ['Tata Steel'],
  JSWSTEEL: ['JSW Steel'],
  HINDALCO: ['Hindalco Industries', 'Hindalco'],
  VEDL: ['Vedanta'],
  HINDZINC: ['Hindustan Zinc'],
  COALINDIA: ['Coal India'],
  POWERGRID: ['Power Grid', 'PowerGrid', 'PGCIL'],
  TATAPOWER: ['Tata Power'],
  JSWENERGY: ['JSW Energy'],
  TORNTPOWER: ['Torrent Power'],
  HINDUNILVR: ['Hindustan Unilever', 'HUL'],
  NESTLEIND: ['Nestle India'],
  BRITANNIA: ['Britannia Industries', 'Britannia'],
  TATACONSUM: ['Tata Consumer', 'Tata Consumer Products'],
  GODREJCP: ['Godrej Consumer'],
  VBL: ['Varun Beverages'],
  UNITDSPR: ['United Spirits'],
  INDHOTEL: ['Indian Hotels', 'Taj Hotels'],
  IDEA: ['Vodafone Idea'],
  OIL: ['Oil India'],
  HINDPETRO: ['Hindustan Petroleum', 'HPCL'],
  PAYTM: ['One97 Communications', 'Paytm'],
  POLICYBZR: ['PB Fintech', 'Policybazaar'],
  NYKAA: ['FSN E-Commerce', 'Nykaa'],
  SWIGGY: ['Swiggy'],
  KAYNES: ['Kaynes Technology', 'Kaynes Tech'],
  PERSISTENT: ['Persistent Systems'],
  COFORGE: ['Coforge'],
  KPITTECH: ['KPIT Technologies', 'KPIT Tech'],
  TATAELXSI: ['Tata Elxsi'],
  MPHASIS: ['Mphasis'],
  OFSS: ['Oracle Financial Services', 'OFSS'],
  ASIANPAINT: ['Asian Paints'],
  PIDILITIND: ['Pidilite Industries', 'Pidilite'],
  HAVELLS: ['Havells India', 'Havells'],
  VOLTAS: ['Voltas'],
  BLUESTARCO: ['Blue Star'],
  AMBER: ['Amber Enterprises'],
  STARHEALTH: ['Star Health'],
  CLEAN: ['Clean Science'],
  METROBRAND: ['Metro Brands'],
  KALYANKJIL: ['Kalyan Jewellers'],
  GODREJPROP: ['Godrej Properties'],
  OBEROIRLTY: ['Oberoi Realty'],
  PHOENIXLTD: ['Phoenix Mills'],
  PRESTIGE: ['Prestige Estates', 'Prestige Group'],
  LODHA: ['Macrotech Developers', 'Lodha'],
  SBILIFE: ['SBI Life'],
  HDFCLIFE: ['HDFC Life'],
  ICICIGI: ['ICICI Lombard'],
  ICICIPRULI: ['ICICI Prudential'],
  LICI: ['Life Insurance Corporation', 'LIC'],
  BAJAJHFL: ['Bajaj Housing Finance'],
  NTPCGREEN: ['NTPC Green'],
  ASTERDM: ['Aster DM Healthcare', 'Aster DM', 'Aster'],
  APLAPOLLO: ['APL Apollo Tubes', 'APL Apollo'],
  FORTIS: ['Fortis Healthcare'],
  ENDURANCE: ['Endurance Technologies'],
  PPLPHARMA: ['Piramal Pharma'],
  WOCKPHARMA: ['Wockhardt'],
  ACMESOLAR: ['ACME Solar'],
  BIOCON: ['Biocon'],
  CIPLA: ['Cipla'],
  LUPIN: ['Lupin'],
  GLENMARK: ['Glenmark Pharma', 'Glenmark'],
  ALKEM: ['Alkem Labs', 'Alkem Laboratories'],
  LAURUSLABS: ['Laurus Labs'],
  GRANULES: ['Granules India'],
  NATCOPHARM: ['Natco Pharma'],
  MANKIND: ['Mankind Pharma'],
  SYNGENE: ['Syngene International', 'Syngene'],
  KIMS: ['Krishna Institute of Medical Sciences', 'KIMS Hospitals'],
  MEDANTA: ['Global Health', 'Medanta'],
  LALPATHLAB: ['Dr Lal PathLabs'],
  JINDALSTEL: ['Jindal Steel'],
  SAIL: ['Steel Authority of India'],
  INOXWIND: ['Inox Wind'],
  SIEMENS: ['Siemens India', 'Siemens'],
  BHARATFORG: ['Bharat Forge'],
  ASHOKLEY: ['Ashok Leyland'],
  SONACOMS: ['Sona BLW', 'Sona Comstar'],
  WIPRO: ['Wipro'],
  BERGEPAINT: ['Berger Paints'],
  DABUR: ['Dabur India', 'Dabur'],
  MARICO: ['Marico'],
  COLPAL: ['Colgate-Palmolive', 'Colgate India'],
  UBL: ['United Breweries'],
  RADICO: ['Radico Khaitan'],
  ANGELONE: ['Angel One'],
  KFINTECH: ['KFin Technologies', 'KFin Tech'],
  MANAPPURAM: ['Manappuram Finance'],
  PFC: ['Power Finance Corp', 'Power Finance Corporation'],
  RECLTD: ['REC Ltd', 'Rural Electrification'],
  HUDCO: ['HUDCO'],
  DATAPATTNS: ['Data Patterns'],
  CONCOR: ['Container Corporation', 'CONCOR'],
  GMRAIRPORT: ['GMR Airports'],
  CHALET: ['Chalet Hotels'],
  LEMONTREE: ['Lemon Tree Hotels'],
  JUBLFOOD: ['Jubilant FoodWorks'],
  DEVYANI: ['Devyani International'],
  PAGEIND: ['Page Industries'],
  ABFRL: ['Aditya Birla Fashion'],
  MANYAVAR: ['Vedant Fashions', 'Manyavar'],
  BATAINDIA: ['Bata India'],
  DELHIVERY: ['Delhivery'],
  JSWINFRA: ['JSW Infrastructure'],
  NLCINDIA: ['NLC India'],
  IEX: ['Indian Energy Exchange', 'IEX'],
  PETRONET: ['Petronet LNG'],
  GUJGASLTD: ['Gujarat Gas'],
  GSPL: ['Gujarat State Petronet'],
  CHENNPETRO: ['Chennai Petroleum'],
  CASTROLIND: ['Castrol India'],
  TATATECH: ['Tata Technologies'],
  TATACOMM: ['Tata Communications'],
  TEJASNET: ['Tejas Networks'],
  INDUSTOWER: ['Indus Towers'],
  NAUKRI: ['Info Edge', 'Naukri'],
  INDIAMART: ['IndiaMART'],
  CYIENT: ['Cyient'],
  LTTS: ['L&T Technology Services', 'LTTS'],
  EXIDEIND: ['Exide Industries', 'Exide'],
  APOLLOTYRE: ['Apollo Tyres'],
  BALKRISIND: ['Balkrishna Industries'],
  CEATLTD: ['CEAT'],
  BOSCHLTD: ['Bosch India'],
  UNOMINDA: ['Uno Minda'],
  TIINDIA: ['Tube Investments'],
  ESCORTS: ['Escorts Kubota'],
  OLECTRA: ['Olectra Greentech'],
  KPIL: ['Kalpataru Projects'],
  NCC: ['NCC Ltd'],
  IRB: ['IRB Infrastructure'],
  ENGINERSIN: ['Engineers India'],
  THERMAX: ['Thermax'],
  TRITURBINE: ['Triveni Turbine'],
  APARINDS: ['Apar Industries'],
  POWERINDIA: ['Hitachi Energy India', 'Hitachi Energy'],
  NATIONALUM: ['NALCO', 'National Aluminium'],
  HINDCOPPER: ['Hindustan Copper'],
  JSL: ['Jindal Stainless'],
  WELCORP: ['Welspun Corp'],
  DALBHARAT: ['Dalmia Bharat'],
  RAMCOCEM: ['Ramco Cements'],
  JKCEMENT: ['JK Cement'],
  BRIGADE: ['Brigade Enterprises'],
  SOBHA: ['Sobha Ltd'],
  NUVAMA: ['Nuvama Wealth', 'Nuvama'],
  MOTILALOFS: ['Motilal Oswal'],
  HDFCAMC: ['HDFC AMC'],
  UTIAMC: ['UTI AMC'],
  PNBHOUSING: ['PNB Housing Finance'],
  LICHSGFIN: ['LIC Housing Finance'],
  CANFINHOME: ['Can Fin Homes'],
  LTF: ['L&T Finance'],
  POONAWALLA: ['Poonawalla Fincorp'],
  ABCAPITAL: ['Aditya Birla Capital'],
  RBLBANK: ['RBL Bank'],
  BANDHANBNK: ['Bandhan Bank'],
  YESBANK: ['Yes Bank'],
  BANKINDIA: ['Bank of India'],
  MAHABANK: ['Bank of Maharashtra'],
  CENTRALBK: ['Central Bank of India'],
  IOB: ['Indian Overseas Bank'],
  UCOBANK: ['UCO Bank'],
  AIAENG: ['AIA Engineering'],
  CUPID: ['Cupid Ltd'],
  PINELABS: ['Pine Labs'],
};

function cleanCompanyBaseName(rawName: string): string {
  return rawName
    .replace(/\b(Limited|Ltd\.?|India|Industries|Enterprises|Holdings|Corporation|Corp\.?|Company|Co\.?|Private|Pvt\.?)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildMatcherIndex(list: OfficialNifty500Stock[]) {
  return list.map((stock) => {
    const sym = stock.symbol;
    const isSafeTicker =
      SAFE_SHORT_UPPER_TICKERS.has(sym) ||
      (sym.length >= 5 && !AMBIGUOUS_ENGLISH_TICKERS.has(sym) && /^[A-Z0-9&-]+$/.test(sym));

    const exactUpperTicker = isSafeTicker
      ? new RegExp(`(?<![A-Z0-9&-])${escapeRegExp(sym)}(?![A-Z0-9&-])`)
      : null;

    const phrases = new Set<string>();
    const fullClean = stock.name.replace(/\s+Ltd\.?$/i, '').trim();
    if (fullClean.length >= 5) {
      phrases.add(fullClean);
    }
    const baseClean = cleanCompanyBaseName(stock.name);
    if (baseClean.length >= 6 && baseClean.split(' ').length >= 2) {
      phrases.add(baseClean);
    }
    const aliases = BRAND_ALIASES[sym] || [];
    for (const a of aliases) {
      if (a.trim().length >= 3) {
        phrases.add(a.trim());
      }
    }

    const phraseList = Array.from(phrases).sort((a, b) => b.length - a.length);
    const phrasePatterns = phraseList.map(
      (p) => new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(p)}(?![A-Za-z0-9])`, 'i')
    );

    return {
      stock,
      exactUpperTicker,
      phrasePatterns,
      maxPhraseLen: phraseList[0]?.length ?? sym.length,
    };
  }).sort((a, b) => b.maxPhraseLen - a.maxPhraseLen);
}

function loadListFromJsonFile(filePath: string): OfficialNifty500Stock[] | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
    if (!Array.isArray(parsed) || parsed.length < 400) return null;
    const seen = new Set<string>();
    const valid: OfficialNifty500Stock[] = [];
    for (const row of parsed) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const sym = normalizeSym(String(r.symbol || ''));
      if (!sym || seen.has(sym)) continue;
      seen.add(sym);
      valid.push({
        symbol: sym,
        name: String(r.name || sym).trim(),
        sector: String(r.sector || 'Diversified').trim(),
        isin: typeof r.isin === 'string' && r.isin.trim() ? r.isin.trim() : undefined,
      });
    }
    return valid.length >= 400 ? valid : null;
  } catch {
    return null;
  }
}

function hydrateCache(): OfficialNifty500Stock[] {
  if (cachedList) return cachedList;

  // Prefer fresh live cache if younger than 7 days, otherwise use bundled official snapshot
  let loaded: OfficialNifty500Stock[] | null = null;
  try {
    if (fs.existsSync(LIVE_CACHE_PATH)) {
      const stat = fs.statSync(LIVE_CACHE_PATH);
      if (Date.now() - stat.mtimeMs < REFRESH_TTL_MS * 4) {
        loaded = loadListFromJsonFile(LIVE_CACHE_PATH);
      }
    }
  } catch {
    // Ignore fs stat errors
  }

  if (!loaded) {
    loaded = loadListFromJsonFile(BUNDLED_NIFTY500_PATH) || [];
  }

  cachedList = loaded;
  cachedSymbolMap = new Map(loaded.map((s) => [s.symbol, s]));
  cachedMatcherEntries = buildMatcherIndex(loaded);
  return cachedList;
}

/**
 * Returns the full official NSE Nifty 500 constituent list (~497-500 active EQ stocks).
 */
export function getOfficialNifty500Stocks(): OfficialNifty500Stock[] {
  return hydrateCache();
}

export function getOfficialNifty500Map(): ReadonlyMap<string, OfficialNifty500Stock> {
  hydrateCache();
  return cachedSymbolMap!;
}

export function isOfficialNifty500Symbol(symbol: string): boolean {
  const sym = normalizeSym(symbol);
  if (!sym) return false;
  return getOfficialNifty500Map().has(sym);
}

export function getNifty500BrandAliases(): Readonly<Record<string, string[]>> {
  return BRAND_ALIASES;
}

/**
 * Background weekly refresh from official NSE Indices CSV (niftyindices.com).
 * Safe no-op if offline or rate-limited; never clears the bundled official Nifty 500 snapshot.
 */
export async function maybeRefreshOfficialNifty500InBackground(): Promise<void> {
  const now = Date.now();
  if (now - lastRefreshAttemptMs < 6 * 60 * 60 * 1000) return; // At most once per 6h attempt
  lastRefreshAttemptMs = now;

  try {
    if (fs.existsSync(LIVE_CACHE_PATH)) {
      const stat = fs.statSync(LIVE_CACHE_PATH);
      if (now - stat.mtimeMs < REFRESH_TTL_MS) return;
    }
  } catch {
    // Continue to refresh
  }

  try {
    const res = await fetch(NSE_NIFTY500_CSV_URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return;
    const csv = await res.text();
    const lines = csv
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 450) return;

    const next: OfficialNifty500Stock[] = [];
    const seen = new Set<string>();
    for (let i = 1; i < lines.length; i += 1) {
      const [companyName, industry, symbol, series, isin] = parseCsvLine(lines[i]);
      const cleanSym = normalizeSym(symbol || '');
      if (!cleanSym || seen.has(cleanSym)) continue;
      if (series && series.toUpperCase() !== 'EQ' && series.toUpperCase() !== 'BE') continue;
      seen.add(cleanSym);
      next.push({
        symbol: cleanSym,
        name: String(companyName || cleanSym).trim(),
        sector: String(industry || 'Diversified').trim(),
        isin: String(isin || '').trim() || undefined,
      });
    }
    if (next.length < 450) return;

    const dir = path.dirname(LIVE_CACHE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${LIVE_CACHE_PATH}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
    fs.renameSync(tmp, LIVE_CACHE_PATH);

    cachedList = next;
    cachedSymbolMap = new Map(next.map((s) => [s.symbol, s]));
    cachedMatcherEntries = buildMatcherIndex(next);
  } catch {
    // Non-fatal: bundled official Nifty 500 snapshot stays active
  }
}

/**
 * Matches an Indian financial news headline against ALL official Nifty 500 constituents
 * using high-precision ticker & brand-name word-boundary rules.
 */
export function matchNifty500StocksInHeadline(
  headline: string,
  maxMatches = 3
): OfficialNifty500Stock[] {
  const text = String(headline || '').trim();
  if (text.length < 6) return [];
  hydrateCache();
  const entries = cachedMatcherEntries || [];
  const matches: OfficialNifty500Stock[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    if (seen.has(entry.stock.symbol)) continue;
    let matched = false;
    if (entry.exactUpperTicker && entry.exactUpperTicker.test(text)) {
      matched = true;
    } else {
      for (const rx of entry.phrasePatterns) {
        if (rx.test(text)) {
          matched = true;
          break;
        }
      }
    }
    if (matched) {
      seen.add(entry.stock.symbol);
      matches.push(entry.stock);
      if (matches.length >= maxMatches) break;
    }
  }
  return matches;
}
