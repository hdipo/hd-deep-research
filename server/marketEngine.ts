import type {
  DeepResearchMode,
  DeepResearchPurpose,
  ExchangeDataIntegrity,
  ExistingHoldingInput,
  GroundingSource,
  LiveExitSignal,
  LiveRecheckUpdate,
  NewsBatchType,
  NewsCallStatus,
  NewsCatalystSetup,
  NewsCatalystType,
  NewsDeskScanResponse,
  NewsImpactStatus,
  NewsRecheckUpdate,
  NewsSourceTier,
  ParameterCheck,
  ParameterStatus,
  ResearchLanguage,
  SectionRiskSnapshot,
  StockDeepReport,
  StockNewsItem,
  SwingMarket,
  TradeSetup,
  TradingSection,
  UniverseMode,
} from '../src/types.ts';
import { NEWS_DESK_CONFIG } from './newsDeskConfig.ts';
import { trackedFetch } from './sourceHealthTracker.ts';
import {
  extractYahooSplitEvents,
  findStructuralRegimeStartIndex,
  reconcilePrevCloseAndDayChange,
  unixSecToIstIso,
} from './priceConsistencyGuard.ts';
import { getOfficialNifty500Stocks } from './nifty500Universe.ts';
import { findBestStockSpellingMatch } from './stockSearchEngine.ts';
import {
  classifyNewsEventV2,
  classifyNewsTradeHorizon,
  computeBtstWindowDates,
  computeShortTerm2to5dWindowDates,
  deduplicateNewsStories,
  evaluateConfirmEntry15Min,
  evaluateIntradayFeasibilityGate,
  evaluateLiveEntryAvailability,
  evaluatePricedInGuardV2,
  evaluateStockSafetyFilter,
  fetchIntraday1mBars,
  fetchLiveMarketFilterSnapshot,
  fetchNseAsmGsmSymbols,
  fetchNsePreOpenIndicativePrice,
  findPriceAtNewsP0,
  formatChecksLabel,
  getIstDateParts,
  getNewsSourceTier,
  resolveOriginalNewsUrl,
} from './newsQuantEngine.ts';
import {
  BSE_SCRIP_CODE_MAP,
  buildHdDualHorizonAnalyses,
  buildIndependentHorizonAnalyses,
  buildSectorFundamentals,
  buildTrendBreakdown,
  computeCallAccuracyScore,
  computeHdLongTermRiskPlan,
  computeHdShortTermRiskPlan,
  computeNewsMarketWindow,
  computeProRiskLevels,
  computeTrailingSlAfterT1,
  convertMarketCapToCrores,
  DATA_NOT_AVAILABLE,
  evaluateExistingHoldingPosition,
  detectStaleMarketData,
  getNewsCollectionWindowState,
  KAB_EXIT_RULE_EXACT,
  resolveExchangeYahooCandidates,
} from './proAnalysisRules.ts';

export {
  BSE_SCRIP_CODE_MAP,
  buildIndependentHorizonAnalyses,
  buildSectorFundamentals,
  buildTrendBreakdown,
  computeCallAccuracyScore,
  computeNewsMarketWindow,
  computeProRiskLevels,
  computeTrailingSlAfterT1,
  convertMarketCapToCrores,
  DATA_NOT_AVAILABLE,
  detectStaleMarketData,
  getNewsCollectionWindowState,
  KAB_EXIT_RULE_EXACT,
  resolveExchangeYahooCandidates,
};

export interface UniverseStock {
  symbol: string;
  name: string;
  sector: string;
  mtf: boolean;
  roeHint: string;
  growthHint: string;
}

// Core curated leaders with detailed ROE/growth annotations; merged below with ALL official NSE Nifty 500 constituents
const NIFTY_500_CORE_LEADERS: UniverseStock[] = [
  { symbol: 'TRENT', name: 'Trent Ltd', sector: 'Retail & Consumer', mtf: true, roeHint: 'ROE ~28%, Low Debt', growthHint: 'Strong YoY retail expansion' },
  { symbol: 'BEL', name: 'Bharat Electronics Ltd', sector: 'Defence & Aerospace', mtf: true, roeHint: 'ROE ~24%, Zero Debt', growthHint: 'Strong defence order book' },
  { symbol: 'HAL', name: 'Hindustan Aeronautics Ltd', sector: 'Defence & Aerospace', mtf: true, roeHint: 'ROE ~26%, Zero Debt', growthHint: 'Consistent revenue & PAT growth' },
  { symbol: 'HDFCBANK', name: 'HDFC Bank Ltd', sector: 'Banking', mtf: true, roeHint: 'ROE ~16%, Strong CASA', growthHint: 'Steady credit & deposit growth' },
  { symbol: 'ICICIBANK', name: 'ICICI Bank Ltd', sector: 'Banking', mtf: true, roeHint: 'ROE ~18%, Clean Asset Quality', growthHint: 'Consistent YoY NII & PAT growth' },
  { symbol: 'SBIN', name: 'State Bank of India', sector: 'PSU Banking', mtf: true, roeHint: 'ROE ~17%, Improving NPA', growthHint: 'Healthy credit & profit momentum' },
  { symbol: 'AXISBANK', name: 'Axis Bank Ltd', sector: 'Banking', mtf: true, roeHint: 'ROE ~17%, Improving NIM', growthHint: 'Steady retail & corporate loan book' },
  { symbol: 'KOTAKBANK', name: 'Kotak Mahindra Bank Ltd', sector: 'Banking', mtf: true, roeHint: 'ROE ~15%, Strong Capital', growthHint: 'High CASA & prudent underwriting' },
  { symbol: 'PNB', name: 'Punjab National Bank', sector: 'PSU Banking', mtf: true, roeHint: 'ROE ~14%, Improving NPA', growthHint: 'Healthy PSU credit & recovery growth' },
  { symbol: 'FEDERALBNK', name: 'Federal Bank Ltd', sector: 'Banking', mtf: true, roeHint: 'ROE ~14%, Clean Book', growthHint: 'Steady mid-sized bank growth' },
  { symbol: 'BAJFINANCE', name: 'Bajaj Finance Ltd', sector: 'NBFC / Financials', mtf: true, roeHint: 'ROE ~21%, Strong AUM', growthHint: '25%+ YoY AUM growth track' },
  { symbol: 'BAJAJFINSV', name: 'Bajaj Finserv Ltd', sector: 'NBFC / Insurance', mtf: true, roeHint: 'Strong Lending & Insurance', growthHint: 'Diversified financial services growth' },
  { symbol: 'CHOLAFIN', name: 'Cholamandalam Inv. & Fin.', sector: 'NBFC / Financials', mtf: true, roeHint: 'ROE ~20%, Diversified Book', growthHint: 'Strong vehicle & LAP disbursements' },
  { symbol: 'SHRIRAMFIN', name: 'Shriram Finance Ltd', sector: 'NBFC / Financials', mtf: true, roeHint: 'ROE ~16%, CV Leader', growthHint: 'Strong rural & MSME AUM growth' },
  { symbol: 'MUTHOOTFIN', name: 'Muthoot Finance Ltd', sector: 'NBFC / Gold Finance', mtf: true, roeHint: 'ROE ~19%, High Yield', growthHint: 'Strong gold loan AUM expansion' },
  { symbol: 'SBILIFE', name: 'SBI Life Insurance Co.', sector: 'Insurance', mtf: true, roeHint: 'Consistent VNB Margins', growthHint: 'Strong bancassurance APE growth' },
  { symbol: 'HDFCLIFE', name: 'HDFC Life Insurance Co.', sector: 'Insurance', mtf: true, roeHint: 'Healthy Solvency & VNB', growthHint: 'Balanced protection & savings growth' },
  { symbol: 'BSE', name: 'BSE Ltd', sector: 'Capital Markets', mtf: true, roeHint: 'ROE ~25%, Zero Debt', growthHint: 'Strong derivatives & listing revenue' },
  { symbol: 'BHARTIARTL', name: 'Bharti Airtel Ltd', sector: 'Telecom', mtf: true, roeHint: 'Improving ROCE & ARPU', growthHint: 'Strong FCF & tariff tailwind' },
  { symbol: 'M&M', name: 'Mahindra & Mahindra Ltd', sector: 'Automobile', mtf: true, roeHint: 'ROE ~20%, Low Auto Debt', growthHint: 'Strong SUV & tractor demand' },
  { symbol: 'TVSMOTOR', name: 'TVS Motor Company Ltd', sector: 'Automobile', mtf: true, roeHint: 'ROE ~26%, Strong EV Share', growthHint: 'Outperforming 2W volume growth' },
  { symbol: 'MARUTI', name: 'Maruti Suzuki India Ltd', sector: 'Automobile', mtf: true, roeHint: 'ROE ~16%, Net Cash', growthHint: 'SUV & CNG mix margin expansion' },
  { symbol: 'BAJAJ-AUTO', name: 'Bajaj Auto Ltd', sector: 'Automobile', mtf: true, roeHint: 'ROE ~28%, Zero Debt', growthHint: 'Premium 2W, EV & export growth' },
  { symbol: 'EICHERMOT', name: 'Eicher Motors Ltd', sector: 'Automobile', mtf: true, roeHint: 'ROE ~24%, Zero Debt', growthHint: 'Royal Enfield & VECV volume growth' },
  { symbol: 'SUNPHARMA', name: 'Sun Pharmaceutical Ind.', sector: 'Pharma', mtf: true, roeHint: 'ROE ~16%, Net Cash', growthHint: 'Specialty pharma revenue growth' },
  { symbol: 'LUPIN', name: 'Lupin Ltd', sector: 'Pharma', mtf: true, roeHint: 'Improving ROE ~15%', growthHint: 'US respiratory & India growth' },
  { symbol: 'CIPLA', name: 'Cipla Ltd', sector: 'Pharma', mtf: true, roeHint: 'ROE ~16%, Net Cash', growthHint: 'Strong India & US generics' },
  { symbol: 'DRREDDY', name: 'Dr. Reddys Laboratories', sector: 'Pharma', mtf: true, roeHint: 'ROE ~18%, Net Cash', growthHint: 'US generics & biosimilars scale' },
  { symbol: 'DIVISLAB', name: 'Divis Laboratories Ltd', sector: 'Pharma / CRAMS', mtf: true, roeHint: 'ROE ~15%, Zero Debt', growthHint: 'Custom synthesis & API growth' },
  { symbol: 'TORNTPHARM', name: 'Torrent Pharmaceuticals', sector: 'Pharma', mtf: true, roeHint: 'ROE ~24%, High EBITDA', growthHint: 'Strong chronic India & Brazil mix' },
  { symbol: 'MAXHEALTH', name: 'Max Healthcare Inst. Ltd', sector: 'Healthcare', mtf: true, roeHint: 'ROE ~15%, High ARPOB', growthHint: 'Hospital bed expansion growth' },
  { symbol: 'APOLLOHOSP', name: 'Apollo Hospitals Ent.', sector: 'Healthcare', mtf: true, roeHint: 'ROE ~16%, Strong Brand', growthHint: 'Hospital occupancy & 24/7 digital' },
  { symbol: 'LT', name: 'Larsen & Toubro Ltd', sector: 'Infrastructure & EPC', mtf: true, roeHint: 'ROE ~15%, Strong Order Book', growthHint: 'Infra & hydrocarbon execution' },
  { symbol: 'RELIANCE', name: 'Reliance Industries Ltd', sector: 'Energy & Retail', mtf: true, roeHint: 'Strong Cash Flows', growthHint: 'Jio, Retail & O2C scale' },
  { symbol: 'ONGC', name: 'Oil & Natural Gas Corp', sector: 'Oil & Gas', mtf: true, roeHint: 'ROE ~15%, High Dividend', growthHint: 'Upstream output & KG-basin ramp' },
  { symbol: 'BPCL', name: 'Bharat Petroleum Corp', sector: 'Oil & Gas', mtf: true, roeHint: 'Strong Refining Margins', growthHint: 'Marketing & refining cashflows' },
  { symbol: 'COALINDIA', name: 'Coal India Ltd', sector: 'Mining & Energy', mtf: true, roeHint: 'ROE ~40%, High Dividend', growthHint: 'Steady dispatch & e-auction cash' },
  { symbol: 'TCS', name: 'Tata Consultancy Services', sector: 'IT Services', mtf: true, roeHint: 'ROE ~50%, Zero Debt', growthHint: 'Stable margins & deal pipeline' },
  { symbol: 'INFY', name: 'Infosys Ltd', sector: 'IT Services', mtf: true, roeHint: 'ROE ~31%, Zero Debt', growthHint: 'Large deal TCV & cash generation' },
  { symbol: 'HCLTECH', name: 'HCL Technologies Ltd', sector: 'IT Services', mtf: true, roeHint: 'ROE ~24%, Zero Debt', growthHint: 'ER&D & software services resilience' },
  { symbol: 'TECHM', name: 'Tech Mahindra Ltd', sector: 'IT Services', mtf: true, roeHint: 'Margin Turnaround', growthHint: 'BFSI & telecom deal recovery' },
  { symbol: 'MPHASIS', name: 'Mphasis Ltd', sector: 'IT Services', mtf: true, roeHint: 'ROE ~19%, Zero Debt', growthHint: 'BFSI & AI-led cloud modernization deals' },
  { symbol: 'PERSISTENT', name: 'Persistent Systems Ltd', sector: 'Midcap IT', mtf: true, roeHint: 'ROE ~24%, Zero Debt', growthHint: 'Consistent QoQ IT growth' },
  { symbol: 'COFORGE', name: 'Coforge Ltd', sector: 'Midcap IT', mtf: true, roeHint: 'ROE ~22%, Healthy Orderbook', growthHint: 'Strong executable deal pipeline' },
  { symbol: 'DIXON', name: 'Dixon Technologies Ltd', sector: 'EMS / Electronics', mtf: true, roeHint: 'ROE ~24%, High Asset Turn', growthHint: 'PLI & mobile manufacturing surge' },
  { symbol: 'TITAN', name: 'Titan Company Ltd', sector: 'Consumer Discretionary', mtf: true, roeHint: 'ROE ~32%, Strong Moat', growthHint: 'Jewellery & retail compounding' },
  { symbol: 'PIDILITIND', name: 'Pidilite Industries Ltd', sector: 'Specialty Chemicals', mtf: true, roeHint: 'ROE ~23%, Zero Debt', growthHint: 'Market-leader adhesive moat' },
  { symbol: 'SRF', name: 'SRF Ltd', sector: 'Specialty Chemicals', mtf: true, roeHint: 'ROE ~15%, Fluorochem Leader', growthHint: 'Specialty chemicals & ref-gas growth' },
  { symbol: 'COROMANDEL', name: 'Coromandel International', sector: 'Agri & Fertilizers', mtf: true, roeHint: 'ROE ~18%, Zero Debt', growthHint: 'Crop protection & nutrients' },
  { symbol: 'CUMMINSIND', name: 'Cummins India Ltd', sector: 'Capital Goods', mtf: true, roeHint: 'ROE ~26%, Zero Debt', growthHint: 'Powergen & data-center demand' },
  { symbol: 'SIEMENS', name: 'Siemens Ltd', sector: 'Capital Goods', mtf: true, roeHint: 'ROE ~17%, Zero Debt', growthHint: 'Grid, mobility & automation orders' },
  { symbol: 'ABB', name: 'ABB India Ltd', sector: 'Capital Goods', mtf: true, roeHint: 'ROE ~24%, Zero Debt', growthHint: 'Electrification & robotics growth' },
  { symbol: 'CGPOWER', name: 'CG Power & Industrial Sol.', sector: 'Capital Goods', mtf: true, roeHint: 'ROE ~30%, Zero Debt', growthHint: 'Power transformers & OSAT growth' },
  { symbol: 'SOLARINDS', name: 'Solar Industries India', sector: 'Defence & Explosives', mtf: true, roeHint: 'ROE ~28%, Low Debt', growthHint: 'Defence ammunition & export boom' },
  { symbol: 'POLYCAB', name: 'Polycab India Ltd', sector: 'Cables & Wires', mtf: true, roeHint: 'ROE ~22%, Net Cash', growthHint: 'Strong cables & FMEG demand' },
  { symbol: 'ADANIPORTS', name: 'Adani Ports & SEZ Ltd', sector: 'Ports & Logistics', mtf: true, roeHint: 'ROE ~17%, Strong EBITDA', growthHint: 'Steady cargo volume expansion' },
  { symbol: 'GPPL', name: 'Gujarat Pipavav Port Ltd', sector: 'Ports & Logistics', mtf: false, roeHint: 'ROE ~16%, Zero Debt', growthHint: 'Healthy container & RoRo margins' },
  { symbol: 'POWERGRID', name: 'Power Grid Corp of India', sector: 'Power & Utilities', mtf: true, roeHint: 'ROE ~18%, Regulated Cash', growthHint: 'Steady transmission capex' },
  { symbol: 'NTPC', name: 'NTPC Ltd', sector: 'Power & Utilities', mtf: true, roeHint: 'Stable Regulated ROE', growthHint: 'Thermal + renewable capacity' },
  { symbol: 'TATASTEEL', name: 'Tata Steel Ltd', sector: 'Metals & Steel', mtf: true, roeHint: 'Cyclical Recovery', growthHint: 'India capacity expansion' },
  { symbol: 'JSWSTEEL', name: 'JSW Steel Ltd', sector: 'Metals & Steel', mtf: true, roeHint: 'Leading Steel Capacity', growthHint: 'Domestic steel volume ramp' },
  { symbol: 'HINDALCO', name: 'Hindalco Industries Ltd', sector: 'Metals & Aluminium', mtf: true, roeHint: 'Strong Novelis & India Ops', growthHint: 'Downstream aluminium & copper growth' },
  { symbol: 'ULTRACEMCO', name: 'UltraTech Cement Ltd', sector: 'Cement & Building', mtf: true, roeHint: 'ROE ~14%, Market Leader', growthHint: 'Pan-India capacity & infra demand' },
  { symbol: 'INDHOTEL', name: 'Indian Hotels Company Ltd', sector: 'Hospitality', mtf: true, roeHint: 'ROE ~16%, Net Cash', growthHint: 'High occupancy & RevPAR growth' },
];

// Full Official NSE NIFTY 500 Universe (~497+ active EQ constituents, deduplicated)
export const NIFTY_500_UNIVERSE: UniverseStock[] = (() => {
  const bySymbol = new Map<string, UniverseStock>();
  for (const leader of NIFTY_500_CORE_LEADERS) {
    bySymbol.set(leader.symbol.trim().toUpperCase(), leader);
  }
  for (const official of getOfficialNifty500Stocks()) {
    const sym = official.symbol.trim().toUpperCase();
    if (!sym || bySymbol.has(sym)) continue;
    bySymbol.set(sym, {
      symbol: sym,
      name: official.name,
      sector: official.sector || 'Diversified',
      mtf: true,
      roeHint: 'Live fundamentals verified via NSE/Yahoo',
      growthHint: `Official Nifty 500 (${official.sector || 'Diversified'})`,
    });
  }
  return Array.from(bySymbol.values());
})();

// High-beta / High-momentum NSE NIFTY 1000 (Smallcap & Emerging Midcap) universe for High-Risk mode (48 stocks)
export const NIFTY_1000_HIGH_BETA_UNIVERSE: UniverseStock[] = [
  { symbol: 'KPITTECH', name: 'KPIT Technologies Ltd', sector: 'Auto ER&D / Tech', mtf: true, roeHint: 'ROE ~28%, Zero Debt', growthHint: 'High-growth EV & SDV software demand' },
  { symbol: 'MAZDOCK', name: 'Mazagon Dock Shipbuilders', sector: 'Defence & Shipbuilding', mtf: true, roeHint: 'ROE ~32%, Zero Debt', growthHint: 'Massive submarine & warship orderbook' },
  { symbol: 'COCHINSHIP', name: 'Cochin Shipyard Ltd', sector: 'Defence & Shipbuilding', mtf: true, roeHint: 'ROE ~16%, Net Cash', growthHint: 'Strong ship repair & defence pipeline' },
  { symbol: 'GRSE', name: 'Garden Reach Shipbuilders', sector: 'Defence & Shipbuilding', mtf: true, roeHint: 'ROE ~22%, Zero Debt', growthHint: 'Naval frigate & patrol vessel orders' },
  { symbol: 'BDL', name: 'Bharat Dynamics Ltd', sector: 'Defence & Missiles', mtf: true, roeHint: 'ROE ~18%, Zero Debt', growthHint: 'Missile systems & defence exports' },
  { symbol: 'BEML', name: 'BEML Ltd', sector: 'Defence & Rail Rolling', mtf: true, roeHint: 'Improving ROCE', growthHint: 'Metro coaches, Vande Bharat & defence' },
  { symbol: 'DATAPATTNS', name: 'Data Patterns (India) Ltd', sector: 'Defence Electronics', mtf: true, roeHint: 'ROE ~15%, Zero Debt', growthHint: 'High-margin radar & avionics systems' },
  { symbol: 'ZENTEC', name: 'Zen Technologies Ltd', sector: 'Defence Drones & Sim.', mtf: false, roeHint: 'ROE ~28%, Net Cash', growthHint: 'Anti-drone & defence simulator surge' },
  { symbol: 'TITAGARH', name: 'Titagarh Rail Systems Ltd', sector: 'Railways & Wagons', mtf: true, roeHint: 'ROE ~18%, Low Debt', growthHint: 'Freight wagon & metro coach growth' },
  { symbol: 'JWL', name: 'Jupiter Wagons Ltd', sector: 'Railways & Wagons', mtf: true, roeHint: 'ROE ~20%, Low Debt', growthHint: 'Wagons, wheelsets & EV commercial' },
  { symbol: 'IRFC', name: 'Indian Railway Finance Corp', sector: 'Railways NBFC', mtf: true, roeHint: 'Zero NPA Sovereign Book', growthHint: 'Steady railway capex financing scale' },
  { symbol: 'RVNL', name: 'Rail Vikas Nigam Ltd', sector: 'Railways & Infra', mtf: true, roeHint: 'ROE ~18%, Order Visibility', growthHint: 'Metro, rail & export EPC execution' },
  { symbol: 'RAILTEL', name: 'RailTel Corp of India', sector: 'Rail Telecom & IT', mtf: true, roeHint: 'ROE ~16%, Zero Debt', growthHint: 'Kavach, telecom & data center orders' },
  { symbol: 'IRCTC', name: 'IRCTC Ltd', sector: 'Rail Ticketing & Tourism', mtf: true, roeHint: 'ROE ~36%, Zero Debt', growthHint: 'Monopoly rail ticketing & Rail Neer' },
  { symbol: 'CDSL', name: 'Central Depository Services', sector: 'Capital Markets', mtf: true, roeHint: 'ROE ~30%, Zero Debt', growthHint: 'Demat & retail equity participation boom' },
  { symbol: 'MCX', name: 'Multi Commodity Exchange', sector: 'Capital Markets', mtf: true, roeHint: 'ROE ~22%, Zero Debt', growthHint: 'Strong commodity options volume surge' },
  { symbol: 'ANGELONE', name: 'Angel One Ltd', sector: 'Broking & Wealth', mtf: true, roeHint: 'ROE ~32%, High Margin', growthHint: 'Fast client & order volume scaling' },
  { symbol: 'CAMS', name: 'Computer Age Mgmt Services', sector: 'Capital Markets', mtf: true, roeHint: 'ROE ~38%, Zero Debt', growthHint: 'Mutual fund RTA & AIF scale' },
  { symbol: 'KFINTECH', name: 'KFin Technologies Ltd', sector: 'Capital Markets', mtf: true, roeHint: 'ROE ~24%, Zero Debt', growthHint: 'Issuer solutions & global fund admin' },
  { symbol: 'MOTILALOFS', name: 'Motilal Oswal Financial', sector: 'Broking & Wealth', mtf: true, roeHint: 'ROE ~25%, Strong AMC', growthHint: 'Wealth, broking & AMC compounding' },
  { symbol: 'NUVAMA', name: 'Nuvama Wealth Management', sector: 'Wealth Management', mtf: false, roeHint: 'ROE ~24%, Fast AUM', growthHint: 'UHNI & affluent wealth fee growth' },
  { symbol: 'KAYNES', name: 'Kaynes Technology India', sector: 'EMS / Semiconductors', mtf: true, roeHint: 'ROE ~16%, High Growth', growthHint: 'OSAT & high-margin EMS orderbook' },
  { symbol: 'AMBER', name: 'Amber Enterprises India', sector: 'EMS / Consumer Durables', mtf: true, roeHint: 'Scaling Electronics Mix', growthHint: 'RAC components, PCB & railway HVAC' },
  { symbol: 'SYRMA', name: 'Syrma SGS Technology Ltd', sector: 'EMS / Electronics', mtf: false, roeHint: 'Low Debt EMS Scale', growthHint: 'Auto, industrial & healthcare EMS' },
  { symbol: 'PGEL', name: 'PG Electroplast Ltd', sector: 'EMS / Consumer Durables', mtf: false, roeHint: 'ROE ~18%, Rapid Scale', growthHint: 'AC & washing machine ODM expansion' },
  { symbol: 'NETWEB', name: 'Netweb Technologies India', sector: 'AI Servers & HPC', mtf: false, roeHint: 'ROE ~24%, Zero Debt', growthHint: 'AI GPU supercomputing order momentum' },
  { symbol: 'TEJASNET', name: 'Tejas Networks Ltd', sector: 'Telecom Equipment', mtf: true, roeHint: 'Tata Group Backed', growthHint: 'BSNL 4G/5G & optical gear deployment' },
  { symbol: 'SUZLON', name: 'Suzlon Energy Ltd', sector: 'Renewable Wind Energy', mtf: true, roeHint: 'Turnaround Net Cash', growthHint: 'Record wind turbine orderbook growth' },
  { symbol: 'INOXWIND', name: 'Inox Wind Ltd', sector: 'Renewable Wind Energy', mtf: false, roeHint: 'Deleveraged Orderbook', growthHint: 'Multi-GW wind EPC & O&M ramp' },
  { symbol: 'IREDA', name: 'Indian Renewable Energy Dev', sector: 'Renewable NBFC', mtf: true, roeHint: 'PSU Green Finance', growthHint: 'Solar, wind & storage loan book boom' },
  { symbol: 'KPIGREEN', name: 'KPI Green Energy Ltd', sector: 'Solar & Hybrid Power', mtf: false, roeHint: 'ROE ~24%, High Growth', growthHint: 'Captive solar & IPP capacity surge' },
  { symbol: 'HUDCO', name: 'HUDCO Ltd', sector: 'Housing & Infra Finance', mtf: true, roeHint: 'ROE ~13%, PSU Backing', growthHint: 'Urban infra & housing loan growth' },
  { symbol: 'NBCC', name: 'NBCC (India) Ltd', sector: 'PSU Redevelopment EPC', mtf: true, roeHint: 'ROE ~20%, Zero Debt', growthHint: 'Asset-light redevelopment orderbook' },
  { symbol: 'NCC', name: 'NCC Ltd', sector: 'Infrastructure & EPC', mtf: true, roeHint: 'ROE ~14%, Strong Orders', growthHint: 'Buildings, water & transmission EPC' },
  { symbol: 'ELECON', name: 'Elecon Engineering Co.', sector: 'Industrial Gears', mtf: false, roeHint: 'ROE ~22%, Net Cash', growthHint: 'High-margin industrial gear exports' },
  { symbol: 'TRITURBINE', name: 'Triveni Turbine Ltd', sector: 'Capital Goods / Turbines', mtf: true, roeHint: 'ROE ~30%, Zero Debt', growthHint: 'Industrial steam turbine export moat' },
  { symbol: 'KIRLOSBROS', name: 'Kirloskar Brothers Ltd', sector: 'Capital Goods / Pumps', mtf: false, roeHint: 'ROE ~21%, Net Cash', growthHint: 'Industrial pumps, water & energy orders' },
  { symbol: 'ACE', name: 'Action Construction Equip.', sector: 'Construction Equipment', mtf: false, roeHint: 'ROE ~28%, Zero Debt', growthHint: 'Cranes & infra equipment boom' },
  { symbol: 'APARINDS', name: 'Apar Industries Ltd', sector: 'Power Conductors & Cables', mtf: true, roeHint: 'ROE ~24%, Strong Exports', growthHint: 'Renewable grid & transformer demand' },
  { symbol: 'KEI', name: 'KEI Industries Ltd', sector: 'Cables & Wires', mtf: true, roeHint: 'ROE ~19%, Low Debt', growthHint: 'Strong EHV cable & retail wire growth' },
  { symbol: 'TARIL', name: 'Transformers & Rectifiers', sector: 'Power Transformers', mtf: false, roeHint: 'High Margin Ramp', growthHint: 'Grid & HV transformer capex wave' },
  { symbol: 'SCHNEIDER', name: 'Schneider Electric Infra', sector: 'Grid & Power Automation', mtf: false, roeHint: 'High ROCE MNC', growthHint: 'Data center & smart grid switchgear' },
  { symbol: 'ANANTRAJ', name: 'Anant Raj Ltd', sector: 'Data Centers & Realty', mtf: false, roeHint: 'Improving ROCE', growthHint: 'Data center & NCR residential ramp-up' },
  { symbol: 'HBLENGINE', name: 'HBL Engineering Ltd', sector: 'Rail Kavach & Batteries', mtf: false, roeHint: 'ROE ~23%, Low Debt', growthHint: 'Railway Kavach safety & niche power' },
  { symbol: 'OLECTRA', name: 'Olectra Greentech Ltd', sector: 'EV Buses & Mobility', mtf: true, roeHint: 'EV Bus Orderbook', growthHint: 'State transport e-bus deliveries' },
  { symbol: 'NEULANDLAB', name: 'Neuland Laboratories Ltd', sector: 'Pharma CDMO', mtf: false, roeHint: 'ROE ~22%, Low Debt', growthHint: 'High-margin CMS & peptide molecules' },
  { symbol: 'LAURUSLABS', name: 'Laurus Labs Ltd', sector: 'Pharma / CDMO', mtf: true, roeHint: 'CDMO Capex Ramp', growthHint: 'Synthesis & biologics recovery' },
  { symbol: 'DOMS', name: 'DOMS Industries Ltd', sector: 'Consumer Stationery', mtf: false, roeHint: 'ROE ~22%, Zero Debt', growthHint: 'Brand expansion & capacity ramp' },
];

export const BSE_LIQUID_UNIVERSE: UniverseStock[] = [
  { symbol: 'RELIANCE', name: 'Reliance Industries Ltd', sector: 'Energy & Telecom', mtf: true, roeHint: 'Steady O2C + Jio + Retail', growthHint: 'Jio tariff & retail expansion' },
  { symbol: 'HDFCBANK', name: 'HDFC Bank Ltd', sector: 'Banking', mtf: true, roeHint: 'ROE ~16%, Best Asset Quality', growthHint: 'Deposit & credit growth recovery' },
  { symbol: 'ICICIBANK', name: 'ICICI Bank Ltd', sector: 'Banking', mtf: true, roeHint: 'ROE ~18%, Low GNPA', growthHint: 'Consistent NII & fee growth' },
  { symbol: 'SBIN', name: 'State Bank of India', sector: 'PSU Banking', mtf: true, roeHint: 'ROE ~17%, Strong CASA', growthHint: 'PSU banking leader' },
  { symbol: 'AXISBANK', name: 'Axis Bank Ltd', sector: 'Banking', mtf: true, roeHint: 'ROE ~16%, Clean Book', growthHint: 'Retail & SME credit expansion' },
  { symbol: 'KOTAKBANK', name: 'Kotak Mahindra Bank Ltd', sector: 'Banking', mtf: true, roeHint: 'High NIM & Capital', growthHint: 'Strong private franchise' },
  { symbol: 'TCS', name: 'Tata Consultancy Services Ltd', sector: 'IT Services', mtf: true, roeHint: 'ROE > 45%, Zero Debt', growthHint: 'Strong cash flow & buybacks' },
  { symbol: 'INFY', name: 'Infosys Ltd', sector: 'IT Services', mtf: true, roeHint: 'ROE ~32%, Zero Debt', growthHint: 'Large enterprise deal wins' },
  { symbol: 'HCLTECH', name: 'HCL Technologies Ltd', sector: 'IT Services', mtf: true, roeHint: 'ROE ~24%, High Dividend', growthHint: 'Cloud & ER&D growth' },
  { symbol: 'BHARTIARTL', name: 'Bharti Airtel Ltd', sector: 'Telecom', mtf: true, roeHint: 'Rising ARPU & FCF', growthHint: 'Strong India telecom duopoly' },
  { symbol: 'LT', name: 'Larsen & Toubro Ltd', sector: 'Infrastructure & EPC', mtf: true, roeHint: 'Record Order Book', growthHint: 'Infra & defence execution' },
  { symbol: 'M&M', name: 'Mahindra & Mahindra Ltd', sector: 'Auto & Farm', mtf: true, roeHint: 'ROE ~20%, SUV Leader', growthHint: 'SUV & tractor momentum' },
  { symbol: 'EICHERMOT', name: 'Eicher Motors Ltd', sector: 'Auto', mtf: true, roeHint: 'ROE ~24%, Zero Debt', growthHint: 'Royal Enfield & VECV growth' },
  { symbol: 'MARUTI', name: 'Maruti Suzuki India Ltd', sector: 'Auto', mtf: true, roeHint: 'Net Cash Balance Sheet', growthHint: 'SUV & hybrid mix upgrade' },
  { symbol: 'BAJFINANCE', name: 'Bajaj Finance Ltd', sector: 'NBFC', mtf: true, roeHint: 'ROE ~21%, Strong AUM', growthHint: 'Consumer lending compounder' },
  { symbol: 'SUNPHARMA', name: 'Sun Pharmaceutical Industries', sector: 'Pharma', mtf: true, roeHint: 'Specialty Pharma Leader', growthHint: 'Global specialty growth' },
  { symbol: 'CIPLA', name: 'Cipla Ltd', sector: 'Pharma', mtf: true, roeHint: 'Net Cash, High Margins', growthHint: 'Respiratory & India Rx growth' },
  { symbol: 'DRREDDY', name: 'Dr. Reddys Laboratories Ltd', sector: 'Pharma', mtf: true, roeHint: 'Strong ROCE, Net Cash', growthHint: 'US generics & India branded' },
  { symbol: 'BEL', name: 'Bharat Electronics Ltd', sector: 'Defence Electronics', mtf: true, roeHint: 'ROE ~25%, Zero Debt', growthHint: 'Strong defence order pipeline' },
  { symbol: 'HAL', name: 'Hindustan Aeronautics Ltd', sector: 'Aerospace & Defence', mtf: true, roeHint: 'ROE ~28%, Net Cash', growthHint: 'Tejas, helicopters & MRO' },
  { symbol: 'SOLARINDS', name: 'Solar Industries India Ltd', sector: 'Defence & Explosives', mtf: true, roeHint: 'ROE ~28%, Low Debt', growthHint: 'High-margin defence orders' },
  { symbol: 'TRENT', name: 'Trent Ltd', sector: 'Retail', mtf: true, roeHint: 'High ROCE, Fast Store Rollout', growthHint: 'Zudio & Westside expansion' },
  { symbol: 'TITAN', name: 'Titan Company Ltd', sector: 'Consumer & Jewellery', mtf: true, roeHint: 'ROE ~30%, Strong Brand', growthHint: 'Tanishq & CaratLane growth' },
  { symbol: 'DIXON', name: 'Dixon Technologies (India) Ltd', sector: 'Electronics EMS', mtf: true, roeHint: 'High ROCE, PLI Beneficiary', growthHint: 'Mobile & IT hardware ramp' },
  { symbol: 'POLYCAB', name: 'Polycab India Ltd', sector: 'Cables & Wires', mtf: true, roeHint: 'ROE ~22%, Zero Debt', growthHint: 'Power infra & FMEG growth' },
  { symbol: 'CUMMINSIND', name: 'Cummins India Ltd', sector: 'Capital Goods', mtf: true, roeHint: 'ROE ~25%, Zero Debt', growthHint: 'Data-center genset demand' },
  { symbol: 'SIEMENS', name: 'Siemens Ltd', sector: 'Capital Goods', mtf: true, roeHint: 'Strong ROCE, Net Cash', growthHint: 'Rail, grid & automation' },
  { symbol: 'ABB', name: 'ABB India Ltd', sector: 'Capital Goods', mtf: true, roeHint: 'ROE ~25%, Zero Debt', growthHint: 'Electrification & robotics' },
  { symbol: 'CGPOWER', name: 'CG Power and Industrial Solutions', sector: 'Capital Goods', mtf: true, roeHint: 'ROE ~30%, Zero Debt', growthHint: 'Transformers, motors & OSAT' },
  { symbol: 'NTPC', name: 'NTPC Ltd', sector: 'Power Generation', mtf: true, roeHint: 'Regulated ROE, Dividend', growthHint: 'Renewable & thermal capex' },
  { symbol: 'POWERGRID', name: 'Power Grid Corp of India', sector: 'Power Transmission', mtf: true, roeHint: 'ROE ~18%, High Dividend', growthHint: 'Green energy grid expansion' },
  { symbol: 'ADANIPORTS', name: 'Adani Ports and SEZ Ltd', sector: 'Ports & Logistics', mtf: true, roeHint: 'High EBITDA Margin', growthHint: 'Cargo volume expansion' },
  { symbol: 'ULTRACEMCO', name: 'UltraTech Cement Ltd', sector: 'Cement', mtf: true, roeHint: 'Market Leader Scale', growthHint: 'Capacity expansion & pricing' },
  { symbol: 'HINDALCO', name: 'Hindalco Industries Ltd', sector: 'Metals & Aluminium', mtf: true, roeHint: 'Novelis + Domestic Margin', growthHint: 'Downstream aluminium capex' },
  { symbol: 'TATASTEEL', name: 'Tata Steel Ltd', sector: 'Metals & Steel', mtf: true, roeHint: 'India Margin Recovery', growthHint: 'Kalinganagar expansion' },
  { symbol: 'JSWSTEEL', name: 'JSW Steel Ltd', sector: 'Metals & Steel', mtf: true, roeHint: 'Scale Capacity Leader', growthHint: 'Domestic steel demand' },
  { symbol: 'COALINDIA', name: 'Coal India Ltd', sector: 'Mining & Energy', mtf: true, roeHint: 'High Dividend & Cash', growthHint: 'Steady power coal dispatches' },
  { symbol: 'PERSISTENT', name: 'Persistent Systems Ltd', sector: 'Midcap IT', mtf: true, roeHint: 'ROE ~24%, Zero Debt', growthHint: 'Fastest growing IT compounder' },
  { symbol: 'COFORGE', name: 'Coforge Ltd', sector: 'Midcap IT', mtf: true, roeHint: 'Strong Order Intake', growthHint: 'BFS & travel IT growth' },
  { symbol: 'KPITTECH', name: 'KPIT Technologies Ltd', sector: 'Auto ER&D', mtf: true, roeHint: 'ROE ~28%, Zero Debt', growthHint: 'SDV & EV software deals' },
  { symbol: 'TVSMOTOR', name: 'TVS Motor Company Ltd', sector: 'Auto', mtf: true, roeHint: 'High ROCE, EV Leader', growthHint: '2W premium & EV ramp' },
  { symbol: 'BAJAJ-AUTO', name: 'Bajaj Auto Ltd', sector: 'Auto', mtf: true, roeHint: 'ROE ~28%, Zero Debt', growthHint: 'Exports, Chetak & CNG bikes' },
  { symbol: 'ITC', name: 'ITC Ltd', sector: 'FMCG & Consumer', mtf: true, roeHint: 'ROE ~28%, High Dividend', growthHint: 'Steady FMCG & cash flows' },
  { symbol: 'TORNTPHARM', name: 'Torrent Pharmaceuticals Ltd', sector: 'Pharma', mtf: true, roeHint: 'ROE ~24%, Chronic Focus', growthHint: 'High-margin branded generics' },
  { symbol: 'LUPIN', name: 'Lupin Ltd', sector: 'Pharma', mtf: true, roeHint: 'Margin Expansion', growthHint: 'Complex US & India pharma' },
  { symbol: 'DIVISLAB', name: 'Divis Laboratories Ltd', sector: 'Pharma API/CDMO', mtf: true, roeHint: 'Zero Debt, High Margin', growthHint: 'Custom synthesis recovery' },
  { symbol: 'MAXHEALTH', name: 'Max Healthcare Institute Ltd', sector: 'Healthcare', mtf: true, roeHint: 'High ARPOB & ROCE', growthHint: 'Brownfield bed expansion' },
  { symbol: 'APOLLOHOSP', name: 'Apollo Hospitals Enterprise', sector: 'Healthcare', mtf: true, roeHint: 'Healthcare Leader', growthHint: 'Hospital + 24/7 digital growth' },
  { symbol: 'SHAKTIPUMP', name: 'Shakti Pumps (India) Ltd', sector: 'Solar Pumps & Capital Goods', mtf: false, roeHint: 'High ROE, Kusum Orders', growthHint: 'Solar pump order book surge' },
  { symbol: 'PGEL', name: 'PG Electroplast Ltd', sector: 'Electronics EMS', mtf: false, roeHint: 'High Growth EMS', growthHint: 'Room AC & consumer electronics' },
  { symbol: 'KAYNES', name: 'Kaynes Technology India Ltd', sector: 'Electronics EMS & OSAT', mtf: false, roeHint: 'High Order Visibility', growthHint: 'Industrial EMS & semiconductor' },
  { symbol: 'TIINDIA', name: 'Tube Investments of India Ltd', sector: 'Engineering & EV', mtf: true, roeHint: 'Strong Murugappa Group', growthHint: 'Engineering & CG Power value' },
  { symbol: 'KFINTECH', name: 'KFin Technologies Ltd', sector: 'Capital Markets Infra', mtf: false, roeHint: 'ROE ~25%, Zero Debt', growthHint: 'MF & global issuer RTA growth' },
  { symbol: 'MCX', name: 'Multi Commodity Exchange', sector: 'Capital Markets', mtf: true, roeHint: 'High Operating Leverage', growthHint: 'Options & bullion volume surge' },
];

export interface ChartMetrics {
  symbol: string;
  yahooSymbol: string;
  companyName: string;
  exchange: string;
  currency: '₹';
  currentPrice: number;
  prevClose: number;
  dayChangePct: number;
  dayHigh?: number;
  dayLow?: number;
  asOfDate: string;
  fiftyTwoWeekHigh: number;
  fiftyTwoWeekLow: number;
  ema20: number;
  ema50: number;
  ema200: number;
  rsi14: number;
  macd: number;
  macdSignal: number;
  macdHist: number;
  atr14: number;
  atrPct: number; // Daily ATR as % of LTP
  avgWeeklyMovePct: number; // Avg rolling 5-day absolute % move over last 60 trading days
  latestVolume: number;
  avgVolume20: number;
  volumeRatio: number;
  avgTurnoverCr: number; // Approx daily turnover in Crores (INR ₹)
  low10: number;
  high20: number;
  low20: number;
  low50: number;
  high60: number;
  low60: number;
  high120: number;
  low120: number;
  pivotLows: number[]; // Real fractal swing lows below price (closest first)
  pivotHighs: number[]; // Real fractal swing highs above price (closest first)
  ret1W: number;
  ret1M: number;
  ret3M: number;
  ret1Y: number;
  ret3Y: number;
  ret3YLabel: string;
  multiYearHigh: number;
  drawdownFromHighPct: number;
  ema200SlopePct: number;
  isMultiYearWeak: boolean;
  circuitLockCount15d?: number;
  isCircuitLocked?: boolean;
  isStale?: boolean;
  staleWarning?: string;
  chartUrl: string;
}

export interface LiveFundamentals {
  roePct: number | null;
  rocePct?: number | null;
  revenueGrowthPct: number | null;
  earningsGrowthPct: number | null;
  debtToEquityRatio: number | null; // e.g. 0.25 means 0.25x
  profitMarginPct: number | null;
  operatingMarginPct?: number | null;
  operatingCashflowCr?: number | null;
  freeCashflowCr?: number | null;
  netIncomeToCommonCr?: number | null;
  cfoToPatRatio?: number | null;
  returnOnAssetsPct?: number | null;
  grossNpaPct?: number | null;
  netNpaPct?: number | null;
  capitalAdequacyPct?: number | null;
  trailingPe: number | null;
  forwardPe: number | null;
  trailingEps: number | null;
  forwardEps: number | null;
  priceToBook: number | null;
  bookValue: number | null;
  sharesOutstanding?: number | null;
  marketCapCr: number | null; // INR Crores for both NSE and BSE
  apiCurrency?: string;
  marketCapCrossCheckNote?: string;
  dividendYieldPct: number | null;
  beta: number | null;
  targetMeanPrice: number | null;
  analystCount: number | null;
  /** Upcoming earnings date (IST YYYY-MM-DD) from Yahoo calendarEvents, or null if unavailable. */
  nextEarningsDateIso?: string | null;
}

interface YahooCrumbSession {
  cookie: string;
  crumb: string;
  fetchedAt: number;
}

let cachedYahooSession: YahooCrumbSession | null = null;
let yahooSessionPromise: Promise<YahooCrumbSession | null> | null = null;
const fundamentalsCache = new Map<string, { data: LiveFundamentals | null; ts: number }>();

async function getYahooCrumbSession(forceRefresh = false): Promise<YahooCrumbSession | null> {
  const now = Date.now();
  if (!forceRefresh && cachedYahooSession && now - cachedYahooSession.fetchedAt < 15 * 60 * 1000) {
    return cachedYahooSession;
  }
  if (!forceRefresh && yahooSessionPromise) {
    return yahooSessionPromise;
  }

  yahooSessionPromise = (async () => {
    try {
      const initRes = await trackedFetch(
        'yahoo',
        'https://fc.yahoo.com',
        {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
        },
        { timeoutMs: 5000 }
      );
      if (!initRes) return null;
      const setCookie = initRes.headers.get('set-cookie') || '';
      const cookiePair = setCookie.split(';')[0]?.trim() || '';
      if (!cookiePair) return null;

      const crumbRes = await trackedFetch(
        'yahoo',
        'https://query1.finance.yahoo.com/v1/test/getcrumb',
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)',
            Cookie: cookiePair,
          },
        },
        { timeoutMs: 5000 }
      );
      if (!crumbRes || !crumbRes.ok) return null;
      const crumb = (await crumbRes.text()).trim();
      if (!crumb || crumb.includes('<')) return null;

      cachedYahooSession = { cookie: cookiePair, crumb, fetchedAt: Date.now() };
      return cachedYahooSession;
    } catch {
      return null;
    } finally {
      yahooSessionPromise = null;
    }
  })();

  return yahooSessionPromise;
}

export async function fetchLiveFundamentals(
  rawSymbol: string,
  market: SwingMarket
): Promise<LiveFundamentals | null> {
  const cleanSym = rawSymbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  if (!cleanSym || cleanSym.startsWith('^')) return null;

  const candidates = resolveExchangeYahooCandidates(cleanSym, market);
  if (candidates.length === 0) return null;
  const cacheKey = `${market}:${cleanSym}`;

  const cached = fundamentalsCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1000) {
    return cached.data;
  }

  const attemptFetch = async (
    targetYahooSymbol: string,
    forceRefresh: boolean
  ): Promise<{ status: number; data: LiveFundamentals | null }> => {
    const session = await getYahooCrumbSession(forceRefresh);
    if (!session) return { status: 0, data: null };

    const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
      targetYahooSymbol
    )}?modules=financialData,defaultKeyStatistics,summaryDetail,price,calendarEvents&crumb=${encodeURIComponent(session.crumb)}`;

    try {
      const res = await trackedFetch(
        'yahoo',
        url,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)',
            Cookie: session.cookie,
          },
        },
        { timeoutMs: 6000 }
      );
      if (!res) return { status: 0, data: null };
      if (!res.ok) return { status: res.status, data: null };

      const json = (await res.json()) as {
        quoteSummary?: {
          result?: Array<{
            financialData?: Record<string, { raw?: number }>;
            defaultKeyStatistics?: Record<string, { raw?: number }>;
            summaryDetail?: Record<string, { raw?: number }>;
            price?: {
              currency?: string;
              regularMarketPrice?: { raw?: number };
              marketCap?: { raw?: number };
            };
            calendarEvents?: {
              earnings?: {
                earningsDate?: Array<{ raw?: number; fmt?: string }>;
              };
            };
          }>;
        };
      };
      const r = json.quoteSummary?.result?.[0];
      if (!r) return { status: 200, data: null };

      const fin = r.financialData || {};
      const stats = r.defaultKeyStatistics || {};
      const sum = r.summaryDetail || {};
      const priceMod = r.price || {};

      const num = (v?: { raw?: number }): number | null =>
        typeof v?.raw === 'number' && Number.isFinite(v.raw) ? v.raw : null;

      const roeRaw = num(fin.returnOnEquity);
      const roaRaw = num(fin.returnOnAssets);
      const revGRaw = num(fin.revenueGrowth);
      const earnGRaw = num(fin.earningsGrowth);
      const dteRaw = num(fin.debtToEquity);
      const pmRaw = num(fin.profitMargins);
      const opmRaw = num(fin.operatingMargins);
      const ocfRaw = num(fin.operatingCashflow);
      const fcfRaw = num(fin.freeCashflow);
      const netIncomeRaw = num(stats.netIncomeToCommon);
      const mcapRaw = num(sum.marketCap) ?? num(priceMod.marketCap);
      const sharesOutstanding = num(stats.sharesOutstanding);
      const livePrice = num(priceMod.regularMarketPrice) ?? num(fin.currentPrice);
      const apiCurrency = priceMod.currency || 'INR';
      const divRaw = num(sum.dividendYield);
      const trailingEpsVal = num(stats.trailingEps);

      const mcapChecked = convertMarketCapToCrores({
        rawMarketCap: mcapRaw,
        currency: apiCurrency,
        livePrice,
        sharesOutstanding,
      });

      const operatingCashflowCr = ocfRaw !== null ? round2(ocfRaw / 1e7) : null;
      const derivedNetIncomeCr =
        netIncomeRaw !== null
          ? round2(netIncomeRaw / 1e7)
          : trailingEpsVal !== null &&
              trailingEpsVal > 0 &&
              sharesOutstanding !== null &&
              sharesOutstanding > 0
            ? round2((trailingEpsVal * sharesOutstanding) / 1e7)
            : null;
      const cfoToPatRatio =
        operatingCashflowCr !== null && derivedNetIncomeCr !== null && derivedNetIncomeCr > 0
          ? round2(operatingCashflowCr / derivedNetIncomeCr)
          : null;

      const earningsArr = r.calendarEvents?.earnings?.earningsDate || [];
      let nextEarningsDateIso: string | null = null;
      if (Array.isArray(earningsArr) && earningsArr.length > 0) {
        const todayIstIso = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
        }).format(new Date());
        const parsedDates = earningsArr
          .map((item) => {
            if (typeof item?.raw === 'number' && Number.isFinite(item.raw) && item.raw > 0) {
              return new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Kolkata',
              }).format(new Date(item.raw * 1000));
            }
            if (typeof item?.fmt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.fmt)) {
              return item.fmt;
            }
            return null;
          })
          .filter((d): d is string => Boolean(d))
          .sort();
        const upcoming = parsedDates.find((d) => d >= todayIstIso);
        nextEarningsDateIso = upcoming ?? parsedDates[0] ?? null;
      }

      const data: LiveFundamentals = {
        roePct: roeRaw !== null ? round2(roeRaw * 100) : null,
        rocePct: null,
        revenueGrowthPct: revGRaw !== null ? round2(revGRaw * 100) : null,
        earningsGrowthPct: earnGRaw !== null ? round2(earnGRaw * 100) : null,
        debtToEquityRatio: dteRaw !== null ? round2(dteRaw / 100) : null,
        profitMarginPct: pmRaw !== null ? round2(pmRaw * 100) : null,
        operatingMarginPct: opmRaw !== null ? round2(opmRaw * 100) : null,
        operatingCashflowCr,
        freeCashflowCr: fcfRaw !== null ? round2(fcfRaw / 1e7) : null,
        netIncomeToCommonCr: derivedNetIncomeCr,
        cfoToPatRatio,
        returnOnAssetsPct: roaRaw !== null ? round2(roaRaw * 100) : null,
        grossNpaPct: null,
        netNpaPct: null,
        capitalAdequacyPct: null,
        trailingPe: num(sum.trailingPE) !== null ? round2(num(sum.trailingPE) as number) : null,
        forwardPe: num(sum.forwardPE) !== null ? round2(num(sum.forwardPE) as number) : null,
        trailingEps: trailingEpsVal !== null ? round2(trailingEpsVal) : null,
        forwardEps: num(stats.forwardEps) !== null ? round2(num(stats.forwardEps) as number) : null,
        priceToBook: num(stats.priceToBook) !== null ? round2(num(stats.priceToBook) as number) : null,
        bookValue: num(stats.bookValue) !== null ? round2(num(stats.bookValue) as number) : null,
        sharesOutstanding,
        marketCapCr: mcapChecked.marketCapCr,
        apiCurrency,
        marketCapCrossCheckNote: mcapChecked.crossCheckNote,
        dividendYieldPct: divRaw !== null ? round2(divRaw * 100) : null,
        beta: num(stats.beta) !== null ? round2(num(stats.beta) as number) : null,
        targetMeanPrice: num(fin.targetMeanPrice) !== null ? round2(num(fin.targetMeanPrice) as number) : null,
        analystCount: num(fin.numberOfAnalystOpinions),
        nextEarningsDateIso,
      };
      return { status: 200, data };
    } catch {
      return { status: 0, data: null };
    }
  };

  // Strictly stay on requested exchange (.NS for NSE, .BO for BSE) — ZERO cross-exchange mixing
  let finalData: LiveFundamentals | null = null;
  for (const targetSym of candidates) {
    let out = await attemptFetch(targetSym, false);
    if (out.status === 401 || out.status === 403) {
      out = await attemptFetch(targetSym, true);
    }
    if (
      out.data &&
      (out.data.roePct !== null ||
        out.data.trailingPe !== null ||
        out.data.marketCapCr !== null ||
        out.data.priceToBook !== null)
    ) {
      finalData = out.data;
      break;
    }
  }

  fundamentalsCache.set(cacheKey, { data: finalData, ts: Date.now() });
  return finalData;
}

export function isFinancialSector(sector: string, companyName = ''): boolean {
  const combined = `${sector} ${companyName}`;
  // Route Insurance, AMC, Exchanges, Depositories, Brokers & Wealth Managers strictly to Non-Banking P/E model
  const isNonLendingFinService =
    /(insurance|life\s+insur|general\s+insur|\bamc\b|asset\s*manage|mutual\s*fund|exchange|depository|\bcdsl\b|\bnsdl\b|\bbse\b|\bmcx\b|broking|broker|securities|wealth|capital\s*market|angel\s*one|motilal|nuvama|360\s*one|kfin|\bcams\b|sbilife|hdfclife|icicipruli|icicigi|hdfcamc|nam-india|utiamc|starhealth|niacl|gicre|anandrathi|geojit)/i.test(
      combined
    );
  const isBankExplicit = /(\bbank\b|banking|small\s*finance|\bsfb\b)/i.test(combined);
  if (isNonLendingFinService && !isBankExplicit) {
    return false;
  }
  // Apply ROE-Justified P/B model ONLY to Lending Financials (Banks, NBFCs, Housing Finance, Microfinance)
  return /(\bbank\b|banking|small\s*finance|\bsfb\b|\bnbfc\b|housing\s*fin|home\s*finance|fin\s*homes|home\s*first|aavas|aptus|microfin|lending|credit\s*access|bajaj\s*finance|cholamandalam|shriram\s*fin|muthoot|manappuram|sundaram\s*fin|l&t\s*fin|\bpfc\b|\brec\b|\birfc\b|\bireda\b|\bhudco\b|power\s*finance|rural\s*electrif|fin\s*corp)/i.test(
    combined
  );
}

// Dynamic volatility + liquidity based MTF Leverage (no fixed "3x-4x" guesswork)
export function computeDynamicMtfLeverage(
  m: ChartMetrics,
  isCatalogMtf: boolean,
  f?: LiveFundamentals | null
): { label: string; leverageNum: number; eligible: boolean } {
  const minTurnover = m.currency === '₹' ? 25 : 50;
  const beta = f?.beta ?? 1.0;
  if (m.isMultiYearWeak) {
    const label = m.ret3Y <= -10 ? 'Cash Only (Multi-Year Weak)' : 'Cash Only (Active Downtrend)';
    return { label, leverageNum: 1, eligible: false };
  }
  if (m.avgTurnoverCr < minTurnover) {
    return { label: 'Cash Only (Low Liquidity)', leverageNum: 1, eligible: false };
  }
  if (m.atrPct > 5.0) {
    return { label: 'Cash Only (High Volatility)', leverageNum: 1, eligible: false };
  }
  if (!isCatalogMtf) {
    return { label: 'Cash Only (Not in MTF List)', leverageNum: 1, eligible: false };
  }
  if (m.atrPct <= 2.1 && m.avgTurnoverCr >= (m.currency === '₹' ? 80 : 150) && beta <= 1.25) {
    return { label: '4x MTF (Low Vol · ~25% Margin)', leverageNum: 4, eligible: true };
  }
  if (m.atrPct <= 3.2 && m.avgTurnoverCr >= (m.currency === '₹' ? 35 : 70)) {
    return { label: '3x MTF (Mod Vol · ~33% Margin)', leverageNum: 3, eligible: true };
  }
  return { label: '2x MTF (High Vol · ~50% Margin)', leverageNum: 2, eligible: true };
}

// Institutional Multi-Model Fundamental Fair Value (ROE-Justified P/B for Banks/NBFCs, Capped Growth P/E for Non-Financials + Analyst Consensus)
export function computeFundamentalFairValue(
  m: ChartMetrics,
  f: LiveFundamentals | null,
  sector: string,
  companyName = ''
): { fairValue: number; upsidePct: number; basisLabel: string; hasFundamentalBasis: boolean } {
  const isFin = isFinancialSector(sector, companyName);
  const isSmallcap =
    f?.marketCapCr !== null &&
    f?.marketCapCr !== undefined &&
    (m.currency === '₹' ? f.marketCapCr < 5000 : f.marketCapCr < 2000);
  const analystFair =
    f && f.targetMeanPrice && f.targetMeanPrice > 0 && (f.analystCount ?? 0) >= 2
      ? f.targetMeanPrice
      : null;

  let modelFair: number | null = null;
  let modelLabel = 'Earnings Fair P/E';

  if (f) {
    if (isFin && f.bookValue && f.bookValue > 0) {
      // Banks, SFBs & NBFCs are valued on ROE-justified Price-to-Book (Gordon Growth P/B), NOT industrial P/E!
      const roe = f.roePct ?? 12;
      let fairPb =
        roe >= 19
          ? 2.6
          : roe >= 16
            ? 2.0
            : roe >= 13.5
              ? 1.5
              : roe >= 10.5
                ? 1.05
                : roe >= 8
                  ? 0.85
                  : 0.65;
      if (isSmallcap) fairPb *= 0.9;
      if (m.isMultiYearWeak) fairPb *= 0.88;
      modelFair = round2(f.bookValue * fairPb);
      modelLabel = `Bank ROE-Justified P/B (${fairPb.toFixed(2)}x BV)`;
    } else {
      const trailingEps = f.trailingEps && f.trailingEps > 0 ? f.trailingEps : null;
      const forwardEps = f.forwardEps && f.forwardEps > 0 ? f.forwardEps : null;
      // Guard against overly optimistic smallcap forward EPS estimates (cap at 1.25x trailing EPS)
      const eps =
        trailingEps && forwardEps
          ? round2(Math.min(forwardEps, trailingEps * 1.25))
          : trailingEps || forwardEps;

      if (eps && eps > 0) {
        const growth = Math.max(0, Math.min(35, f.earningsGrowthPct ?? f.revenueGrowthPct ?? 10));
        const highQualityCompounder =
          !isFin &&
          !m.isMultiYearWeak &&
          (f.roePct ?? 0) >= 24 &&
          (f.debtToEquityRatio === null || f.debtToEquityRatio <= 0.25) &&
          growth >= 20;
        const roeBoost = f.roePct && f.roePct >= 25 ? 5 : f.roePct && f.roePct >= 20 ? 3.5 : f.roePct && f.roePct >= 14 ? 1.5 : 0;
        let fairPe = isFin
          ? Math.max(9, Math.min(16, 9.5 + growth * 0.18 + roeBoost * 0.4))
          : Math.max(12, Math.min(highQualityCompounder ? 42 : 34, 14 + growth * 0.58 + roeBoost));
        if (isSmallcap) fairPe *= 0.85;
        if (m.isMultiYearWeak) fairPe *= 0.82;
        modelFair = round2(eps * fairPe);
        modelLabel = isFin ? `Bank Conservative P/E (${fairPe.toFixed(1)}x)` : `Earnings Fair P/E (${fairPe.toFixed(1)}x)`;
      }
    }
  }

  // Prevent model outlier from distorting consensus
  if (analystFair && modelFair) {
    modelFair = round2(Math.min(modelFair, analystFair * 1.2));
  }

  let fairValue: number;
  let basisLabel: string;

  if (analystFair && modelFair) {
    // When multi-year trend is weak, lean more heavily on conservative fundamental model; for widely covered healthy stocks (8+ analysts), trust consensus more
    const analystWeight = m.isMultiYearWeak
      ? 0.35
      : (f?.analystCount ?? 0) >= 8
        ? 0.75
        : 0.6;
    fairValue = round2(analystFair * analystWeight + modelFair * (1 - analystWeight));
    basisLabel = `Consensus (${f?.analystCount} analysts) + ${modelLabel}`;
  } else if (analystFair) {
    fairValue = round2(m.isMultiYearWeak ? analystFair * 0.85 : analystFair);
    basisLabel = `Analyst Consensus (${f?.analystCount} analysts)`;
  } else if (modelFair) {
    fairValue = round2(modelFair);
    basisLabel = modelLabel;
  } else {
    fairValue = round2(m.isMultiYearWeak ? m.currentPrice : Math.max(m.ema200 * 1.04, m.currentPrice));
    basisLabel = `200 EMA Technical Mean (No EPS feed)`;
  }

  // Sanity guard: never display runaway >65% fair-value claims on a multi-year weak stock
  if (m.isMultiYearWeak && m.currentPrice > 0) {
    fairValue = round2(Math.min(fairValue, m.currentPrice * 1.45));
  }

  const hasFundamentalBasis = Boolean(analystFair || modelFair);
  const upsidePct = m.currentPrice > 0 ? round2(((fairValue - m.currentPrice) / m.currentPrice) * 100) : 0;
  return { fairValue, upsidePct, basisLabel, hasFundamentalBasis };
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function calcEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRsi14(closes: number[]): number {
  if (closes.length < 16) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= 14; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / 14;
  let avgLoss = losses / 14;
  for (let i = 15; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * 13 + g) / 14;
    avgLoss = (avgLoss * 13 + l) / 14;
  }
  if (avgGain === 0 && avgLoss === 0) return 50;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return round2(100 - 100 / (1 + rs));
}

function calcAtr14(highs: number[], lows: number[], closes: number[]): number {
  const len = closes.length;
  if (len < 15) return closes[len - 1] * 0.025;
  let sum = 0;
  for (let i = len - 14; i < len; i++) {
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    sum += tr;
  }
  return round2(sum / 14);
}

function pctReturn(closes: number[], lookback: number): number {
  const n = closes.length;
  if (n <= lookback || closes[n - 1 - lookback] <= 0) return 0;
  return round2(((closes[n - 1] - closes[n - 1 - lookback]) / closes[n - 1 - lookback]) * 100);
}

// Detect real fractal pivot swing lows & highs from actual daily OHLCV candles
function extractPivotLevels(
  highs: number[],
  lows: number[],
  currentPrice: number
): { pivotLows: number[]; pivotHighs: number[] } {
  const n = lows.length;
  const rawLows: number[] = [];
  const rawHighs: number[] = [];
  const start = Math.max(2, n - 180);

  for (let i = start; i < n - 2; i++) {
    const l = lows[i];
    if (
      l < currentPrice * 0.992 &&
      l <= lows[i - 1] &&
      l <= lows[i - 2] &&
      l <= lows[i + 1] &&
      l <= lows[i + 2]
    ) {
      rawLows.push(round2(l));
    }
    const h = highs[i];
    if (
      h > currentPrice * 1.008 &&
      h >= highs[i - 1] &&
      h >= highs[i - 2] &&
      h >= highs[i + 1] &&
      h >= highs[i + 2]
    ) {
      rawHighs.push(round2(h));
    }
  }

  // Cluster very close levels (<1.2% apart) to keep clean structural zones
  const dedupe = (arr: number[], desc: boolean): number[] => {
    const sorted = [...arr].sort((a, b) => (desc ? b - a : a - b));
    const out: number[] = [];
    for (const v of sorted) {
      if (out.every((existing) => Math.abs(existing - v) / existing >= 0.012)) {
        out.push(v);
      }
    }
    return out;
  };

  return {
    pivotLows: dedupe(rawLows, true).slice(0, 8),
    pivotHighs: dedupe(rawHighs, false).slice(0, 8),
  };
}

// Measure stock's actual rolling 5-trading-day absolute movement speed over recent 60 sessions
function calcAvgWeeklyMovePct(closes: number[]): number {
  const n = closes.length;
  if (n < 12) return 3.0;
  const start = Math.max(5, n - 60);
  const moves: number[] = [];
  for (let i = start; i < n; i++) {
    const base = closes[i - 5];
    if (base > 0) {
      moves.push(Math.abs(((closes[i] - base) / base) * 100));
    }
  }
  if (moves.length === 0) return 3.0;
  return round2(moves.reduce((a, b) => a + b, 0) / moves.length);
}

const chartMetricsCache = new Map<string, { data: ChartMetrics | null; ts: number }>();

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runWorker = async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

export async function fetchChartMetrics(
  rawSymbol: string,
  market: SwingMarket,
  bypassCache = false
): Promise<ChartMetrics | null> {
  const cleanSym = rawSymbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  const candidates = resolveExchangeYahooCandidates(cleanSym, market);
  if (candidates.length === 0) return null;

  const cacheKey = `${market}:${cleanSym}`;
  if (!bypassCache) {
    const cached = chartMetricsCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 20 * 60 * 1000) {
      return cached.data;
    }
  }

  type YahooChartResult = {
    meta?: {
      symbol?: string;
      shortName?: string;
      longName?: string;
      exchangeName?: string;
      currency?: string;
      regularMarketPrice?: number;
      chartPreviousClose?: number;
      previousClose?: number;
      regularMarketChangePercent?: number;
      regularMarketTime?: number;
      fiftyTwoWeekHigh?: number;
      fiftyTwoWeekLow?: number;
    };
    timestamp?: number[];
    events?: {
      splits?: Record<string, unknown>;
    };
    indicators?: {
      quote?: Array<{
        open?: Array<number | null>;
        high?: Array<number | null>;
        low?: Array<number | null>;
        close?: Array<number | null>;
        volume?: Array<number | null>;
      }>;
    };
  };

  const fetchRawChart = async (sym: string): Promise<YahooChartResult | null> => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      sym
    )}?range=5y&interval=1d&events=split`;
    try {
      const res = await trackedFetch(
        'yahoo',
        url,
        {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
        },
        { timeoutMs: 7000 }
      );
      if (!res || !res.ok) return null;
      const json = (await res.json()) as { chart?: { result?: YahooChartResult[] } };
      return json.chart?.result?.[0] || null;
    } catch {
      return null;
    }
  };

  try {
    // Step 7: Strictly stay on requested exchange (.NS for NSE, .BO for BSE). ZERO cross-exchange mixing!
    let result: YahooChartResult | null = null;
    let yahooSymbol = candidates[0];

    for (const candidateSym of candidates) {
      const fetched = await fetchRawChart(candidateSym);
      if (fetched && (fetched.timestamp?.length || 0) >= 30) {
        result = fetched;
        yahooSymbol = candidateSym;
        break;
      }
    }

    const resolvedExchange: 'BSE' | 'NSE' =
      market === 'BSE' || yahooSymbol.endsWith('.BO') ? 'BSE' : 'NSE';

    const meta = result?.meta;
    const timestamps = result?.timestamp || [];
    const quote = result?.indicators?.quote?.[0];
    if (!meta || !quote?.close || timestamps.length < 30) return null;

    // Validate exchange consistency (never mix NSE into BSE or vice versa)
    if (!cleanSym.startsWith('^')) {
      const metaSym = (meta.symbol || yahooSymbol).toUpperCase();
      if (market === 'BSE' && metaSym.endsWith('.NS')) return null;
      if (market === 'NSE' && metaSym.endsWith('.BO')) return null;
    }

    const rawBars: Array<{
      dateIso: string;
      open: number | null;
      high: number;
      low: number;
      close: number;
      volume: number;
    }> = [];
    let lastTs = timestamps[timestamps.length - 1];

    for (let i = 0; i < timestamps.length; i++) {
      const c = quote.close[i];
      if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue;
      const oRaw = quote.open?.[i];
      const hRaw = quote.high?.[i];
      const lRaw = quote.low?.[i];
      const h = typeof hRaw === 'number' && Number.isFinite(hRaw) && hRaw > 0 ? Math.max(hRaw, c) : c;
      const l = typeof lRaw === 'number' && Number.isFinite(lRaw) && lRaw > 0 ? Math.min(lRaw, c) : c;
      rawBars.push({
        dateIso: unixSecToIstIso(timestamps[i]),
        open: typeof oRaw === 'number' && Number.isFinite(oRaw) && oRaw > 0 ? oRaw : null,
        high: h,
        low: l,
        close: c,
        volume:
          typeof quote.volume?.[i] === 'number' && Number.isFinite(quote.volume[i] as number)
            ? (quote.volume[i] as number)
            : 0,
      });
      lastTs = timestamps[i];
    }

    if (rawBars.length < 30) return null;

    // Strip pre-IRP / capital-reduction / relisting structural cliffs & leading synthetic zero-volume flat bars
    const { startIdx: regimeStartIdx, cliffTruncated } = findStructuralRegimeStartIndex(rawBars);
    const activeBars = regimeStartIdx > 0 ? rawBars.slice(regimeStartIdx) : rawBars;
    if (activeBars.length < (cliffTruncated ? 10 : 30)) return null;

    const closes = activeBars.map((b) => b.close);
    const highs = activeBars.map((b) => b.high);
    const lows = activeBars.map((b) => b.low);
    const volumes = activeBars.map((b) => b.volume);
    const splits = extractYahooSplitEvents(result?.events?.splits);

    const latestClose = closes[closes.length - 1];
    const rawMarketPrice =
      typeof meta.regularMarketPrice === 'number' && Number.isFinite(meta.regularMarketPrice) && meta.regularMarketPrice > 0
        ? meta.regularMarketPrice
        : latestClose;
    const currentPrice = round2(rawMarketPrice);
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) return null;

    const todayIst = unixSecToIstIso(Math.floor(Date.now() / 1000));
    const { prevClose, dayChangePct } = reconcilePrevCloseAndDayChange({
      currentPrice,
      todayIst,
      metaPreviousClose: meta.previousClose,
      metaRegularMarketChangePercent: meta.regularMarketChangePercent,
      validBars: activeBars.map((b) => ({ dateIso: b.dateIso, close: b.close })),
      splits,
    });

    const ema20Arr = calcEmaSeries(closes, Math.min(20, closes.length));
    const ema50Arr = calcEmaSeries(closes, Math.min(50, closes.length));
    const ema200Arr = calcEmaSeries(closes, Math.min(200, closes.length));
    const ema12Arr = calcEmaSeries(closes, Math.min(12, closes.length));
    const ema26Arr = calcEmaSeries(closes, Math.min(26, closes.length));
    const macdLine = ema12Arr.map((v, idx) => v - ema26Arr[idx]);
    const macdSigArr = calcEmaSeries(macdLine, Math.min(9, closes.length));

    const lastIdx = closes.length - 1;
    const ema20 = round2(ema20Arr[lastIdx]);
    const ema50 = round2(ema50Arr[lastIdx]);
    const ema200 = round2(ema200Arr[lastIdx]);
    const macd = round2(macdLine[lastIdx]);
    const macdSignal = round2(macdSigArr[lastIdx]);
    const macdHist = round2(macd - macdSignal);
    const rsi14 = calcRsi14(closes);
    const atr14 = calcAtr14(highs, lows, closes);

    const recentVols = volumes.slice(-21, -1).filter((v) => v > 0);
    const avgVolume20 =
      recentVols.length > 0
        ? Math.round(recentVols.reduce((a, b) => a + b, 0) / recentVols.length)
        : 0;
    const latestVolume = volumes[lastIdx] || avgVolume20;
    const recent3Vols = volumes.slice(-3).filter((v) => v > 0);
    const avg3Vol =
      recent3Vols.length > 0
        ? recent3Vols.reduce((a, b) => a + b, 0) / recent3Vols.length
        : latestVolume;
    const volumeRatio = avgVolume20 > 0 ? round2(Math.max(latestVolume, avg3Vol) / avgVolume20) : 1;

    const currency: '₹' = '₹';
    const avgTurnoverCr = round2((avgVolume20 * currentPrice) / 1e7);

    const low10 = round2(Math.min(...lows.slice(-10)));
    const high20 = round2(Math.max(...highs.slice(-20)));
    const low20 = round2(Math.min(...lows.slice(-20)));
    const low50 = round2(Math.min(...lows.slice(-50)));
    const high60 = round2(Math.max(...highs.slice(-60)));
    const low60 = round2(Math.min(...lows.slice(-60)));
    const high120 = round2(Math.max(...highs.slice(-120)));
    const low120 = round2(Math.min(...lows.slice(-120)));
    const recentYearHighs = highs.slice(-252);
    const recentYearLows = lows.slice(-252);
    const computed52WHigh = Math.max(...recentYearHighs, currentPrice);
    const computed52WLow = Math.min(...recentYearLows, currentPrice);
    // Reject Yahoo meta.fiftyTwoWeekHigh/Low if IRP-truncated or wildly inconsistent with split-adjusted bars
    const meta52WH =
      !cliffTruncated &&
      typeof meta.fiftyTwoWeekHigh === 'number' &&
      Number.isFinite(meta.fiftyTwoWeekHigh) &&
      meta.fiftyTwoWeekHigh > 0 &&
      meta.fiftyTwoWeekHigh / computed52WHigh >= 0.7 &&
      meta.fiftyTwoWeekHigh / computed52WHigh <= 1.4
        ? Math.max(meta.fiftyTwoWeekHigh, currentPrice)
        : computed52WHigh;
    const meta52WL =
      !cliffTruncated &&
      typeof meta.fiftyTwoWeekLow === 'number' &&
      Number.isFinite(meta.fiftyTwoWeekLow) &&
      meta.fiftyTwoWeekLow > 0 &&
      meta.fiftyTwoWeekLow / computed52WLow >= 0.7 &&
      meta.fiftyTwoWeekLow / computed52WLow <= 1.4
        ? Math.min(meta.fiftyTwoWeekLow, currentPrice)
        : computed52WLow;
    const fiftyTwoWeekHigh = round2(meta52WH);
    const fiftyTwoWeekLow = round2(meta52WL);
    const multiYearLookback = Math.min(highs.length, 756);
    const multiYearHigh = round2(Math.max(...highs.slice(-multiYearLookback), fiftyTwoWeekHigh, currentPrice));
    const drawdownFromHighPct =
      multiYearHigh > 0 ? Math.min(0, round2(((currentPrice - multiYearHigh) / multiYearHigh) * 100)) : 0;

    const ema200PrevIdx = Math.max(0, lastIdx - 60);
    const ema200Prev = ema200Arr[ema200PrevIdx] || ema200;
    const ema200SlopePct = ema200Prev > 0 ? round2(((ema200 - ema200Prev) / ema200Prev) * 100) : 0;

    const ret1W = pctReturn(closes, 5);
    const ret1M = pctReturn(closes, 21);
    const ret3M = pctReturn(closes, 63);
    const ret1Y = pctReturn(closes, Math.min(245, closes.length - 1));
    const lookback3Y = Math.min(735, closes.length - 1);
    const ret3Y = pctReturn(closes, lookback3Y);
    const ret3YLabel =
      closes.length >= 700
        ? '3 Years'
        : closes.length >= 460
          ? '2+ Years'
          : 'Since Listing';

    const provenTurnaround = ret1Y >= 30 && ret3M >= 10 && currentPrice > ema50 && ema200SlopePct > 1.5;
    const isMultiYearWeak =
      !provenTurnaround &&
      (ret3Y <= -12 ||
        (drawdownFromHighPct <= -35 && ret1Y < 18) ||
        (ret1Y <= -15 && ret3M <= 0 && currentPrice < ema200));

    const atrPct = currentPrice > 0 ? round2((atr14 / currentPrice) * 100) : 2.0;
    const avgWeeklyMovePct = calcAvgWeeklyMovePct(closes);
    const { pivotLows, pivotHighs } = extractPivotLevels(highs, lows, currentPrice);

    const recent15Bars = activeBars.slice(-15);
    const circuitLockCount15d = recent15Bars.reduce((acc, b) => {
      const locked =
        b.high > 0 &&
        Math.abs(b.high - b.low) <= 1e-4 &&
        Math.abs(b.high - b.close) <= 1e-4;
      return acc + (locked ? 1 : 0);
    }, 0);
    const isCircuitLocked = circuitLockCount15d >= 2;

    const asOfDate = new Date((meta.regularMarketTime || lastTs) * 1000)
      .toISOString()
      .slice(0, 10);
    const staleCheck = detectStaleMarketData(asOfDate);

    const metrics: ChartMetrics = {
      symbol: cleanSym,
      yahooSymbol,
      companyName: meta.longName || meta.shortName || BSE_SCRIP_CODE_MAP[cleanSym]?.companyName || cleanSym,
      exchange: resolvedExchange,
      currency,
      currentPrice,
      prevClose,
      dayChangePct,
      dayHigh: highs.length > 0 ? round2(highs[highs.length - 1]) : undefined,
      dayLow: lows.length > 0 ? round2(lows[lows.length - 1]) : undefined,
      asOfDate,
      fiftyTwoWeekHigh,
      fiftyTwoWeekLow,
      ema20,
      ema50,
      ema200,
      rsi14,
      macd,
      macdSignal,
      macdHist,
      atr14,
      atrPct,
      avgWeeklyMovePct,
      latestVolume,
      avgVolume20,
      volumeRatio,
      avgTurnoverCr,
      low10,
      high20,
      low20,
      low50,
      high60,
      low60,
      high120,
      low120,
      pivotLows,
      pivotHighs,
      ret1W,
      ret1M,
      ret3M,
      ret1Y,
      ret3Y,
      ret3YLabel,
      multiYearHigh,
      drawdownFromHighPct,
      ema200SlopePct,
      isMultiYearWeak,
      circuitLockCount15d,
      isCircuitLocked,
      isStale: staleCheck.isStale,
      staleWarning: staleCheck.staleWarning,
      chartUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(yahooSymbol)}/`,
    };
    chartMetricsCache.set(cacheKey, { data: metrics, ts: Date.now() });
    return metrics;
  } catch {
    return null;
  }
}

export async function resolveSymbolQuery(
  query: string,
  market: SwingMarket
): Promise<{ symbol: string; companyName: string; sector: string; market: SwingMarket } | null> {
  const clean = query.trim();
  if (!clean) return null;

  const hasExplicitBo = /\.BO$/i.test(clean);
  const hasExplicitNs = /\.NS$/i.test(clean);
  const upper = clean.toUpperCase().replace(/\.(NS|BO)$/i, '');
  const isSixDigitBseCode = /^\d{6}$/.test(upper);

  // 6-digit scrip codes (e.g. 500180) or explicit .BO belong strictly to BSE; explicit .NS belongs strictly to NSE
  const explicitExchange: SwingMarket | null =
    hasExplicitBo || isSixDigitBseCode ? 'BSE' : hasExplicitNs ? 'NSE' : null;
  const preferredMarket: SwingMarket = explicitExchange || market;

  if (isSixDigitBseCode && BSE_SCRIP_CODE_MAP[upper]) {
    const mapped = BSE_SCRIP_CODE_MAP[upper];
    return {
      symbol: upper,
      companyName: mapped.companyName,
      sector: mapped.sector,
      market: 'BSE',
    };
  }

  // Pass 1: Exact ticker match in local NSE + BSE catalogs (prevents "LT" matching "TRENT LTD." or "SBI" matching "SBILIFE")
  if (explicitExchange === 'BSE') {
    const exactBse = BSE_LIQUID_UNIVERSE.find((s) => s.symbol === upper);
    if (exactBse) {
      return { symbol: exactBse.symbol, companyName: exactBse.name, sector: exactBse.sector, market: 'BSE' };
    }
  } else {
    const exactNse = [...NIFTY_500_UNIVERSE, ...NIFTY_1000_HIGH_BETA_UNIVERSE].find(
      (s) => s.symbol === upper
    );
    if (exactNse) {
      return { symbol: exactNse.symbol, companyName: exactNse.name, sector: exactNse.sector, market: 'NSE' };
    }
    if (!explicitExchange) {
      const exactBse = BSE_LIQUID_UNIVERSE.find((s) => s.symbol === upper);
      if (exactBse) {
        return { symbol: exactBse.symbol, companyName: exactBse.name, sector: exactBse.sector, market: 'BSE' };
      }
    }
  }

  // Pass 2: Total All-India NSE + BSE Directory (5,150+ equities: exact symbol, BSE code, flagship brand aliases, & spelling correction)
  let spellMatch: Awaited<ReturnType<typeof findBestStockSpellingMatch>> = null;
  try {
    spellMatch = await findBestStockSpellingMatch(clean);
  } catch {
    spellMatch = null;
  }

  if (spellMatch) {
    if (explicitExchange === 'BSE' || isSixDigitBseCode) {
      return {
        symbol: spellMatch.bseCode || spellMatch.symbol,
        companyName: spellMatch.name,
        sector: spellMatch.sector || 'Equities',
        market: 'BSE',
      };
    }
    if (spellMatch.exchange === 'NSE') {
      return {
        symbol: spellMatch.symbol,
        companyName: spellMatch.name,
        sector: spellMatch.sector || 'Equities',
        market: 'NSE',
      };
    }
  }

  // Pass 3: Local catalog name substring fallback (only for 4+ char queries so short symbols aren't misrouted)
  if (upper.length >= 4) {
    if (explicitExchange === 'BSE') {
      const localBse = BSE_LIQUID_UNIVERSE.find((s) => s.name.toUpperCase().includes(upper));
      if (localBse) {
        return { symbol: localBse.symbol, companyName: localBse.name, sector: localBse.sector, market: 'BSE' };
      }
    } else {
      const localNse = [...NIFTY_500_UNIVERSE, ...NIFTY_1000_HIGH_BETA_UNIVERSE].find((s) =>
        s.name.toUpperCase().includes(upper)
      );
      if (localNse) {
        return { symbol: localNse.symbol, companyName: localNse.name, sector: localNse.sector, market: 'NSE' };
      }
      if (!explicitExchange) {
        const localBse = BSE_LIQUID_UNIVERSE.find((s) => s.name.toUpperCase().includes(upper));
        if (localBse) {
          return { symbol: localBse.symbol, companyName: localBse.name, sector: localBse.sector, market: 'BSE' };
        }
      }
    }
  }

  // Yahoo Finance Search API — respect explicit exchange; otherwise unify NSE (.NS primary) + BSE-only (.BO fallback)
  // If spelling correction found a BSE-listed stock outside Nifty 750, search Yahoo with the corrected symbol/name
  const yahooSearchTerm = spellMatch ? spellMatch.symbol : clean;
  try {
    const searchUrl = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
      yahooSearchTerm
    )}&quotesCount=10&newsCount=0`;
    const res = await trackedFetch(
      'yahoo',
      searchUrl,
      {
        headers: { 'User-Agent': 'Mozilla/5.0' },
      },
      { timeoutMs: 5000 }
    );
    if (res && res.ok) {
      const data = (await res.json()) as {
        quotes?: Array<{
          symbol?: string;
          shortname?: string;
          longname?: string;
          exchDisp?: string;
          sectorDisp?: string;
          quoteType?: string;
        }>;
      };
      const quotes = (data.quotes || []).filter((q) => q.quoteType === 'EQUITY' && q.symbol);
      const nsMatch = quotes.find((q) => q.symbol?.endsWith('.NS'));
      const boMatch = quotes.find((q) => q.symbol?.endsWith('.BO'));
      const preferred =
        explicitExchange === 'BSE'
          ? boMatch
          : explicitExchange === 'NSE'
            ? nsMatch
            : nsMatch || boMatch;

      if (preferred?.symbol) {
        const resolvedMkt: SwingMarket = preferred.symbol.endsWith('.BO') ? 'BSE' : 'NSE';
        return {
          symbol: isSixDigitBseCode
            ? upper
            : preferred.symbol.replace(/\.(NS|BO)$/i, '').toUpperCase(),
          companyName: preferred.longname || preferred.shortname || spellMatch?.name || preferred.symbol,
          sector: preferred.sectorDisp || spellMatch?.sector || 'Equities',
          market: resolvedMkt,
        };
      }
    }
  } catch {
    // ignore search error and fall back to spellMatch or raw upper symbol on preferred exchange
  }

  if (spellMatch) {
    return {
      symbol: spellMatch.bseCode || spellMatch.symbol,
      companyName: spellMatch.name,
      sector: spellMatch.sector || 'Equities',
      market: spellMatch.exchange,
    };
  }

  return {
    symbol: upper.replace(/[^A-Z0-9&-]/g, ''),
    companyName: clean,
    sector: 'Equities',
    market: preferredMarket,
  };
}

const SEVERE_RED_FLAG_WORDS = [
  'sebi ban',
  'sebi bars',
  'sebi penalty',
  'sebi fine',
  'sebi probe',
  'sebi action',
  'sebi raid',
  'sebi show cause',
  'sebi suspends',
  'sebi restricts',
  'fraud',
  'scam',
  'ed raid',
  'it raid',
  'tax raid',
  'cbi raid',
  'show cause notice',
  'loan default',
  'payment default',
  'insolvency',
  'bankruptcy',
  'forensic audit',
  'promoter sells stake',
  'auditor resigns',
  'cfo resigns',
  'ceo resigns',
  'md resigns',
  'trading suspended',
  'delisting',
];

const NEGATIVE_NEWS_WORDS = [
  ...SEVERE_RED_FLAG_WORDS,
  'downgrade',
  'sell rating',
  'target cut',
  'slump',
  'crash',
  'plunge',
  'tumbles',
  'loss widens',
  'net loss',
  'misses estimates',
  'profit drops',
  'profit falls',
  'profit declines',
  'revenue falls',
  'regulatory penalty',
  'imposed penalty',
  'fined',
  'strike',
  'plant halt',
  'weak results',
  'weak earnings',
  'demand order',
  'gst demand',
  'tax demand',
  'penalty order',
  'show cause',
  'tax notice',
  'gst notice',
  'adjudication order',
  'attachment order',
];

const POSITIVE_NEWS_WORDS = [
  'clears',
  'cleared',
  'approves',
  'approved',
  'approval',
  'nod',
  'allows',
  'launches',
  'order win',
  'order book',
  'order inflow',
  'wins order',
  'bags order',
  'new order',
  'mega order',
  'work order',
  'supply order',
  'export order',
  'defence order',
  'bagged',
  'bags',
  'contract',
  'upgrade',
  'buy rating',
  'outperform',
  'target raised',
  'profit rises',
  'profit jumps',
  'profit up',
  'revenue rises',
  'surge',
  'surges',
  'jumps',
  'rally',
  'rallies',
  'soars',
  'record',
  'all-time high',
  'all time high',
  '52-week high',
  '52 week high',
  'breakout',
  'expansion',
  'capex',
  'beats',
  'dividend',
  'buyback',
  'bonus',
  'partnership',
  'stake buy',
  'strong',
  'gains',
];

const BLOCKED_SOCIAL_NEWS_SOURCES = new Set([
  'facebook',
  'twitter',
  'x',
  'instagram',
  'reddit',
  'quora',
  'youtube',
  'telegram',
  'pinterest',
  'tiktok',
]);

export interface NewsSentimentSummary {
  items: StockNewsItem[];
  sources: GroundingSource[];
  hasNegativeRedFlag: boolean;
  positiveCount: number;
  negativeCount: number;
  neutralCount: number;
  sentimentLabel: 'Bullish' | 'Neutral' | 'Caution' | 'Negative';
  sentimentScore: number; // Real headline-derived score (3.5 to 9.2)
}

const newsCache = new Map<string, { data: NewsSentimentSummary; ts: number }>();

function decodeXml(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export async function fetchGoogleNews(
  symbol: string,
  companyName: string,
  market: SwingMarket
): Promise<NewsSentimentSummary> {
  const cacheKey = `${market}:${symbol.toUpperCase()}`;
  const cached = newsCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) {
    return cached.data;
  }

  const q =
    market === 'BSE'
      ? `${symbol} ${companyName.split(' ')[0]} BSE stock when:60d`
      : `${symbol} ${companyName.split(' ')[0]} NSE stock when:60d`;
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`;

  const emptySummary: NewsSentimentSummary = {
    items: [],
    sources: [],
    hasNegativeRedFlag: false,
    positiveCount: 0,
    negativeCount: 0,
    neutralCount: 0,
    sentimentLabel: 'Neutral',
    sentimentScore: 6.5,
  };

  try {
    const res = await fetch(rssUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return emptySummary;

    const xml = await res.text();
    const rawMatches = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 14);
    const parsedRaw = rawMatches
      .map((m) => {
        const block = m[1];
        const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
        const rawLink = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '';
        const rawDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '';
        const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || 'News';

        const title = decodeXml(rawTitle).replace(/\s+-\s+[^-]+$/, '');
        const sourceName = decodeXml(rawSource);
        const sourceKey = sourceName.toLowerCase().replace(/[^a-z0-9]/g, '');
        const link = decodeXml(rawLink);
        const dateObj = rawDate ? new Date(rawDate) : new Date();
        const ts = Number.isNaN(dateObj.getTime()) ? Date.now() : dateObj.getTime();
        const ageDays = Math.max(0, (Date.now() - ts) / (24 * 60 * 60 * 1000));
        return { title, sourceName, sourceKey, link, dateObj, ts, ageDays };
      })
      .filter(
        (entry) =>
          Boolean(entry.title) &&
          !BLOCKED_SOCIAL_NEWS_SOURCES.has(entry.sourceKey) &&
          entry.ageDays <= 90
      )
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 5);

    const items: StockNewsItem[] = [];
    const sources: GroundingSource[] = [];
    let hasNegativeRedFlag = false;
    let positiveCount = 0;
    let negativeCount = 0;
    let recentNegativeCount = 0;
    let neutralCount = 0;

    const matchesKeyword = (text: string, words: string[]) =>
      words.some((w) => {
        const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`\\b${escaped}\\b`, 'i').test(text);
      });

    for (let i = 0; i < parsedRaw.length; i++) {
      const { title, sourceName, link, dateObj, ageDays } = parsedRaw[i];
      const dateStr = Number.isNaN(dateObj.getTime())
        ? 'Recent'
        : dateObj.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

      let sentiment: 'Positive' | 'Neutral' | 'Negative' = 'Neutral';
      let importance = 6;

      const isSevere = matchesKeyword(title, SEVERE_RED_FLAG_WORDS);
      const isNegative = isSevere || matchesKeyword(title, NEGATIVE_NEWS_WORDS);
      const isPositive = !isSevere && matchesKeyword(title, POSITIVE_NEWS_WORDS);
      const isRecentForAlert = ageDays <= 45;

      if (isSevere) {
        sentiment = 'Negative';
        importance = 9;
        negativeCount++;
        if (isRecentForAlert) {
          recentNegativeCount++;
          hasNegativeRedFlag = true;
        }
      } else if (isNegative && !isPositive) {
        sentiment = 'Negative';
        importance = 8;
        negativeCount++;
        if (isRecentForAlert) {
          recentNegativeCount++;
        }
      } else if (isPositive) {
        sentiment = 'Positive';
        importance = 7;
        positiveCount++;
      } else {
        neutralCount++;
      }

      items.push({
        title,
        date: dateStr,
        summary: `${sourceName}: ${title}`,
        importance,
        sentiment,
      });
      if (link) {
        sources.push({
          index: i + 1,
          title,
          uri: link,
          domain: sourceName.toLowerCase().replace(/\s+/g, '') || 'news.google.com',
        });
      }
    }

    // Multiple recent (<=45d) negative headlines without offsetting positives trigger caution red flag
    if (recentNegativeCount >= 2 && recentNegativeCount > positiveCount) {
      hasNegativeRedFlag = true;
    }

    // Quantitative headline sentiment score (3.5 to 9.2)
    let sentimentScore = items.length > 0 ? 6.8 : 6.5;
    sentimentScore += Math.min(2.2, positiveCount * 0.8);
    sentimentScore -= negativeCount * 1.35;
    if (hasNegativeRedFlag) sentimentScore -= 0.7;
    sentimentScore = round2(Math.max(3.5, Math.min(9.2, sentimentScore)));

    const sentimentLabel: NewsSentimentSummary['sentimentLabel'] =
      hasNegativeRedFlag || negativeCount > positiveCount
        ? recentNegativeCount >= 2 || hasNegativeRedFlag
          ? 'Negative'
          : 'Caution'
        : positiveCount > 0 && negativeCount === 0
          ? 'Bullish'
          : 'Neutral';

    const result: NewsSentimentSummary = {
      items,
      sources,
      hasNegativeRedFlag,
      positiveCount,
      negativeCount,
      neutralCount,
      sentimentLabel,
      sentimentScore,
    };
    newsCache.set(cacheKey, { data: result, ts: Date.now() });
    return result;
  } catch {
    return emptySummary;
  }
}

export function fmtCurrency(val: number, curr: '₹' = '₹'): string {
  return `${curr}${val.toLocaleString('en-IN', {
    maximumFractionDigits: 2,
  })}`;
}

export function buildSectionRiskLevels(
  m: ChartMetrics,
  section: TradingSection,
  _universe: UniverseMode = 'nifty500'
): SectionRiskSnapshot {
  return computeProRiskLevels(m, section);
}

export function evaluateCandidate(
  stock: UniverseStock,
  m: ChartMetrics,
  benchRet1M: number,
  benchRet3M: number,
  section: TradingSection,
  market: SwingMarket,
  universe: UniverseMode = 'nifty500',
  f?: LiveFundamentals | null
): {
  score: number;
  passCount: number;
  hdRating: number;
  parameters: ParameterCheck[];
  angleScores: {
    technical: number;
    priceAction: number;
    fundamentals: number;
    safety: number;
  };
} {
  const isNifty1000 = market === 'NSE' && universe === 'nifty1000';
  const universeLabel =
    market === 'NSE'
      ? isNifty1000
        ? 'Nifty 1000 (High Risk)'
        : 'Nifty 500 (Low Risk)'
      : 'BSE Liquid';
  const rs1M = round2(m.ret1M - benchRet1M);
  const rs3M = round2(m.ret3M - benchRet3M);
  const distFrom52High = m.fiftyTwoWeekHigh > 0 ? round2(((m.fiftyTwoWeekHigh - m.currentPrice) / m.fiftyTwoWeekHigh) * 100) : 15;
  const above20 = m.currentPrice >= m.ema20;
  const above50 = m.currentPrice >= m.ema50;
  const above200 = m.currentPrice >= m.ema200;
  const goldenAlign = above50 && above200 && m.ema50 >= m.ema200 * 0.99 && m.ema200SlopePct > -0.5;
  const isFin = isFinancialSector(stock.sector, stock.name || m.companyName);
  const isIlliquid = market === 'BSE' ? m.avgTurnoverCr < 1.5 : m.avgTurnoverCr < 5;

  // Step 9: Sector-Specific Fundamental Filter (Banking ignores distorted Sales Growth; zero fabricated fallbacks!)
  const revG = f?.revenueGrowthPct ?? null;
  const earnG = f?.earningsGrowthPct ?? null;
  const roePct = f?.roePct ?? null;
  const pb = f?.priceToBook ?? null;
  const dte = f?.debtToEquityRatio ?? null;
  const pe = f?.trailingPe ?? null;

  const hasLiveGrowth = isFin
    ? Boolean(f && (earnG !== null || roePct !== null || pb !== null))
    : Boolean(f && (revG !== null || earnG !== null));

  const growthStatus: ParameterStatus = isFin
    ? earnG !== null
      ? earnG >= 8
        ? 'pass'
        : earnG < -10
          ? 'fail'
          : 'caution'
      : roePct !== null
        ? roePct >= 14 && (pb === null || pb <= 3.8)
          ? 'pass'
          : roePct < 8
            ? 'fail'
            : 'caution'
        : 'caution'
    : hasLiveGrowth
      ? (earnG !== null && earnG >= 8) || (revG !== null && revG >= 10 && (earnG === null || earnG >= 0))
        ? 'pass'
        : (earnG !== null && earnG < -12) || (revG !== null && revG < -8)
          ? 'fail'
          : 'caution'
      : 'caution';

  const growthValueText = isFin
    ? [
        earnG !== null ? `PAT ${earnG >= 0 ? '+' : ''}${earnG.toFixed(1)}%` : '',
        roePct !== null ? `ROE ${roePct.toFixed(1)}%` : '',
        pb !== null ? `P/B ${pb.toFixed(2)}x` : '',
      ]
        .filter(Boolean)
        .join(' · ') || DATA_NOT_AVAILABLE
    : hasLiveGrowth
      ? [
          revG !== null ? `Sales ${revG >= 0 ? '+' : ''}${revG.toFixed(1)}%` : '',
          earnG !== null ? `PAT ${earnG >= 0 ? '+' : ''}${earnG.toFixed(1)}%` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : DATA_NOT_AVAILABLE;

  const growthNoteText = isFin
    ? hasLiveGrowth
      ? growthStatus === 'pass'
        ? 'Banking/Finance filter: PAT Growth, ROE aur P/B healthy hai (raw Sales Growth ignored).'
        : growthStatus === 'fail'
          ? 'Banking earnings / ROE pressure dikh raha hai — NPA aur NIM verify karein.'
          : 'Moderate banking growth — quarterly PAT, ROE & asset quality track karein.'
      : `${DATA_NOT_AVAILABLE} — live bank filing verify karein (raw Sales Growth ignored).`
    : hasLiveGrowth
      ? growthStatus === 'pass'
        ? 'Live quarterly sales & profit growth strong hai.'
        : growthStatus === 'fail'
          ? 'Live quarterly earnings slowdown / contraction dikh raha hai.'
          : 'Moderate quarterly growth — next result track karein.'
      : `${DATA_NOT_AVAILABLE} — latest quarterly results verify karein.`;

  const hasLiveRoeOrPe = isFin
    ? Boolean(f && (roePct !== null || pb !== null || earnG !== null))
    : Boolean(f && (roePct !== null || dte !== null || pe !== null));

  const debtBad = !isFin && dte !== null && dte > 1.5;
  const debtGood = isFin || dte === null || dte <= 0.8;
  const roeStatus: ParameterStatus = isFin
    ? hasLiveRoeOrPe
      ? (roePct !== null && roePct >= 14 && (pb === null || pb <= 4.0)) ||
        (roePct === null && pb !== null && pb > 0 && pb <= 3.0 && (earnG === null || earnG >= 8))
        ? 'pass'
        : (roePct !== null && roePct < 8) || (pb !== null && pb > 5.5)
          ? 'fail'
          : 'caution'
      : 'caution'
    : hasLiveRoeOrPe
      ? (roePct !== null && roePct >= 14 && debtGood) || (roePct === null && debtGood && pe !== null && pe > 0 && pe <= 55)
        ? 'pass'
        : (roePct !== null && roePct < 7) || debtBad
          ? 'fail'
          : 'caution'
      : 'caution';

  const roeValueText = isFin
    ? [
        roePct !== null ? `ROE ${roePct.toFixed(1)}%` : '',
        pb !== null ? `P/B ${pb.toFixed(2)}x` : '',
        earnG !== null ? `PAT ${earnG >= 0 ? '+' : ''}${earnG.toFixed(1)}%` : '',
      ]
        .filter(Boolean)
        .join(' · ') || DATA_NOT_AVAILABLE
    : hasLiveRoeOrPe
      ? [
          roePct !== null ? `ROE ${roePct.toFixed(1)}%` : '',
          dte !== null ? `D/E ${dte.toFixed(2)}x` : '',
          pe !== null ? `P/E ${pe.toFixed(1)}` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : DATA_NOT_AVAILABLE;

  const roeNoteText = hasLiveRoeOrPe
    ? roeStatus === 'pass'
      ? isFin
        ? 'Banking/Finance ROE, PAT aur Price/Book quality strong hai.'
        : 'Live balance sheet quality aur capital efficiency healthy hai.'
      : roeStatus === 'fail'
        ? isFin
          ? 'Low ROE ya stretched P/B valuation detect hua hai.'
          : 'Low ROE ya high debt-to-equity risk detect hua hai.'
        : 'Average ROE/valuation — risk sizing moderate rakhein.'
    : `${DATA_NOT_AVAILABLE} — verify live ROE & fundamentals before sizing up.`;

  // Real quantitative Fundamental Score (3.5 to 9.6) — Missing data stays strictly neutral (5.4, never inflated)
  const hasCoreFundamentals = Boolean(
    f &&
      (roePct !== null ||
        earnG !== null ||
        (isFin ? pb !== null : revG !== null || dte !== null || pe !== null))
  );
  let fundScore = 5.4;
  if (f && hasCoreFundamentals) {
    let fs = 5.4;
    if (roePct !== null) {
      if (roePct >= 20) fs += 1.6;
      else if (roePct >= 14) fs += 1.15;
      else if (roePct >= 10) fs += 0.45;
      else if (roePct < 7) fs -= 1.2;
    }
    if (earnG !== null) {
      if (earnG >= 18) fs += 1.2;
      else if (earnG >= 8) fs += 0.7;
      else if (earnG < -10) fs -= 1.2;
    }
    if (isFin) {
      if (pb !== null && pb > 0) {
        if (pb <= 2.6) fs += 0.9;
        else if (pb <= 3.6) fs += 0.45;
        else if (pb > 5.0) fs -= 0.9;
      }
      if (f.returnOnAssetsPct !== null && f.returnOnAssetsPct !== undefined) {
        if (f.returnOnAssetsPct >= 1.5) fs += 0.5;
        else if (f.returnOnAssetsPct < 0.7) fs -= 0.7;
      }
    } else {
      if (revG !== null) {
        if (revG >= 15) fs += 0.7;
        else if (revG >= 6) fs += 0.35;
        else if (revG < -5) fs -= 0.7;
      }
      if (dte !== null) {
        if (dte <= 0.4) fs += 0.6;
        else if (dte <= 0.9) fs += 0.2;
        else if (dte > 1.5) fs -= 1.1;
      }
      if (f.profitMarginPct !== null) {
        if (f.profitMarginPct >= 15) fs += 0.4;
        else if (f.profitMarginPct < 3) fs -= 0.6;
      }
    }
    fundScore = round2(Math.max(3.5, Math.min(9.6, fs)));
  }

  // Parameter checks aligned directly to exact section blueprint
  const parameters: ParameterCheck[] = [];

  if (section === 'short_term') {
    const minTurnover = market === 'NSE' ? (isNifty1000 ? 5 : 15) : 3;
    const liqOk = m.avgTurnoverCr >= minTurnover;
    parameters.push({
      category: 'Safety',
      name: `${universeLabel} & Liquidity`,
      value: `${market === 'NSE' ? (isNifty1000 ? 'Nifty 1000' : 'Nifty 500') : 'BSE Liquid'} · ₹${m.avgTurnoverCr.toFixed(1)} Cr/day`,
      status: liqOk ? 'pass' : 'caution',
      note: liqOk
        ? isNifty1000
          ? 'High-beta Nifty 1000 growth stock — fast move, strict SL zaroori.'
          : 'Liquid institutional stock — clean entry/exit possible.'
        : 'Moderate turnover — limit order use karein.',
    });

    parameters.push({
      category: 'Fundamental',
      name: isFin ? 'Banking PAT, ROE & P/B Quality' : 'Quarterly Sales & Profit',
      value: growthValueText,
      status: growthStatus,
      note: growthNoteText,
    });

    const emaStatus: ParameterStatus = goldenAlign ? 'pass' : above50 || above200 ? 'caution' : 'fail';
    parameters.push({
      category: 'Technical',
      name: '50 & 200 EMA Alignment',
      value: `50E ${fmtCurrency(m.ema50, m.currency)} · 200E ${fmtCurrency(m.ema200, m.currency)}`,
      status: emaStatus,
      note:
        emaStatus === 'pass'
          ? 'Price 50 EMA aur 200 EMA dono ke upar strong uptrend me hai.'
          : emaStatus === 'caution'
            ? 'Mixed EMA alignment — breakout confirmation zaroori.'
            : 'Price 50/200 EMA ke neeche — weak trend.',
    });

    const rsStatus: ParameterStatus = rs3M > 2 || rs1M > 1.5 ? 'pass' : rs3M > -3 ? 'caution' : 'fail';
    parameters.push({
      category: 'Technical',
      name: 'Relative Strength vs Nifty 50',
      value: `1M ${rs1M >= 0 ? '+' : ''}${rs1M}% · 3M ${rs3M >= 0 ? '+' : ''}${rs3M}%`,
      status: rsStatus,
      note:
        rsStatus === 'pass'
          ? 'Nifty 50 benchmark se clearly outperform kar raha hai.'
          : 'Index ke barabar ya thoda slow move kar raha hai.',
    });

    const nearBreakout = distFrom52High <= (isNifty1000 ? 18 : 14) && m.currentPrice >= m.low20 * 1.02;
    const baseStatus: ParameterStatus = nearBreakout && above20 ? 'pass' : distFrom52High <= 26 ? 'caution' : 'fail';
    parameters.push({
      category: 'Price Action',
      name: 'Weekly Base Breakout',
      value: `${distFrom52High}% below 52W High (${fmtCurrency(m.fiftyTwoWeekHigh, m.currency)})`,
      status: baseStatus,
      note:
        baseStatus === 'pass'
          ? '52-week high zone ke paas strong base & breakout structure.'
          : 'Base build ho raha hai — resistance ke paas patience rakhein.',
    });

    const rsiUpper = isNifty1000 ? 74 : 70;
    const rsiSweet = m.rsi14 >= 48 && m.rsi14 <= rsiUpper;
    const rsiOverbought = m.rsi14 > (isNifty1000 ? 78 : 75);
    const volGood = m.volumeRatio >= 0.95;
    const rsiStatus: ParameterStatus =
      rsiSweet && volGood ? 'pass' : rsiOverbought || m.rsi14 < 38 ? 'fail' : 'caution';
    parameters.push({
      category: 'Technical',
      name: 'RSI (14) & Volume Accumulation',
      value: `RSI ${m.rsi14} · Vol ${m.volumeRatio}x avg`,
      status: rsiStatus,
      note:
        rsiStatus === 'pass'
          ? `Healthy momentum zone (48–${rsiUpper}) with steady buying volume.`
          : rsiOverbought
            ? 'RSI overbought trap zone — pullback ka wait karein.'
            : 'Volume ya RSI abhi neutral zone me hai.',
    });

    parameters.push({
      category: 'Fundamental',
      name: 'ROE / ROCE & Debt Check',
      value: roeValueText,
      status: roeStatus,
      note: roeNoteText,
    });

    const stRiskStatus: ParameterStatus =
      !m.isMultiYearWeak && m.macdHist >= -0.3 && m.atrPct <= 5.0
        ? 'pass'
        : m.isMultiYearWeak || m.atrPct > 6.5
          ? 'fail'
          : 'caution';
    parameters.push({
      category: 'Safety',
      name: 'MACD Momentum & Risk:Reward',
      value: `MACD Hist ${m.macdHist >= 0 ? '+' : ''}${m.macdHist} · ATR ${m.atrPct.toFixed(1)}%/d`,
      status: stRiskStatus,
      note:
        stRiskStatus === 'pass'
          ? 'Positive momentum + controlled daily volatility ke saath clean chart support SL & R:R.'
          : m.isMultiYearWeak
            ? 'Multi-year weak trend — upside follow-through risk high.'
            : 'Moderate momentum / volatility — strict SL & disciplined sizing rakhein.',
    });
  } else if (section === 'long_term') {
    // Dedicated 8-check LONG TERM (> 1 Year) Fundamental Compounder & Valuation Audit
    const valuation = computeFundamentalFairValue(m, f ?? null, stock.sector, stock.name || m.companyName);
    const distAbove200Pct =
      m.ema200 > 0 ? round2(((m.currentPrice - m.ema200) / m.ema200) * 100) : 0;

    // 1. Live Profit / Compounding (Banking ignores raw Sales Growth)
    const ltGrowthStatus: ParameterStatus = isFin
      ? earnG !== null
        ? earnG >= 10
          ? 'pass'
          : earnG < -10
            ? 'fail'
            : 'caution'
        : growthStatus
      : hasLiveGrowth
        ? (earnG !== null && earnG >= 10) || (revG !== null && revG >= 10 && (earnG === null || earnG >= 0))
          ? 'pass'
          : (earnG !== null && earnG < -10) || (revG !== null && revG < -6)
            ? 'fail'
            : 'caution'
        : 'caution';
    parameters.push({
      category: 'Fundamental',
      name: isFin ? 'Banking PAT & P/B Compounding' : 'Sales & Profit Compounding',
      value: growthValueText,
      status: ltGrowthStatus,
      note: isFin
        ? ltGrowthStatus === 'pass'
          ? 'Banking/Finance PAT growth aur P/B healthy hai (raw Sales Growth ignored).'
          : ltGrowthStatus === 'fail'
            ? 'Banking earnings contraction dikh raha hai — NPA/NIM verify karein.'
            : 'Moderate banking growth — quarterly PAT & asset quality track karein.'
        : ltGrowthStatus === 'pass'
          ? 'Long-term wealth compounding ke liye strong sales & profit growth.'
          : ltGrowthStatus === 'fail'
            ? 'Earnings contraction dikh raha hai — long-term conviction weak.'
            : 'Moderate growth — agle 1–2 quarter ke results track karein.',
    });

    // 2. ROE Capital Efficiency (>= 15%)
    const ltRoeStatus: ParameterStatus =
      roePct !== null
        ? roePct >= (isFin ? 14 : 15)
          ? 'pass'
          : roePct < 9
            ? 'fail'
            : 'caution'
        : 'caution';
    parameters.push({
      category: 'Fundamental',
      name: isFin ? 'Banking ROE & P/B Efficiency' : 'ROE Capital Efficiency (>= 15%)',
      value:
        roePct !== null
          ? isFin && pb !== null
            ? `ROE ${roePct.toFixed(1)}% · P/B ${pb.toFixed(2)}x`
            : `ROE ${roePct.toFixed(1)}%`
          : DATA_NOT_AVAILABLE,
      status: ltRoeStatus,
      note:
        ltRoeStatus === 'pass'
          ? 'High return on equity — durable business compounding efficiency.'
          : ltRoeStatus === 'fail'
            ? 'ROE 9% se kam hai — capital efficiency weak.'
            : roePct === null
              ? `${DATA_NOT_AVAILABLE} — live ROE exchange filing me check karein.`
              : 'Average ROE — sector leader efficiency check karein.',
    });

    // 3. Balance Sheet & Profit Margin / Asset Quality
    const pm = f?.profitMarginPct ?? null;
    const roa = f?.returnOnAssetsPct ?? null;
    const bsStatus: ParameterStatus = isFin
      ? roa !== null
        ? roa >= 1.2
          ? 'pass'
          : roa < 0.6
            ? 'fail'
            : 'caution'
        : pm !== null
          ? pm >= 12
            ? 'pass'
            : pm < 5
              ? 'fail'
              : 'caution'
          : 'caution'
      : debtBad || (pm !== null && pm < 3)
        ? 'fail'
        : debtGood && (pm === null || pm >= 9)
          ? 'pass'
          : 'caution';
    parameters.push({
      category: 'Fundamental',
      name: isFin ? 'Asset Quality (ROA / P/B)' : 'Debt-to-Equity & Margin Health',
      value: isFin
        ? [
            roa !== null ? `ROA ${roa.toFixed(2)}%` : '',
            pb !== null ? `P/B ${pb.toFixed(2)}x` : '',
            pm !== null ? `Net Margin ${pm.toFixed(1)}%` : '',
          ]
            .filter(Boolean)
            .join(' · ') || DATA_NOT_AVAILABLE
        : [
            dte !== null ? `D/E ${dte.toFixed(2)}x` : '',
            pm !== null ? `Net Margin ${pm.toFixed(1)}%` : '',
          ]
            .filter(Boolean)
            .join(' · ') || DATA_NOT_AVAILABLE,
      status: bsStatus,
      note:
        bsStatus === 'pass'
          ? isFin
            ? 'Healthy banking asset quality / return profile.'
            : 'Clean balance sheet aur strong operating margin moat.'
          : bsStatus === 'fail'
            ? isFin
              ? 'Weak ROA / margin profile — NPA & CAR verify karein.'
              : 'High debt ya patla profit margin — long-term risk high.'
            : 'Moderate profile — quarterly filing aur cash flow / NPA verify karein.',
    });

    // 4. Valuation Comfort (P/E vs Fair Value Upside)
    const valStatus: ParameterStatus =
      pe !== null
        ? (valuation.upsidePct >= 0 && pe <= 55) || (pe > 0 && pe <= 34 && valuation.upsidePct >= -5)
          ? 'pass'
          : (pe > 68 && valuation.upsidePct < -8) || valuation.upsidePct < -22
            ? 'fail'
            : 'caution'
        : valuation.upsidePct >= 5
          ? 'pass'
          : 'caution';
    parameters.push({
      category: 'Fundamental',
      name: 'Valuation Comfort (P/E & Fair Value)',
      value: `${pe !== null ? `P/E ${pe.toFixed(1)}x · ` : ''}FV ${fmtCurrency(valuation.fairValue, m.currency)} (${valuation.upsidePct >= 0 ? '+' : ''}${valuation.upsidePct}%)`,
      status: valStatus,
      note:
        valStatus === 'pass'
          ? `Reasonable long-term entry valuation (${valuation.basisLabel}).`
          : valStatus === 'fail'
            ? 'Expensive bubble valuation zone — deep pullback ya SIP wait karein.'
            : 'Fairly valued — staggered SIP accumulation better rahega.',
    });

    // 5. 50 & 200 DMA Structural Accumulation Zone (avoids chasing overextended >28% above 200 DMA)
    const accZoneGood = above200 && distAbove200Pct <= 24;
    const accOverextended = distAbove200Pct > 32;
    const ltEmaStatus: ParameterStatus = accZoneGood
      ? 'pass'
      : accOverextended || m.currentPrice < m.ema200 * 0.9
        ? 'fail'
        : 'caution';
    parameters.push({
      category: 'Price Action',
      name: '50 & 200 DMA Accumulation Zone',
      value: `200D ${fmtCurrency(m.ema200, m.currency)} (${distAbove200Pct >= 0 ? '+' : ''}${distAbove200Pct}%)`,
      status: ltEmaStatus,
      note:
        ltEmaStatus === 'pass'
          ? 'Long-term 200 DMA uptrend me healthy accumulation zone hai.'
          : accOverextended
            ? '200 DMA se bahut zyada stretched hai — dip par accumulate karein.'
            : '200 DMA ke aaspaas base confirmation ka wait karein.',
    });

    // 6. Multi-Year Structural Compounding Trend (1Y & 3Y / Since Listing)
    const ret1YStatus: ParameterStatus =
      !m.isMultiYearWeak && m.ret1Y >= 12 && m.ret3Y >= 15 && above200
        ? 'pass'
        : m.isMultiYearWeak || m.ret1Y < -15
          ? 'fail'
          : 'caution';
    parameters.push({
      category: 'Technical',
      name: `Multi-Year Trend (1Y & ${m.ret3YLabel})`,
      value: `1Y ${m.ret1Y >= 0 ? '+' : ''}${m.ret1Y}% · ${m.ret3YLabel} ${m.ret3Y >= 0 ? '+' : ''}${m.ret3Y}%`,
      status: ret1YStatus,
      note:
        ret1YStatus === 'pass'
          ? 'Steady multi-year structural uptrend aur wealth compounding confirm hai.'
          : ret1YStatus === 'fail'
            ? `Multi-year trend weak hai (${m.ret3YLabel} ${m.ret3Y}%, peak se ${m.drawdownFromHighPct}%) — chronic laggard avoid karein.`
            : 'Consolidating base — clear multi-quarter breakout ka wait karein.',
    });

    // 7. Peak Drawdown & Structural Stability Shield
    const ltDrawdownStatus: ParameterStatus =
      m.drawdownFromHighPct >= -20 && m.ema200SlopePct > 0
        ? 'pass'
        : m.drawdownFromHighPct <= -35 || m.isMultiYearWeak
          ? 'fail'
          : 'caution';
    parameters.push({
      category: 'Safety',
      name: 'Peak Drawdown & Structural Shield',
      value: `${m.drawdownFromHighPct}% vs Peak (${fmtCurrency(m.multiYearHigh, m.currency)})`,
      status: ltDrawdownStatus,
      note:
        ltDrawdownStatus === 'pass'
          ? 'Stock apne multi-year high ke kareeb resilient compounder structure me hai.'
          : ltDrawdownStatus === 'fail'
            ? 'Peak se heavy drawdown — chronic value-trap risk, turnaround confirmation wait karein.'
            : 'Moderate pullback from peak — staggered accumulation discipline rakhein.',
    });

    // 8. Institutional Liquidity & Long-Term Safety
    const ltLiqOk = m.avgTurnoverCr >= (market === 'BSE' ? 2 : isNifty1000 ? 8 : 20);
    parameters.push({
      category: 'Safety',
      name: `${universeLabel} & Thesis Safety`,
      value: `${market === 'NSE' ? (isNifty1000 ? 'Nifty 1000' : 'Nifty 500') : 'BSE Liquid'} · ₹${m.avgTurnoverCr.toFixed(1)} Cr/day`,
      status: ltLiqOk && !debtBad ? 'pass' : debtBad ? 'fail' : 'caution',
      note: ltLiqOk
        ? 'Strong institutional liquidity aur clear 200 DMA thesis-invalidation level.'
        : 'Moderate daily liquidity — staggered buying karein.',
    });
  } else if (section === 'mtf') {
    // Dedicated 8-check MTF (<= 14 Days) High-Liquidity Immediate Momentum Audit
    const mtfInfo = computeDynamicMtfLeverage(m, stock.mtf, f);
    const mtfRisk = buildSectionRiskLevels(m, 'mtf', universe);
    const distAbove20Pct =
      m.ema20 > 0 ? round2(((m.currentPrice - m.ema20) / m.ema20) * 100) : 0;
    const distFrom20High =
      m.high20 > 0 ? round2(((m.high20 - m.currentPrice) / m.high20) * 100) : 10;

    // 1. Group-1 MTF Liquidity & Dynamic Margin Tier
    const mtfTurnoverText = `₹${m.avgTurnoverCr.toFixed(0)} Cr/d`;
    const mtfPassMinTurnover = market === 'NSE' ? 35 : 5;
    parameters.push({
      category: 'Safety',
      name: 'Group-1 MTF Liquidity & Margin Tier',
      value: `${mtfInfo.label} · ${mtfTurnoverText}`,
      status:
        mtfInfo.eligible && m.avgTurnoverCr >= mtfPassMinTurnover
          ? 'pass'
          : mtfInfo.eligible
            ? 'caution'
            : 'fail',
      note: mtfInfo.eligible
        ? `ATR ${m.atrPct.toFixed(1)}%/d ke hisab se ${mtfInfo.leverageNum}x safe MTF margin tier.`
        : 'MTF eligibility ya liquidity criteria pass nahi — Cash Only.',
    });

    // 2. 20 EMA Immediate Control (not chasing >7.5% above 20 EMA)
    const ema20Ok = above20 && distAbove20Pct <= 7.5;
    parameters.push({
      category: 'Technical',
      name: '20 EMA Immediate Control',
      value: `20E ${fmtCurrency(m.ema20, m.currency)} (${distAbove20Pct >= 0 ? '+' : ''}${distAbove20Pct}%)`,
      status: ema20Ok ? 'pass' : !above20 || distAbove20Pct > 11 ? 'fail' : 'caution',
      note: ema20Ok
        ? 'Price rising 20 EMA ke upar tight control me hai — tight SL possible.'
        : distAbove20Pct > 7.5
          ? '20 EMA se door bhaag chuka hai — MTF leverage me dip wait karein.'
          : '20 EMA ke neeche MTF long avoid karein.',
    });

    // 3. Immediate 1W Breakout Impulse (no dead/sideways stocks!)
    const impulsePass = m.ret1W >= 0.8 && distFrom20High <= 5.5;
    parameters.push({
      category: 'Price Action',
      name: 'Immediate 1W Breakout Impulse',
      value: `1W ${m.ret1W >= 0 ? '+' : ''}${m.ret1W}% · ${distFrom20High}% from 20D High`,
      status: impulsePass ? 'pass' : m.ret1W < -2.5 ? 'fail' : 'caution',
      note: impulsePass
        ? 'Immediate momentum active hai — sideways interest-burn trap nahi.'
        : 'Immediate breakout speed abhi slow hai — breakout candle wait karein.',
    });

    // 4. RSI (14) MTF Sweet Spot (52-70)
    const mtfRsiStatus: ParameterStatus =
      m.rsi14 >= 52 && m.rsi14 <= 70 ? 'pass' : m.rsi14 > 75 || m.rsi14 < 42 ? 'fail' : 'caution';
    parameters.push({
      category: 'Technical',
      name: 'RSI (14) MTF Sweet Spot',
      value: `RSI ${m.rsi14}`,
      status: mtfRsiStatus,
      note:
        mtfRsiStatus === 'pass'
          ? '52–70 fast momentum zone — overextended reversal risk kam.'
          : 'RSI overbought (>75) ya weak — leveraged trade me avoid karein.',
    });

    // 5. Volume Breakout Confirmation
    const mtfVolStatus: ParameterStatus =
      m.volumeRatio >= 1.15 ? 'pass' : m.volumeRatio >= 0.88 ? 'caution' : 'fail';
    parameters.push({
      category: 'Technical',
      name: 'Volume Breakout Confirmation',
      value: `${m.volumeRatio}x of 20-day avg`,
      status: mtfVolStatus,
      note:
        mtfVolStatus === 'pass'
          ? 'Strong buying volume breakout ko back kar raha hai.'
          : 'Average volume — sharp move ke liye volume spike dekhein.',
    });

    // 6. MACD Positive Impulse
    const mtfMacdStatus: ParameterStatus =
      m.macdHist > 0 ? 'pass' : m.macd >= m.macdSignal * 0.99 ? 'caution' : 'fail';
    parameters.push({
      category: 'Technical',
      name: 'MACD Bullish Impulse',
      value: `MACD ${m.macd} (Hist ${m.macdHist >= 0 ? '+' : ''}${m.macdHist})`,
      status: mtfMacdStatus,
      note: mtfMacdStatus === 'pass' ? 'Positive bullish MACD momentum active.' : 'MACD impulse abhi weak/flat hai.',
    });

    // 7. Volatility & Gap-Risk Safety (ATR Discipline for Leverage)
    const mtfVolRiskStatus: ParameterStatus =
      m.atrPct >= 1.2 && m.atrPct <= 4.2 && !m.isMultiYearWeak
        ? 'pass'
        : m.atrPct > 5.5 || m.isMultiYearWeak
          ? 'fail'
          : 'caution';
    parameters.push({
      category: 'Safety',
      name: 'Volatility & Leverage Gap Safety',
      value: `ATR ${m.atrPct.toFixed(1)}%/d · 1D ${m.dayChangePct >= 0 ? '+' : ''}${m.dayChangePct}%`,
      status: mtfVolRiskStatus,
      note:
        mtfVolRiskStatus === 'pass'
          ? 'Controlled daily ATR — leveraged MTF trade me sudden margin-call risk kam.'
          : mtfVolRiskStatus === 'fail'
            ? 'High daily volatility ya weak multi-year trend — leveraged MTF avoid karein.'
            : 'Moderate volatility — lower leverage aur tight SL follow karein.',
    });

    // 8. Upside vs 14-Day MTF Interest Cost Coverage
    const t1UpsidePct =
      m.currentPrice > 0 ? round2(((mtfRisk.target1 - m.currentPrice) / m.currentPrice) * 100) : 0;
    const fundedFraction = mtfInfo.leverageNum > 1 ? 1 - 1 / mtfInfo.leverageNum : 0;
    const est14dInterestPct = round2(fundedFraction * (14 / 365) * mtfRisk.expiryDays);
    const interestCovered = t1UpsidePct >= Math.max(3.5, est14dInterestPct * 8);
    parameters.push({
      category: 'Safety',
      name: 'Upside vs MTF Interest Cost',
      value: `T1 +${t1UpsidePct}% vs ~${est14dInterestPct}% (${mtfRisk.expiryDays}d int.)`,
      status: interestCovered ? 'pass' : t1UpsidePct >= 2.5 ? 'caution' : 'fail',
      note: interestCovered
        ? `Target 1 easily MTF interest (~${est14dInterestPct}%) se 8x+ zyada cover karta hai.`
        : 'Upside margin MTF interest ke muqable kam hai — cash trade better.',
    });
  } else {
    // Dedicated 8-check SWING TRADING (<= 1 Month) Fast Breakout / Pullback Audit
    const distAbove20Pct =
      m.ema20 > 0 ? round2(((m.currentPrice - m.ema20) / m.ema20) * 100) : 0;
    const distFrom20High =
      m.high20 > 0 ? round2(((m.high20 - m.currentPrice) / m.high20) * 100) : 10;

    // 1. 20 & 50 EMA Swing Alignment
    const swingEmaStatus: ParameterStatus =
      above20 && above50 && distAbove20Pct <= 10
        ? 'pass'
        : !above50 || distAbove20Pct > 14
          ? 'fail'
          : 'caution';
    parameters.push({
      category: 'Technical',
      name: '20 & 50 EMA Swing Uptrend',
      value: `20E ${fmtCurrency(m.ema20, m.currency)} · 50E ${fmtCurrency(m.ema50, m.currency)}`,
      status: swingEmaStatus,
      note:
        swingEmaStatus === 'pass'
          ? 'Price 20 & 50 EMA ke upar clean swing uptrend me hai.'
          : distAbove20Pct > 10
            ? '20 EMA se zyada extended hai — pullback entry wait karein.'
            : '50 EMA ke upar trend confirmation zaroori hai.',
    });

    // 2. RSI (14) Swing Sweet Spot (50-68)
    const swingRsiStatus: ParameterStatus =
      m.rsi14 >= 50 && m.rsi14 <= 68 ? 'pass' : m.rsi14 > 74 || m.rsi14 < 38 ? 'fail' : 'caution';
    parameters.push({
      category: 'Technical',
      name: 'RSI (14) Swing Momentum',
      value: `RSI ${m.rsi14}`,
      status: swingRsiStatus,
      note:
        swingRsiStatus === 'pass'
          ? 'Ideal 50–68 swing zone — fresh upside room available.'
          : 'RSI overbought (>74) ya weak zone — dip wait karein.',
    });

    // 3. MACD Bullish Momentum
    const swingMacdStatus: ParameterStatus =
      m.macdHist > 0 ? 'pass' : m.macd >= m.macdSignal * 0.98 ? 'caution' : 'fail';
    parameters.push({
      category: 'Technical',
      name: 'MACD & Trend Strength',
      value: `MACD ${m.macd} (Hist ${m.macdHist >= 0 ? '+' : ''}${m.macdHist})`,
      status: swingMacdStatus,
      note: swingMacdStatus === 'pass' ? 'Bullish MACD histogram swing move ko support kar raha hai.' : 'MACD abhi flat/weak hai.',
    });

    // 4. Volume Accumulation Surge
    const swingVolStatus: ParameterStatus =
      m.volumeRatio >= 1.12 ? 'pass' : m.volumeRatio >= 0.85 ? 'caution' : 'fail';
    parameters.push({
      category: 'Technical',
      name: 'Volume Accumulation Surge',
      value: `${m.volumeRatio}x of 20-day avg`,
      status: swingVolStatus,
      note: swingVolStatus === 'pass' ? 'Buying volume 20-day average se upar hai.' : 'Normal volume activity.',
    });

    // 5. 20D Breakout / 20 EMA Pullback Structure
    const swingPaPass = (distFrom20High <= 6 || (distAbove20Pct >= 0 && distAbove20Pct <= 4.5)) && above20;
    const swingPaStatus: ParameterStatus = swingPaPass ? 'pass' : distFrom20High <= 12 ? 'caution' : 'fail';
    parameters.push({
      category: 'Price Action',
      name: '20D Breakout / Pullback Structure',
      value: `${distFrom20High}% from 20D High · ${distAbove20Pct >= 0 ? '+' : ''}${distAbove20Pct}% vs 20E`,
      status: swingPaStatus,
      note: swingPaPass
        ? 'Clean 20-day breakout ya 20 EMA support pullback setup.'
        : 'Mid-range consolidation — tight level ke paas entry dekhein.',
    });

    // 6. Swing Velocity & Daily ATR Fit (<= 1 Month Movers)
    const swingSpeedPass = m.atrPct >= 1.5 && m.atrPct <= 5.2 && m.avgWeeklyMovePct >= 3.0;
    const swingSpeedFail = m.atrPct < 1.1 || m.atrPct > 6.5;
    parameters.push({
      category: 'Price Action',
      name: 'Swing Speed & Volatility Fit',
      value: `ATR ${m.atrPct.toFixed(1)}%/d · Avg 1W ±${m.avgWeeklyMovePct.toFixed(1)}%`,
      status: swingSpeedPass ? 'pass' : swingSpeedFail ? 'fail' : 'caution',
      note: swingSpeedPass
        ? '1–4 week swing move ke liye healthy daily speed hai.'
        : m.atrPct < 1.1
          ? 'Stock bahut slow move karta hai — 1-month swing ke liye sluggish.'
          : 'High daily swings — position size chhota rakhein.',
    });

    // 7. Sector-Specific Quality Trap Filter (Banking: PAT, ROE, P/B; Non-Banking: ROE, PAT, Sales, Debt)
    const swingFundStatus: ParameterStatus =
      roeStatus === 'fail' || growthStatus === 'fail'
        ? 'fail'
        : roeStatus === 'pass' || growthStatus === 'pass'
          ? 'pass'
          : 'caution';
    parameters.push({
      category: 'Fundamental',
      name: isFin
        ? 'Quality Trap Filter (Banking: PAT · ROE · P/B)'
        : 'Quality Trap Filter (ROE · PAT · Sales)',
      value: isFin
        ? growthValueText
        : [roeValueText, growthValueText]
            .filter((v) => v && v !== DATA_NOT_AVAILABLE)
            .join(' · ') || DATA_NOT_AVAILABLE,
      status: swingFundStatus,
      note:
        swingFundStatus === 'fail'
          ? 'Weak fundamentals / earnings contraction — trap risk high.'
          : isFin
            ? 'Banking/Finance filter passed via PAT Growth, ROE & P/B (raw Sales Growth ignored).'
            : 'Profitable company — low fundamental trap risk.',
    });

    // 8. Swing Liquidity & Multi-Year Trend Safety
    const swingSafetyStatus: ParameterStatus =
      !m.isMultiYearWeak && m.avgTurnoverCr >= (isNifty1000 ? 5 : 15)
        ? 'pass'
        : m.isMultiYearWeak || isIlliquid
          ? 'fail'
          : 'caution';
    parameters.push({
      category: 'Safety',
      name: 'Liquidity & Multi-Year Safety',
      value: `${m.currency === '₹' ? `₹${m.avgTurnoverCr.toFixed(0)} Cr/d` : `$${m.avgTurnoverCr.toFixed(0)}M/d`} · ${m.ret3YLabel} ${m.ret3Y >= 0 ? '+' : ''}${m.ret3Y}%`,
      status: swingSafetyStatus,
      note:
        swingSafetyStatus === 'pass'
          ? 'Strong daily liquidity aur clean multi-year trend — smooth entry/exit possible.'
          : m.isMultiYearWeak
            ? m.ret3Y <= -10
              ? 'Multi-year weak stock — bounce par trap hone ka risk.'
              : 'Deep correction / active downtrend — reversal confirmation tak wait karein.'
            : 'Moderate daily turnover — limit orders use karein.',
    });
  }

  const passCount = parameters.filter((p) => p.status === 'pass').length;
  const failCount = parameters.filter((p) => p.status === 'fail').length;

  // Section-Specific Quantitative Composite Scoring (so Swing, Short Term, Long Term, and MTF each pick genuinely distinct best-fit stocks!)
  let rawScore = passCount * 1.2 - failCount * 1.5;

  if (section === 'long_term') {
    // LONG TERM (> 1Y): Fundamentally driven — ROE, PAT/Sales growth, Valuation/Fair Value upside, 200 DMA accumulation, 1Y & 3Y compounding
    const val = computeFundamentalFairValue(m, f ?? null, stock.sector, stock.name || m.companyName);
    const distAbove200 = m.ema200 > 0 ? ((m.currentPrice - m.ema200) / m.ema200) * 100 : 0;
    if (f) {
      rawScore += (fundScore - 6.2) * 1.15;
      if (val.upsidePct >= 10) rawScore += 1.4;
      else if (val.upsidePct >= 0) rawScore += 0.7;
      else if (val.upsidePct < -15) rawScore -= 1.5;
      if (pe !== null && pe > 0 && pe <= 35) rawScore += 0.9;
      else if (pe !== null && pe > 65) rawScore -= 1.4;
    }
    if (above200 && distAbove200 >= 0 && distAbove200 <= 22 && m.ema200SlopePct > 0) rawScore += 1.1;
    if (distAbove200 > 32) rawScore -= 1.1; // Avoid chasing stretched parabolic spikes for 1Y+ entry
    if (m.ret1Y >= 12 && m.ret1Y <= 90) rawScore += 0.9;
    if (m.ret1Y < -10) rawScore -= 1.0;
    if (m.ret3Y >= 25) rawScore += 0.8;
    if (debtBad) rawScore -= 1.6;
  } else if (section === 'swing') {
    // SWING (<= 1M): Fast 20 EMA trend, 1W momentum, volume surge, healthy 1.5-4.5% daily ATR speed, non-overbought RSI
    const distAbove20 = m.ema20 > 0 ? ((m.currentPrice - m.ema20) / m.ema20) * 100 : 0;
    if (above20 && above50) rawScore += 1.1;
    if (distAbove20 >= 0 && distAbove20 <= 6) rawScore += 0.8;
    if (distAbove20 > 11) rawScore -= 1.0;
    if (m.rsi14 >= 52 && m.rsi14 <= 68) rawScore += 0.9;
    if (m.rsi14 > 74) rawScore -= 2.2;
    if (m.macdHist > 0) rawScore += 0.8;
    if (m.volumeRatio >= 1.2) rawScore += 0.9;
    if (m.ret1W >= 1.0 && m.ret1W <= 12) rawScore += 0.8;
    if (m.atrPct >= 1.6 && m.atrPct <= 4.5 && m.avgWeeklyMovePct >= 3.2) rawScore += 1.0;
    if (m.atrPct < 1.15) rawScore -= 1.1; // Penalize slow movers in Swing
    if (f) rawScore += (fundScore - 6.5) * 0.25;
  } else if (section === 'mtf') {
    // MTF (<= 14D): Group-1 high turnover, dynamic MTF eligibility, immediate 1W impulse + volume surge, ultra-clean news
    const mtfInfo = computeDynamicMtfLeverage(m, stock.mtf, f);
    if (!mtfInfo.eligible) rawScore -= 6.0;
    else rawScore += mtfInfo.leverageNum >= 3 ? 1.1 : 0.4;
    if (m.avgTurnoverCr >= 100) rawScore += 0.9;
    if (above20 && above50) rawScore += 1.0;
    if (m.ret1W >= 1.5 && m.ret1W <= 10) rawScore += 1.1;
    if (m.ret1W < 0) rawScore -= 0.9;
    if (m.volumeRatio >= 1.25) rawScore += 1.0;
    if (m.macdHist > 0) rawScore += 0.7;
    if (m.rsi14 >= 54 && m.rsi14 <= 69) rawScore += 0.8;
    if (m.rsi14 > 74) rawScore -= 2.4;
    if (f) rawScore += (fundScore - 6.5) * 0.2;
  } else {
    // SHORT TERM (< 3M): 50 & 200 EMA golden alignment, 3M RS vs Nifty 50, quarterly Sales & PAT growth, weekly base near 52W high
    if (goldenAlign) rawScore += 1.3;
    if (rs3M > 4) rawScore += 1.1;
    else if (rs3M > 1) rawScore += 0.5;
    if (distFrom52High <= 12 && above20) rawScore += 0.9;
    if (m.rsi14 >= 50 && m.rsi14 <= 70) rawScore += 0.8;
    if (m.rsi14 > 75) rawScore -= 2.2;
    if (m.macdHist > 0) rawScore += 0.5;
    if (f) rawScore += (fundScore - 6.5) * 0.5;
  }

  // Structural multi-year weakness, circuit-lock & illiquidity penalties
  if (m.isMultiYearWeak) rawScore -= 3.2;
  if (isIlliquid) rawScore -= 2.6;
  if (m.isCircuitLocked) rawScore -= 2.5;
  if (m.volumeRatio < 0.6) rawScore -= 1.0;

  const techScore = round2(
    Math.max(
      2.5,
      Math.min(
        9.6,
        5.2 +
          (above50 ? 1.3 : -0.6) +
          (above200 ? 0.9 : -0.6) +
          (m.ema200SlopePct > 1 ? 0.6 : m.ema200SlopePct <= 0 ? -0.9 : 0) +
          (m.macdHist > 0 ? 0.7 : -0.3) +
          (m.rsi14 >= 50 && m.rsi14 <= 70 ? 0.6 : -0.5) +
          (m.volumeRatio >= 1.1 ? 0.5 : m.volumeRatio < 0.65 ? -1.1 : 0) +
          (m.ret3M < 0 ? -0.6 : 0) -
          (m.isMultiYearWeak ? 2.2 : 0)
      )
    )
  );
  // Factor 3M Benchmark Alpha (vs ^NSEI / ^BSESN) into Price Action Score (±0.8)
  const benchAlphaAdj = round2(Math.max(-0.8, Math.min(0.8, (rs3M / 15) * 0.8)));
  const paScore = round2(
    Math.max(
      2.5,
      Math.min(
        9.5,
        5.5 +
          (distFrom52High <= 12 ? 1.8 : distFrom52High <= 20 ? 0.8 : -0.5) +
          (above20 ? 1.0 : -0.4) +
          benchAlphaAdj +
          (m.volumeRatio < 0.65 ? -0.8 : 0) -
          (m.drawdownFromHighPct <= -35 ? 1.8 : m.drawdownFromHighPct <= -22 ? 0.8 : 0) -
          (m.isMultiYearWeak ? 1.0 : 0)
      )
    )
  );
  let safetyScore = round2(
    Math.max(
      2.5,
      Math.min(
        9.5,
        6.6 +
          (m.avgTurnoverCr >= 25 ? 1.5 : m.avgTurnoverCr >= 10 ? 0.6 : isIlliquid ? -2.2 : -0.4) -
          (m.rsi14 > 75 ? 2.5 : 0) -
          (debtBad ? 1.2 : 0) -
          (m.isMultiYearWeak ? 1.3 : 0)
      )
    )
  );
  // Circuit-Lock Guard: >= 2 High===Low===Close sessions in last 15d caps Safety Score at 3.0
  if (m.isCircuitLocked) {
    safetyScore = round2(Math.min(safetyScore, 3.0));
  }

  // Pure 4-Angle Weighted HD Rating aligned to this section's strategy DNA
  // When fundamental feed fields are missing, dynamically re-weight Long-Term (30% Tech, 30% PA, 25% Safety, 15% Fund)
  const weightedRating =
    section === 'long_term'
      ? hasCoreFundamentals
        ? fundScore * 0.46 + safetyScore * 0.22 + paScore * 0.18 + techScore * 0.14
        : techScore * 0.3 + paScore * 0.3 + safetyScore * 0.25 + fundScore * 0.15
      : section === 'swing'
        ? techScore * 0.35 + paScore * 0.33 + fundScore * 0.16 + safetyScore * 0.16
        : section === 'mtf'
          ? safetyScore * 0.32 + techScore * 0.32 + paScore * 0.26 + fundScore * 0.1
          : techScore * 0.28 + paScore * 0.25 + fundScore * 0.27 + safetyScore * 0.2;

  let hdRating = round2(Math.max(2.5, Math.min(9.5, weightedRating)));
  if (m.isMultiYearWeak) {
    hdRating = round2(Math.min(hdRating, 5.1));
  }
  if (isIlliquid) {
    hdRating = round2(Math.min(hdRating, 5.3));
  }
  if (m.isCircuitLocked) {
    hdRating = round2(Math.min(hdRating, 5.2));
  }

  return {
    score: rawScore,
    passCount,
    hdRating,
    parameters,
    angleScores: {
      technical: techScore,
      priceAction: paScore,
      fundamentals: fundScore,
      safety: safetyScore,
    },
  };
}

export async function scanUniverseLive(params: {
  section: TradingSection;
  market: SwingMarket;
  universe?: UniverseMode;
  count: number;
  language: ResearchLanguage;
  watchlist?: string;
  excludedSymbols?: Set<string>;
}): Promise<{
  asOfDate: string;
  marketNote: string;
  setups: TradeSetup[];
  sources: GroundingSource[];
}> {
  const { section, market, count, language, watchlist, excludedSymbols } = params;
  const normalizedExcluded = new Set<string>(
    Array.from(excludedSymbols || []).map((s) => s.trim().toUpperCase().replace(/\.(NS|BO)$/i, ''))
  );
  const universe: UniverseMode = params.universe === 'nifty1000' ? 'nifty1000' : 'nifty500';
  const isNifty1000 = market === 'NSE' && universe === 'nifty1000';
  const universeBase =
    market === 'NSE'
      ? isNifty1000
        ? [...NIFTY_1000_HIGH_BETA_UNIVERSE, ...NIFTY_500_UNIVERSE]
        : NIFTY_500_UNIVERSE
      : BSE_LIQUID_UNIVERSE;

  // Allow user watchlist symbols to be prioritized first if provided
  const extraSymbols = (watchlist || '')
    .split(/[,\s]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => s.length >= 2 && s.length <= 15);

  const candidates: UniverseStock[] = [];
  const seen = new Set<string>();
  for (const sym of extraSymbols) {
    const cleanSym = sym.replace(/\.(NS|BO)$/i, '');
    if (seen.has(cleanSym) || normalizedExcluded.has(cleanSym)) continue;
    seen.add(cleanSym);
    const existing = universeBase.find((u) => u.symbol.toUpperCase().replace(/\.(NS|BO)$/i, '') === cleanSym);
    candidates.push(
      existing || {
        symbol: cleanSym,
        name: cleanSym,
        sector: 'Watchlist Pick',
        mtf: true,
        roeHint: 'Verify quarterly fundamentals',
        growthHint: 'User watchlist candidate',
      }
    );
  }
  for (const u of universeBase) {
    if (section === 'mtf' && !u.mtf) continue;
    const cleanSym = u.symbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
    if (normalizedExcluded.has(cleanSym)) continue;
    if (!seen.has(cleanSym)) {
      seen.add(cleanSym);
      candidates.push(u);
    }
  }

  // Scan the FULL expanded candidate pool (all 64 Nifty 500 or all 112 Nifty 1000 stocks) via 16-way concurrency + 10m cache
  const maxPool = isNifty1000 ? candidates.length : Math.max(64, candidates.length);
  const batch = candidates.slice(0, maxPool);
  const benchSymbol = market === 'NSE' ? '^NSEI' : '^BSESN';

  const [benchMetrics, stockMetricsList] = await Promise.all([
    fetchChartMetrics(benchSymbol, market),
    mapWithConcurrency(batch, 16, (c) => fetchChartMetrics(c.symbol, market)),
  ]);

  const benchRet1M = benchMetrics?.ret1M ?? 0;
  const benchRet3M = benchMetrics?.ret3M ?? 0;
  const benchName = market === 'NSE' ? 'Nifty 50' : 'BSE Sensex';
  const marketRegime: 'Bullish' | 'Sideways' | 'Caution' = benchMetrics
    ? benchMetrics.currentPrice < benchMetrics.ema50 || benchRet1M <= -3.5
      ? 'Caution'
      : benchMetrics.currentPrice >= benchMetrics.ema20 && benchMetrics.currentPrice >= benchMetrics.ema50
        ? 'Bullish'
        : 'Sideways'
    : 'Sideways';
  const latestAsOfDate =
    benchMetrics?.asOfDate ||
    stockMetricsList.find((m) => m !== null)?.asOfDate ||
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

  const scored: Array<{
    stock: UniverseStock;
    metrics: ChartMetrics;
    evalResult: ReturnType<typeof evaluateCandidate>;
  }> = [];

  for (let i = 0; i < batch.length; i++) {
    const metrics = stockMetricsList[i];
    if (!metrics || metrics.currentPrice <= 0) continue;
    const evalResult = evaluateCandidate(
      batch[i],
      metrics,
      benchRet1M,
      benchRet3M,
      section,
      market,
      universe
    );
    scored.push({ stock: batch[i], metrics, evalResult });
  }

  if (scored.length === 0) {
    throw new Error('Live exchange data fetch nahi ho paya. Internet check karke retry karein.');
  }

  // Stage 1: Technical pre-screen on entire scanned universe, then fetch REAL LIVE FUNDAMENTALS + LIVE GOOGLE NEWS for top 8 finalists
  scored.sort(
    (a, b) =>
      b.evalResult.passCount - a.evalResult.passCount ||
      b.evalResult.score - a.evalResult.score ||
      b.evalResult.hdRating - a.evalResult.hdRating
  );

  // For Long Term, pull top 16 finalists into live fundamental & valuation screening (zero news clutter here — news lives exclusively in 1-Day News Desk!)
  const finalistLimit = section === 'long_term' ? 16 : 10;
  const finalists = scored.slice(0, Math.min(finalistLimit, scored.length));
  const finalistFunds = await mapWithConcurrency(finalists, 8, (item) =>
    fetchLiveFundamentals(item.stock.symbol, market)
  );

  const rescored = finalists.map((item, idx) => {
    const fund = finalistFunds[idx];
    const evalResult = evaluateCandidate(
      item.stock,
      item.metrics,
      benchRet1M,
      benchRet3M,
      section,
      market,
      universe,
      fund
    );
    return { ...item, fundamentals: fund, evalResult };
  });

  // Final sort strictly by real live parameter pass count (tech + live fundamentals + live news), composite score, and HD rating
  rescored.sort(
    (a, b) =>
      b.evalResult.passCount - a.evalResult.passCount ||
      b.evalResult.score - a.evalResult.score ||
      b.evalResult.hdRating - a.evalResult.hdRating
  );

  // Quality gate: tighten automatically in Caution/Bearish market regime (especially for MTF & Swing)
  const isStrictRegime = marketRegime === 'Caution' && (section === 'mtf' || section === 'swing');
  const minPassGate = isStrictRegime ? 7 : 6;
  const minRatingGate = isStrictRegime ? 7.4 : 7.0;
  const highQuality = rescored.filter(
    (item) => item.evalResult.passCount >= minPassGate && item.evalResult.hdRating >= minRatingGate
  );
  const fallbackCap = isStrictRegime ? Math.min(count, 1) : Math.min(count, 2);
  const picked = (highQuality.length > 0 ? highQuality : rescored.slice(0, fallbackCap)).slice(
    0,
    count
  );

  const now = new Date();
  const callDateLabel = now
    .toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
    .toUpperCase();

  const universeDisplay =
    market === 'NSE' ? (isNifty1000 ? 'Nifty 1000 (High Risk)' : 'Nifty 500 (Low Risk)') : 'BSE Liquid';

  const allSources: GroundingSource[] = [];
  const setups: TradeSetup[] = picked.map((item, idx) => {
    const { stock, metrics: m, evalResult, fundamentals: fund } = item;
    const risk = buildSectionRiskLevels(m, section, universe);
    const mtfInfo = computeDynamicMtfLeverage(m, stock.mtf, fund);
    const callExpiryDate = new Date(now.getTime() + risk.expiryDays * 24 * 60 * 60 * 1000)
      .toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        ...(section === 'long_term' ? { year: 'numeric' as const } : {}),
      })
      .toUpperCase();

    const paramsCopy = [...evalResult.parameters];

    const setupSources: GroundingSource[] = [
      {
        index: 1,
        title: `${stock.symbol} Live ${m.exchange} Chart`,
        uri: m.chartUrl,
        domain: 'finance.yahoo.com',
      },
    ];
    allSources.push(...setupSources);

    const isEn = language === 'en';
    const entryRule = !risk.levelsValid
      ? `Invalid risk/reward levels — NO BUY signal.`
      : risk.buySignalAllowed
        ? isEn
          ? `${risk.actionLabel}: Enter in ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} zone (RSI ${m.rsi14}, within 3% of 20 EMA ${fmtCurrency(m.ema20, m.currency)}).`
          : `${risk.actionLabel}: ${fmtCurrency(risk.entryMin, m.currency)} se ${fmtCurrency(risk.entryMax, m.currency)} zone me entry lein (RSI ${m.rsi14}, 20 EMA ${fmtCurrency(m.ema20, m.currency)} ke 3% ke andar).`
        : isEn
          ? `${risk.actionLabel}: Do NOT chase CMP. Wait for pullback near 20 EMA entry zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)}.`
          : `${risk.actionLabel}: CMP par chase mat karein. 20 EMA pullback zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} ka wait karein.`;

    const exitRule = `Strict Stoploss ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}). ${KAB_EXIT_RULE_EXACT} Target 1: ${fmtCurrency(risk.target1, m.currency)} · Trailed SL: ${fmtCurrency(risk.trailedSlAfterT1 ?? risk.stopLoss, m.currency)} · Target 2: ${fmtCurrency(risk.target2, m.currency)}.`;

    const rationale = isEn
      ? `${stock.name} (${universeDisplay}) passed ${evalResult.passCount}/8 parameters: trading above 50 EMA (${fmtCurrency(m.ema50, m.currency)}) & 200 EMA (${fmtCurrency(m.ema200, m.currency)}) with RSI ${m.rsi14} and 3M return ${m.ret3M >= 0 ? '+' : ''}${m.ret3M}%.`
      : `${stock.name} (${universeDisplay}) ne ${evalResult.passCount}/8 parameters pass kiye hain — 50 EMA (${fmtCurrency(m.ema50, m.currency)}) aur 200 EMA (${fmtCurrency(m.ema200, m.currency)}) structure strong hai, RSI ${m.rsi14} hai aur 3M return ${m.ret3M >= 0 ? '+' : ''}${m.ret3M}% hai.`;

    const trapWarning =
      m.rsi14 > 68
        ? isEn
          ? `RSI is overbought (${m.rsi14} > 68) — Wait for Pullback near 20 EMA (${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)}).`
          : `RSI overbought (${m.rsi14} > 68) hai — CMP chase mat karein, 20 EMA (${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)}) pullback ka wait karein.`
        : isEn
          ? `Respect Strict Stoploss ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}).`
          : `Strict Stoploss ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}) follow karein taaki capital safe rahe.`;

    return {
      id: `${section}_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      section,
      universe: market === 'NSE' ? universe : undefined,
      symbol: stock.symbol,
      companyName: m.companyName || stock.name,
      exchange: m.exchange,
      sector: stock.sector,
      currency: m.currency,
      direction: 'Long',
      currentPrice: m.currentPrice,
      prevClose: m.prevClose,
      dayChangePct: m.dayChangePct,
      asOfDate: m.asOfDate,
      callDate: callDateLabel,
      callExpiryDate,
      hdRating: evalResult.hdRating,
      angleScores: evalResult.angleScores,
      parameters: paramsCopy,
      entryMin: risk.entryMin,
      entryMax: risk.entryMax,
      stopLoss: risk.stopLoss,
      target1: risk.target1,
      target2: risk.target2,
      riskReward: risk.riskReward,
      holdingWindow: risk.holdingWindow,
      expiryDays: risk.expiryDays,
      slLogic: risk.slLogic,
      targetLogic: risk.targetLogic,
      expiryLogic: risk.expiryLogic,
      setupType:
        section === 'short_term' && market === 'NSE'
          ? isNifty1000
            ? 'Nifty 1000 High-Risk Momentum'
            : 'Nifty 500 Low-Risk Positional'
          : section === 'mtf'
            ? isNifty1000
              ? 'Nifty 1000 High-Beta MTF'
              : 'MTF High-Liquidity Momentum'
            : section === 'long_term'
              ? isNifty1000
                ? 'Nifty 1000 Emerging Compounder'
                : 'Long-Term Quality Compounder'
              : isNifty1000
                ? 'Nifty 1000 High-Beta Swing'
                : 'Swing Breakout / Pullback',
      entryRule,
      exitRule,
      rationale,
      strengths: [
        fund && fund.roePct !== null
          ? `${evalResult.passCount}/8 Live Checks Passed · ROE ${fund.roePct.toFixed(1)}%${fund.earningsGrowthPct !== null ? `, PAT ${fund.earningsGrowthPct >= 0 ? '+' : ''}${fund.earningsGrowthPct.toFixed(1)}%` : ''}`
          : `${evalResult.passCount}/8 Live Checks Passed (Fundamentals: ${DATA_NOT_AVAILABLE})`,
        `3M Return ${m.ret3M >= 0 ? '+' : ''}${m.ret3M}% vs Benchmark ${benchRet3M >= 0 ? '+' : ''}${benchRet3M}%`,
      ],
      weaknesses: [
        fund && fund.trailingPe !== null && fund.trailingPe > 45
          ? `High Valuation P/E ${fund.trailingPe.toFixed(1)} — position size disciplined rakhein`
          : m.rsi14 > 68
            ? `Short-term RSI ${m.rsi14} near upper band`
            : `Daily volatility ATR ${m.atrPct.toFixed(1)}% — respect SL strictly`,
        `Strict SL ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic})`,
      ],
      trapWarning,
      newsSummary: '',
      mtfLeverage: section === 'mtf' ? mtfInfo.label : '',
      status: 'watching',
      sources: setupSources,
      createdAt: now.toISOString(),
    };
  });

  const regimeNoteEn =
    marketRegime === 'Caution'
      ? `Market Regime: CAUTION (${benchName} below 50 EMA / weak 1M — tightened filter, use half size). `
      : marketRegime === 'Bullish'
        ? `Market Regime: BULLISH (${benchName} above 20 & 50 EMA). `
        : `Market Regime: SIDEWAYS (${benchName} consolidating). `;
  const regimeNoteHi =
    marketRegime === 'Caution'
      ? `Market Regime: CAUTION (${benchName} 50 EMA ke neeche / weak — strict filter active, half size rakhein). `
      : marketRegime === 'Bullish'
        ? `Market Regime: BULLISH (${benchName} 20 & 50 EMA ke upar strong). `
        : `Market Regime: SIDEWAYS (${benchName} range-bound). `;

  const marketNote =
    language === 'en'
      ? `${regimeNoteEn}Screened ${scored.length} ${universeDisplay} stocks on live ${latestAsOfDate} data (${benchName} 1M: ${benchRet1M >= 0 ? '+' : ''}${benchRet1M}%, 3M: ${benchRet3M >= 0 ? '+' : ''}${benchRet3M}%). Top ${setups.length} setups selected.`
      : `${regimeNoteHi}Live ${latestAsOfDate} data par ${scored.length} ${universeDisplay} stocks scan kiye gaye (${benchName} 1M: ${benchRet1M >= 0 ? '+' : ''}${benchRet1M}%, 3M: ${benchRet3M >= 0 ? '+' : ''}${benchRet3M}%). Top ${setups.length} highest-passing setups select kiye gaye hain.`;

  return {
    asOfDate: latestAsOfDate,
    marketNote,
    setups,
    sources: allSources.slice(0, 8),
  };
}

function calcExpiryDaysLeft(
  createdAt?: string,
  expiryDays?: number,
  callExpiryDate?: string
): number | null {
  let expiryMs: number | null = null;
  if (createdAt && expiryDays && expiryDays > 0) {
    const createdMs = Date.parse(createdAt);
    if (!Number.isNaN(createdMs)) {
      expiryMs = createdMs + expiryDays * 24 * 60 * 60 * 1000;
    }
  }
  if (expiryMs === null && callExpiryDate) {
    const hasYear = /\b20\d{2}\b/.test(callExpiryDate);
    const parsed = Date.parse(
      hasYear ? callExpiryDate : `${callExpiryDate} ${new Date().getFullYear()}`
    );
    if (!Number.isNaN(parsed)) {
      expiryMs = parsed;
    }
  }
  if (expiryMs === null) return null;
  return Math.ceil((expiryMs - Date.now()) / (24 * 60 * 60 * 1000));
}

export async function recheckSetupsLive(
  setups: Array<{
    id: string;
    symbol: string;
    exchange?: string;
    currency?: '₹';
    direction?: 'Long' | 'Short';
    entryMin: number;
    entryMax: number;
    stopLoss: number;
    target1: number;
    target2: number;
    actualEntry?: string;
    status?: string;
    callExpiryDate?: string;
    expiryDays?: number;
    createdAt?: string;
  }>,
  language: ResearchLanguage
): Promise<Array<LiveRecheckUpdate & { id: string }>> {
  const checkedAt = new Date().toISOString();
  const isEn = language === 'en';

  const results = await Promise.all(
    setups.map(async (s) => {
      const market: SwingMarket = s.exchange === 'BSE' ? 'BSE' : 'NSE';
      // Always bypass chart cache on Exit Check so user gets freshest live price (no news noise here)
      const m = await fetchChartMetrics(s.symbol, market, true);

      if (!m) {
        return {
          id: s.id,
          latestPrice: s.entryMax,
          prevClose: s.entryMax,
          actionSignal: 'HOLD' as LiveExitSignal,
          exitReason: isEn
            ? 'Live quote temporarily unavailable — keep your broker Stoploss active.'
            : 'Live price abhi fetch nahi hua — broker par apna Stoploss active rakhein.',
          newsAlert: '',
          checkedAt,
        };
      }

      const p = m.currentPrice;
      const entryRef = Number(s.actualEntry) || (s.entryMin + s.entryMax) / 2 || s.entryMin;
      const isShort =
        s.direction === 'Short' || (s.stopLoss > s.entryMax && s.target1 < s.entryMin);
      const gainPct =
        entryRef > 0
          ? round2(((isShort ? entryRef - p : p - entryRef) / entryRef) * 100)
          : 0;

      const daysLeft = calcExpiryDaysLeft(s.createdAt, s.expiryDays, s.callExpiryDate);
      const isExpired = daysLeft !== null && daysLeft < 0;
      const expirySuffix = isExpired
        ? isEn
          ? ' ⏱ Call expiry window ended — review exit/rollover.'
          : ' ⏱ Call expiry date nikal chuki hai — position review/exit karein.'
        : daysLeft !== null && daysLeft <= 2
          ? isEn
            ? ` ⏱ Call expires in ${daysLeft}d.`
            : ` ⏱ Call expiry me sirf ${daysLeft}d bache hain.`
          : '';

      const redFlagSuffix = '';

      let actionSignal: LiveExitSignal = 'HOLD';
      let suggestedTrailingSl: number | undefined;
      let exitReason = '';

      if (isShort) {
        // Mirror logic for SHORT trades (SL above entry, Target 1 & Target 2 below entry)
        const t1Dist = Math.max(0, entryRef - s.target1);
        const trailStep = Math.min(
          Math.max(m.atr14 * 1.5, entryRef * 0.025),
          t1Dist > 0 ? Math.max(entryRef * 0.025, t1Dist * 0.45) : Infinity
        );
        const shortTrailTrigger = entryRef - trailStep;
        const atrShortTrail = round2(p + m.atr14 * 1.35);
        const emaShortTrail = round2(m.ema20 * 1.008);
        const dynamicShortTrail = round2(
          Math.min(s.stopLoss, Math.max(Math.min(entryRef * 0.998, emaShortTrail), atrShortTrail))
        );
        const shortChaseLimit = s.entryMin - Math.max(m.atr14 * 0.85, s.entryMin * 0.015);

        if (p >= s.stopLoss) {
          actionSignal = 'EXIT_NOW';
          exitReason = isEn
            ? `Price (${fmtCurrency(p, m.currency)}) crossed above Short Stoploss (${fmtCurrency(s.stopLoss, m.currency)}). Cover short immediately.${redFlagSuffix}`
            : `Price (${fmtCurrency(p, m.currency)}) Short Stoploss (${fmtCurrency(s.stopLoss, m.currency)}) ke upar chala gaya hai — turant cover/exit karein.${redFlagSuffix}`;
        } else if (s.target2 > 0 && p <= s.target2) {
          actionSignal = 'BOOK_PARTIAL';
          suggestedTrailingSl = round2(Math.min(s.target1 * 1.01, p + m.atr14 * 1.15));
          exitReason = isEn
            ? `Short Target 2 (${fmtCurrency(s.target2, m.currency)}) hit at ${fmtCurrency(p, m.currency)} (+${gainPct}%)! Book major profits or trail SL down to ${fmtCurrency(suggestedTrailingSl, m.currency)}.`
            : `Short Target 2 (${fmtCurrency(s.target2, m.currency)}) achieve ho gaya (${fmtCurrency(p, m.currency)}, +${gainPct}%)! Major profit book karein ya SL ${fmtCurrency(suggestedTrailingSl, m.currency)} par trail karein.`;
        } else if (p <= s.target1) {
          actionSignal = 'BOOK_PARTIAL';
          suggestedTrailingSl = round2(Math.min(s.stopLoss, s.stopLoss - 0.5 * (s.stopLoss - entryRef)));
          exitReason = isEn
            ? `Short Target 1 (${fmtCurrency(s.target1, m.currency)}) hit at ${fmtCurrency(p, m.currency)} (+${gainPct}%). ${KAB_EXIT_RULE_EXACT} Trail SL to ${fmtCurrency(suggestedTrailingSl, m.currency)} for remaining 70%.`
            : `Short Target 1 (${fmtCurrency(s.target1, m.currency)}) hit (${fmtCurrency(p, m.currency)}, +${gainPct}%)! ${KAB_EXIT_RULE_EXACT} Remaining 70% ke liye SL ${fmtCurrency(suggestedTrailingSl, m.currency)} par trail karein.`;
        } else if (p <= shortTrailTrigger && dynamicShortTrail < s.stopLoss * 0.995) {
          actionSignal = 'TRAIL_SL';
          suggestedTrailingSl = dynamicShortTrail;
          exitReason = isEn
            ? `Short trade up +${gainPct}%. Lower SL to ${fmtCurrency(suggestedTrailingSl, m.currency)} (20 EMA / 1.35×ATR) to lock gains.${expirySuffix}`
            : `Short trade +${gainPct}% profit me hai. SL ko neeche ${fmtCurrency(suggestedTrailingSl, m.currency)} (20 EMA / 1.35×ATR) par trail karein.${expirySuffix}`;
        } else if (s.status === 'watching' && isExpired) {
          actionSignal = 'WAIT_ENTRY';
          exitReason = isEn
            ? `Short call expired (${s.callExpiryDate || 'window ended'}) — avoid fresh entry.`
            : `Short call ki expiry nikal chuki hai — fresh entry avoid karein.`;
        } else if (s.status === 'watching' && p < shortChaseLimit) {
          actionSignal = 'WAIT_ENTRY';
          exitReason = isEn
            ? `Price (${fmtCurrency(p, m.currency)}) already dropped >0.85×ATR below short entry zone. Avoid chasing.`
            : `Price (${fmtCurrency(p, m.currency)}) short entry zone se kaafi neeche ja chuka hai — chase mat karein, bounce ka wait karein.`;
        } else {
          actionSignal = 'HOLD';
          exitReason = isEn
            ? `Short setup active at ${fmtCurrency(p, m.currency)} (${gainPct >= 0 ? '+' : ''}${gainPct}%, RSI ${m.rsi14}). Hold with SL at ${fmtCurrency(s.stopLoss, m.currency)}.${expirySuffix}`
            : `Short setup ${fmtCurrency(p, m.currency)} (${gainPct >= 0 ? '+' : ''}${gainPct}%, RSI ${m.rsi14}) par active hai. SL ${fmtCurrency(s.stopLoss, m.currency)} ke saath hold rakhein.${expirySuffix}`;
        }
      } else {
        // LONG trade logic + Call Expiry + Early Breakdown Warning
        const t1Dist = Math.max(0, s.target1 - entryRef);
        const trailTriggerByAtr = entryRef + Math.max(m.atr14 * 1.5, entryRef * 0.025);
        const trailTriggerByT1 = t1Dist > 0 ? entryRef + t1Dist * 0.45 : Infinity;
        const trailTriggerPrice = Math.min(
          trailTriggerByAtr,
          Math.max(entryRef * 1.025, trailTriggerByT1)
        );
        const atrTrailSl = round2(p - m.atr14 * 1.35);
        const emaTrailSl = round2(m.ema20 * 0.992);
        const dynamicTrailCandidate = round2(
          Math.max(s.stopLoss, Math.min(Math.max(entryRef * 1.002, emaTrailSl), atrTrailSl))
        );
        const chaseLimit = s.entryMax + Math.max(m.atr14 * 0.85, s.entryMax * 0.015);
        const heavyBreakdown =
          s.status === 'entered' &&
          p < m.ema20 &&
          p < m.ema50 &&
          m.volumeRatio >= 1.3 &&
          gainPct <= -2.0;

        if (p <= s.stopLoss) {
          actionSignal = 'EXIT_NOW';
          exitReason = isEn
            ? `Price (${fmtCurrency(p, m.currency)}) has breached Stoploss (${fmtCurrency(s.stopLoss, m.currency)}). Exit to protect capital.${redFlagSuffix}`
            : `Price (${fmtCurrency(p, m.currency)}) Stoploss (${fmtCurrency(s.stopLoss, m.currency)}) ke neeche aa gaya hai — capital bachane ke liye turant exit karein.${redFlagSuffix}`;
        } else if (s.target2 > 0 && p >= s.target2) {
          actionSignal = 'BOOK_PARTIAL';
          suggestedTrailingSl = round2(Math.max(s.target1 * 0.99, p - m.atr14 * 1.15));
          exitReason = isEn
            ? `Target 2 (${fmtCurrency(s.target2, m.currency)}) achieved at ${fmtCurrency(p, m.currency)} (+${gainPct}%)! Book major profits or trail tight SL at ${fmtCurrency(suggestedTrailingSl, m.currency)} (1.15×ATR).`
            : `Target 2 (${fmtCurrency(s.target2, m.currency)}) achieve ho gaya (${fmtCurrency(p, m.currency)}, +${gainPct}%)! Major profit book karein ya tight SL ${fmtCurrency(suggestedTrailingSl, m.currency)} (1.15×ATR) par trail karein.`;
        } else if (p >= s.target1) {
          actionSignal = 'BOOK_PARTIAL';
          suggestedTrailingSl = computeTrailingSlAfterT1(entryRef, s.stopLoss);
          exitReason = isEn
            ? `Target 1 (${fmtCurrency(s.target1, m.currency)}) achieved at ${fmtCurrency(p, m.currency)} (+${gainPct}%). ${KAB_EXIT_RULE_EXACT} Trailed SL: ${fmtCurrency(suggestedTrailingSl, m.currency)} (remaining 70%).${redFlagSuffix}`
            : `Target 1 (${fmtCurrency(s.target1, m.currency)}) achieve (${fmtCurrency(p, m.currency)}, +${gainPct}%)! ${KAB_EXIT_RULE_EXACT} Trailed SL: ${fmtCurrency(suggestedTrailingSl, m.currency)} (remaining 70%).${redFlagSuffix}`;
        } else if (p >= trailTriggerPrice && dynamicTrailCandidate > s.stopLoss * 1.005) {
          actionSignal = 'TRAIL_SL';
          suggestedTrailingSl = dynamicTrailCandidate;
          exitReason = isEn
            ? `Up +${gainPct}% (above ${m.atrPct.toFixed(1)}% daily ATR trail trigger). Raise SL to ${fmtCurrency(suggestedTrailingSl, m.currency)} (20 EMA / 1.35×ATR support) to protect gains.${redFlagSuffix}${expirySuffix}`
            : `Stock +${gainPct}% profit me hai (ATR ${m.atrPct.toFixed(1)}%/d trail trigger cross). SL ko upar ${fmtCurrency(suggestedTrailingSl, m.currency)} (20 EMA / 1.35×ATR support) par shift karein.${redFlagSuffix}${expirySuffix}`;
        } else if (heavyBreakdown) {
          actionSignal = 'EXIT_NOW';
          exitReason = isEn
            ? `Early breakdown alert: price (${fmtCurrency(p, m.currency)}, ${gainPct}%) slipped below both 20 & 50 EMA on ${m.volumeRatio}x volume. Tighten SL or exit before ${fmtCurrency(s.stopLoss, m.currency)}.${redFlagSuffix}`
            : `Early breakdown warning: price (${fmtCurrency(p, m.currency)}, ${gainPct}%) ${m.volumeRatio}x heavy volume par 20 aur 50 EMA dono ke neeche aa gaya hai — SL ${fmtCurrency(s.stopLoss, m.currency)} se pehle exit/cut risk review karein.${redFlagSuffix}`;
        } else if (s.status === 'watching' && isExpired) {
          actionSignal = 'WAIT_ENTRY';
          exitReason = isEn
            ? `Call expired (${s.callExpiryDate || 'window ended'}) — avoid fresh entry and scan fresh setups.`
            : `Is call ki expiry nikal chuki hai — fresh entry avoid karein aur naya scan chalayein.`;
        } else if (s.status === 'watching' && p > chaseLimit) {
          actionSignal = 'WAIT_ENTRY';
          exitReason = isEn
            ? `Price (${fmtCurrency(p, m.currency)}) is >0.85×ATR above entry zone (${fmtCurrency(s.entryMax, m.currency)}). Avoid chasing; wait for pullback.`
            : `Price (${fmtCurrency(p, m.currency)}) entry zone (${fmtCurrency(s.entryMax, m.currency)}) se 0.85×ATR upar nikal gaya hai — chase mat karein, dip ka wait karein.`;
        } else {
          actionSignal = 'HOLD';
          exitReason = isEn
            ? `Trend intact at ${fmtCurrency(p, m.currency)} (${gainPct >= 0 ? '+' : ''}${gainPct}%, RSI ${m.rsi14}, 20 EMA ${fmtCurrency(m.ema20, m.currency)}). Hold with SL at ${fmtCurrency(s.stopLoss, m.currency)}.${redFlagSuffix}${expirySuffix}`
            : `Price ${fmtCurrency(p, m.currency)} (${gainPct >= 0 ? '+' : ''}${gainPct}%) par trend intact hai (RSI ${m.rsi14}, 20 EMA ${fmtCurrency(m.ema20, m.currency)}). SL ${fmtCurrency(s.stopLoss, m.currency)} ke saath hold rakhein.${redFlagSuffix}${expirySuffix}`;
        }
      }

      return {
        id: s.id,
        latestPrice: p,
        prevClose: m.prevClose,
        actionSignal,
        suggestedTrailingSl,
        exitReason,
        newsAlert: '',
        checkedAt,
      };
    })
  );

  return results;
}

export interface DeepResearchOptions {
  mode?: DeepResearchMode;
  purpose?: DeepResearchPurpose;
  plannedCapital?: number;
  holding?: ExistingHoldingInput;
}

export function buildDeepResearchFromData(params: {
  query: string;
  requestedMarket: SwingMarket;
  resolved: {
    symbol: string;
    market: SwingMarket;
    companyName: string;
    sector: string;
    requestedExchange?: SwingMarket;
    bseScripCode?: string;
  };
  m: ChartMetrics;
  bench: ChartMetrics | null;
  fund: LiveFundamentals | null;
  language: ResearchLanguage;
  newsSummary?: NewsSentimentSummary | null;
  options?: DeepResearchOptions;
}): StockDeepReport {
  const { query, requestedMarket, resolved, m, bench, fund, language, newsSummary, options } = params;

  const catalogHit =
    NIFTY_500_UNIVERSE.find((u) => u.symbol === resolved.symbol) ||
    NIFTY_1000_HIGH_BETA_UNIVERSE.find((u) => u.symbol === resolved.symbol) ||
    BSE_LIQUID_UNIVERSE.find((u) => u.symbol === resolved.symbol);

  const resolvedCompanyName = m.companyName || resolved.companyName;
  const isFin = isFinancialSector(resolved.sector, resolvedCompanyName);
  const resolvedSector =
    resolved.sector && resolved.sector !== 'Equities'
      ? resolved.sector
      : isFin
        ? 'Banking & Financial Services'
        : 'Equities';

  const stockInfo: UniverseStock = catalogHit || {
    symbol: resolved.symbol,
    name: resolvedCompanyName,
    sector: resolvedSector,
    mtf: false,
    roeHint: DATA_NOT_AVAILABLE,
    growthHint: DATA_NOT_AVAILABLE,
  };

  const valuation = computeFundamentalFairValue(m, fund, stockInfo.sector, stockInfo.name);
  const isIlliquid = resolved.market === 'BSE' ? m.avgTurnoverCr < 1.5 : m.avgTurnoverCr < 5;
  const above20 = m.currentPrice >= m.ema20;
  const above50 = m.currentPrice >= m.ema50;
  const above200 = m.currentPrice >= m.ema200;

  const hasCoreFundamentals = Boolean(
    fund &&
      (fund.roePct !== null ||
        fund.earningsGrowthPct !== null ||
        (isFin
          ? fund.priceToBook !== null
          : fund.revenueGrowthPct !== null || fund.debtToEquityRatio !== null || fund.trailingPe !== null))
  );

  // Dedicated 2-Horizon Quantitative Scoring & Risk Plans: Short-Term (15D–3M) & Long-Term (6M–5Y) ONLY
  const stEval = evaluateCandidate(
    stockInfo,
    m,
    bench?.ret1M ?? 0,
    bench?.ret3M ?? 0,
    'short_term',
    resolved.market,
    'nifty500',
    fund
  );
  const ltEval = evaluateCandidate(
    stockInfo,
    m,
    bench?.ret1M ?? 0,
    bench?.ret3M ?? 0,
    'long_term',
    resolved.market,
    'nifty500',
    fund
  );

  const sectionPlans: Record<DeepResearchPurpose, SectionRiskSnapshot> = {
    short_term: computeHdShortTermRiskPlan(m),
    long_term: computeHdLongTermRiskPlan(m, valuation.fairValue),
  };

  const { shortTermAnalysis, longTermAnalysis, suitabilityTag } = buildHdDualHorizonAnalyses({
    m,
    isFin,
    fund,
    hasCoreFundamentals,
    angleScores: stEval.angleScores,
    stRisk: sectionPlans.short_term,
    ltRisk: sectionPlans.long_term,
    valuationUpsidePct: valuation.upsidePct,
  });

  // Step 8 & 9: Trend Breakdown & Sector-Specific Fundamentals
  const trendBreakdown = buildTrendBreakdown(m);
  const sectorFundPack = buildSectorFundamentals(isFin, fund);
  const dataIntegrity: ExchangeDataIntegrity = {
    requestedExchange: requestedMarket,
    resolvedExchange: m.exchange === 'BSE' ? 'BSE' : 'NSE',
    yahooSymbol: m.yahooSymbol,
    asOfDate: m.asOfDate,
    isStale: Boolean(m.isStale),
    staleWarning: m.staleWarning,
    marketCapCrossCheckNote: fund?.marketCapCrossCheckNote,
  };

  // Pick primary display horizon strictly from Short-Term vs Long-Term
  let bestFitSection: DeepResearchPurpose | 'avoid';
  if (suitabilityTag === 'Avoid Both (Weak / Risky)') {
    bestFitSection = 'avoid';
  } else if (suitabilityTag === 'Suitable for Short-Term Only') {
    bestFitSection = 'short_term';
  } else if (suitabilityTag === 'Suitable for Long-Term Only') {
    bestFitSection = 'long_term';
  } else {
    bestFitSection = shortTermAnalysis.rating >= longTermAnalysis.rating ? 'short_term' : 'long_term';
  }

  const evalRes = bestFitSection === 'long_term' ? ltEval : stEval;
  const risk =
    bestFitSection === 'long_term'
      ? sectionPlans.long_term
      : sectionPlans.short_term;

  // Invalid levels must NEVER show BUY or green high rating
  if (!risk.levelsValid) {
    bestFitSection = 'avoid';
  }

  const primaryHorizonRating =
    bestFitSection === 'long_term'
      ? longTermAnalysis.rating
      : bestFitSection === 'short_term'
        ? shortTermAnalysis.rating
        : Math.max(shortTermAnalysis.rating, longTermAnalysis.rating);

  const finalHdRating =
    bestFitSection === 'avoid' || !risk.levelsValid
      ? round2(Math.min(primaryHorizonRating, m.isMultiYearWeak || !risk.levelsValid ? 4.8 : 5.2))
      : primaryHorizonRating;

  const isChronicMultiYearLaggard = m.isMultiYearWeak && m.ret3Y <= -10;
  const maBullCount = (above20 ? 1 : 0) + (above50 ? 1 : 0) + (above200 ? 1 : 0);
  const trueUptrend = above50 && above200 && m.ema200SlopePct > 0.3 && !m.isMultiYearWeak;
  const maSignal = m.isMultiYearWeak
    ? maBullCount <= 1
      ? 'Sell'
      : isChronicMultiYearLaggard
        ? 'Neutral (Multi-Year Weak)'
        : 'Neutral (Deep Correction)'
    : maBullCount === 3 && trueUptrend
      ? 'Strong Buy'
      : maBullCount >= 2 && m.ema200SlopePct >= 0
        ? 'Buy'
        : maBullCount === 0
          ? 'Sell'
          : 'Neutral';

  const indSignal =
    m.macdHist > 0 && m.rsi14 >= 45 && m.rsi14 <= 65 && m.volumeRatio >= 0.8
      ? 'Buy'
      : (m.macdHist < 0 && m.rsi14 < 45) || (m.isMultiYearWeak && m.ret3M < 0)
        ? 'Sell'
        : 'Neutral';

  // Step 2 & Step 5: Overall technical signal respects RSI entry gate and level validity (no BUY when RSI > 65, < 45, or levels invalid!)
  const overallSignal =
    !risk.levelsValid || m.isMultiYearWeak || isIlliquid
      ? m.ret3M < 0 || maBullCount <= 1 || !risk.levelsValid
        ? 'Sell'
        : 'Neutral'
      : !risk.buySignalAllowed
        ? 'Neutral'
        : maSignal === 'Strong Buy' && indSignal === 'Buy' && m.ret3M > 2
          ? 'Strong Buy'
          : (maSignal === 'Strong Buy' || maSignal === 'Buy') && indSignal !== 'Sell'
            ? 'Buy'
            : maSignal === 'Sell'
              ? 'Sell'
              : 'Neutral';

  const fairValue = valuation.fairValue;
  const fairValueUpsidePct = valuation.upsidePct;
  const isEn = language === 'en';

  // Step 9: Key Indicators — Banking hides distorted Sales Growth and shows PAT, ROE, P/B, ROA; missing values show DATA NOT AVAILABLE
  const keyIndicators = [
    {
      label: 'Market Cap',
      value:
        fund?.marketCapCr !== null && fund?.marketCapCr !== undefined
          ? `₹${Math.round(fund.marketCapCr).toLocaleString('en-IN')} Cr`
          : DATA_NOT_AVAILABLE,
    },
    ...(isFin
      ? [
          {
            label: 'PAT Growth',
            value:
              fund?.earningsGrowthPct !== null && fund?.earningsGrowthPct !== undefined
                ? `${fund.earningsGrowthPct >= 0 ? '+' : ''}${fund.earningsGrowthPct.toFixed(1)}%`
                : DATA_NOT_AVAILABLE,
          },
          {
            label: 'ROE',
            value:
              fund?.roePct !== null && fund?.roePct !== undefined
                ? `${fund.roePct.toFixed(1)}%`
                : DATA_NOT_AVAILABLE,
          },
          {
            label: 'Price / Book',
            value:
              fund?.priceToBook !== null && fund?.priceToBook !== undefined
                ? `${fund.priceToBook.toFixed(2)}x`
                : DATA_NOT_AVAILABLE,
          },
          {
            label: 'Asset Quality (ROA)',
            value:
              fund?.returnOnAssetsPct !== null && fund?.returnOnAssetsPct !== undefined
                ? `${fund.returnOnAssetsPct.toFixed(2)}%`
                : DATA_NOT_AVAILABLE,
          },
        ]
      : [
          {
            label: 'Stock P/E',
            value:
              fund?.trailingPe !== null && fund?.trailingPe !== undefined
                ? `${fund.trailingPe.toFixed(1)}x`
                : DATA_NOT_AVAILABLE,
          },
          {
            label: 'ROE',
            value:
              fund?.roePct !== null && fund?.roePct !== undefined
                ? `${fund.roePct.toFixed(1)}%`
                : DATA_NOT_AVAILABLE,
          },
          {
            label: 'PAT Growth',
            value:
              fund?.earningsGrowthPct !== null && fund?.earningsGrowthPct !== undefined
                ? `${fund.earningsGrowthPct >= 0 ? '+' : ''}${fund.earningsGrowthPct.toFixed(1)}%`
                : DATA_NOT_AVAILABLE,
          },
          {
            label: 'Sales Growth',
            value:
              fund?.revenueGrowthPct !== null && fund?.revenueGrowthPct !== undefined
                ? `${fund.revenueGrowthPct >= 0 ? '+' : ''}${fund.revenueGrowthPct.toFixed(1)}%`
                : DATA_NOT_AVAILABLE,
          },
          {
            label: 'Debt / Equity',
            value:
              fund?.debtToEquityRatio !== null && fund?.debtToEquityRatio !== undefined
                ? `${fund.debtToEquityRatio.toFixed(2)}x`
                : DATA_NOT_AVAILABLE,
          },
        ]),
    {
      label: `${m.ret3YLabel} Trend`,
      value: `${m.ret3Y >= 0 ? '+' : ''}${m.ret3Y}% (${m.drawdownFromHighPct}% vs Peak)`,
    },
    {
      label: '52-Week Range',
      value: `${fmtCurrency(m.fiftyTwoWeekLow, m.currency)} – ${fmtCurrency(m.fiftyTwoWeekHigh, m.currency)}`,
    },
    { label: '20 / 50 / 200 EMA', value: `${fmtCurrency(m.ema20, m.currency)} / ${fmtCurrency(m.ema50, m.currency)} / ${fmtCurrency(m.ema200, m.currency)}` },
    { label: 'RSI (14) · Vol', value: `${m.rsi14} · ${m.volumeRatio}x` },
    { label: 'Valuation Basis', value: valuation.basisLabel },
  ].slice(0, 12);

  const momentum = [
    { period: '1 Week', returnPct: `${m.ret1W >= 0 ? '+' : ''}${m.ret1W}%` },
    { period: '1 Month', returnPct: `${m.ret1M >= 0 ? '+' : ''}${m.ret1M}%` },
    { period: '3 Months', returnPct: `${m.ret3M >= 0 ? '+' : ''}${m.ret3M}%` },
    { period: '1 Year', returnPct: `${m.ret1Y >= 0 ? '+' : ''}${m.ret1Y}%` },
    { period: m.ret3YLabel, returnPct: `${m.ret3Y >= 0 ? '+' : ''}${m.ret3Y}%` },
    { period: `vs Peak (${fmtCurrency(m.multiYearHigh, m.currency)})`, returnPct: `${m.drawdownFromHighPct}%` },
  ];

  // Banking summary explicitly prioritizes PAT, ROE, P/B and excludes distorted raw Sales Growth
  const liveFundSummaryLine = fund
    ? isFin
      ? [
          fund.earningsGrowthPct !== null ? `PAT ${fund.earningsGrowthPct >= 0 ? '+' : ''}${fund.earningsGrowthPct.toFixed(1)}%` : '',
          fund.roePct !== null ? `ROE ${fund.roePct.toFixed(1)}%` : '',
          fund.priceToBook !== null ? `P/B ${fund.priceToBook.toFixed(2)}x` : '',
          fund.returnOnAssetsPct !== null && fund.returnOnAssetsPct !== undefined ? `ROA ${fund.returnOnAssetsPct.toFixed(2)}%` : '',
        ]
          .filter(Boolean)
          .join(' · ') || DATA_NOT_AVAILABLE
      : [
          fund.roePct !== null ? `ROE ${fund.roePct.toFixed(1)}%` : '',
          fund.trailingPe !== null ? `P/E ${fund.trailingPe.toFixed(1)}x` : '',
          fund.revenueGrowthPct !== null ? `Sales ${fund.revenueGrowthPct >= 0 ? '+' : ''}${fund.revenueGrowthPct.toFixed(1)}%` : '',
          fund.earningsGrowthPct !== null ? `PAT ${fund.earningsGrowthPct >= 0 ? '+' : ''}${fund.earningsGrowthPct.toFixed(1)}%` : '',
          fund.debtToEquityRatio !== null ? `Debt/Equity ${fund.debtToEquityRatio.toFixed(2)}x` : '',
        ]
          .filter(Boolean)
          .join(' · ') || DATA_NOT_AVAILABLE
    : DATA_NOT_AVAILABLE;

  const strengths = [
    !m.isMultiYearWeak && m.currentPrice >= m.ema50
      ? `Price 50 EMA (${fmtCurrency(m.ema50, m.currency)}) ke upar bullish structure me hai.`
      : `52W low (${fmtCurrency(m.fiftyTwoWeekLow, m.currency)}) ke upar base banane ki koshish kar raha hai.`,
    isIlliquid
      ? `Liquidity low hai (₹${m.avgTurnoverCr.toFixed(1)} Cr/day) — small sizing rakhein.`
      : `Daily liquidity healthy (₹${m.avgTurnoverCr.toFixed(1)} Cr/day · Volume ${m.volumeRatio}x avg).`,
    liveFundSummaryLine !== DATA_NOT_AVAILABLE
      ? liveFundSummaryLine
      : `Live fundamentals: ${DATA_NOT_AVAILABLE} (verify exchange filings).`,
  ];

  const hasNegativeNewsFlag = Boolean(
    newsSummary &&
      (newsSummary.hasNegativeRedFlag ||
        (newsSummary.negativeCount > newsSummary.positiveCount && newsSummary.negativeCount >= 1))
  );
  const topNegativeHeadline = newsSummary?.items.find((it) => it.sentiment === 'Negative')?.title;

  const weaknesses = [
    ...(m.isStale && m.staleWarning ? [m.staleWarning] : []),
    ...(m.isCircuitLocked
      ? [
          `Circuit-Locked / Execution Risk: Last 15 sessions me ${m.circuitLockCount15d ?? 2} baar High = Low = Close detect hua hai (Safety Score capped at 3.0).`,
        ]
      : []),
    ...(hasNegativeNewsFlag
      ? [
          `Negative News Headline Alert: ${topNegativeHeadline || 'Recent negative news flow detected — verify before sizing up.'}`,
        ]
      : []),
    ...(!risk.levelsValid ? ['Risk/Reward level validation failed (SL < Entry < T1 < T2 violated) — NO BUY.'] : []),
    ...(m.isMultiYearWeak
      ? [
          isChronicMultiYearLaggard
            ? `Multi-year weak trend: ${m.ret3YLabel} return ${m.ret3Y}% aur peak (${fmtCurrency(m.multiYearHigh, m.currency)}) se ${m.drawdownFromHighPct}% neeche hai — value trap risk.`
            : `Deep correction / active downtrend: Peak (${fmtCurrency(m.multiYearHigh, m.currency)}) se ${m.drawdownFromHighPct}% neeche hai (1Y ${m.ret1Y >= 0 ? '+' : ''}${m.ret1Y}%, 3M ${m.ret3M >= 0 ? '+' : ''}${m.ret3M}%) — falling knife risk.`,
        ]
      : []),
    ...(isIlliquid
      ? [`Very low daily liquidity (₹${m.avgTurnoverCr.toFixed(1)} Cr/day) aur Volume ${m.volumeRatio}x — slippage risk high.`]
      : []),
    ...(m.volumeRatio < 0.65 && !isIlliquid
      ? [`Volume dry hai (${m.volumeRatio}x of 20-day avg) — institutional buying interest kam hai.`]
      : []),
    m.rsi14 > 68
      ? `RSI (${m.rsi14} > 68) overbought hai — CMP chase mat karein; Wait for Pullback near 20 EMA (${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)}).`
      : m.rsi14 > 65
        ? `RSI (${m.rsi14}) 65–68 WAIT zone me hai — fresh CMP buy se bachein.`
        : m.rsi14 < 45
          ? `RSI (${m.rsi14} < 45) weak momentum me hai — no fresh BUY.`
          : m.currentPrice < m.ema200
            ? `Price abhi 200 EMA (${fmtCurrency(m.ema200, m.currency)}) ke neeche hai.`
            : `52-week high (${fmtCurrency(m.fiftyTwoWeekHigh, m.currency)}) ke paas supply resistance aa sakta hai.`,
    `Strict Stop Loss ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}) follow karein.`,
  ].slice(0, 5);

  const sources: GroundingSource[] = [
    {
      index: 1,
      title: `${resolved.symbol} Live ${m.exchange} Exchange & Fundamental Data`,
      uri: m.chartUrl,
      domain: 'finance.yahoo.com',
    },
    ...(newsSummary?.sources || []).slice(0, 4).map((src, idx) => ({
      ...src,
      index: idx + 2,
    })),
  ];

  const avoidReasons: string[] = [];
  if (!risk.levelsValid) avoidReasons.push('invalid SL/Entry/Target validation');
  if (m.isMultiYearWeak) {
    avoidReasons.push(
      isChronicMultiYearLaggard
        ? `${m.ret3YLabel} trend weak (${m.ret3Y}%, peak se ${m.drawdownFromHighPct}%)`
        : `deep correction / downtrend (peak se ${m.drawdownFromHighPct}%, 3M ${m.ret3M >= 0 ? '+' : ''}${m.ret3M}%)`
    );
  }
  if (isIlliquid) avoidReasons.push(`low daily liquidity (₹${m.avgTurnoverCr.toFixed(1)} Cr/d)`);
  if (m.volumeRatio < 0.6) avoidReasons.push(`weak volume (${m.volumeRatio}x avg)`);
  if (!above50 && !above200) avoidReasons.push('price below 50 & 200 EMA');
  if (m.rsi14 < 45) avoidReasons.push(`weak RSI (${m.rsi14} < 45)`);

  // Step 2 & Step 5: Verdict strictly aligns with RSI gate, level validity & independent horizon ratings
  const verdict = !risk.levelsValid
    ? 'Invalid Levels — No BUY'
    : bestFitSection === 'avoid'
      ? isChronicMultiYearLaggard
        ? 'Multi-Year Weak — Avoid Now'
        : m.isMultiYearWeak
          ? 'Deep Correction / Downtrend — Avoid Now'
          : 'Weak / Risky — Avoid Now'
      : !risk.buySignalAllowed
        ? risk.actionLabel || 'Wait for Pullback near 20 EMA'
        : finalHdRating >= 6.8
          ? 'Bullish — CMP Entry Allowed'
          : 'Neutral — Wait Confirmation';

  const simpleSummary =
    bestFitSection === 'avoid' || !risk.levelsValid
      ? isEn
        ? `${m.companyName} (${m.exchange}) is at ${fmtCurrency(m.currentPrice, m.currency)} (${m.dayChangePct >= 0 ? '+' : ''}${m.dayChangePct}% on ${m.asOfDate}). Suitability: ${suitabilityTag}. Short-Term ${shortTermAnalysis.rating}/10 (${shortTermAnalysis.recommendation}) · Long-Term ${longTermAnalysis.rating}/10 (${longTermAnalysis.recommendation}). Avoid fresh buying due to ${avoidReasons.join(', ') || 'weak trend/levels'}.`
        : `${m.companyName} (${m.exchange}) abhi ${fmtCurrency(m.currentPrice, m.currency)} (${m.dayChangePct >= 0 ? '+' : ''}${m.dayChangePct}%, data ${m.asOfDate}) par trade kar raha hai. Suitability: ${suitabilityTag}. Short-Term ${shortTermAnalysis.rating}/10 (${shortTermAnalysis.recommendation}) · Long-Term ${longTermAnalysis.rating}/10 (${longTermAnalysis.recommendation}). Fresh buying se bachein (${avoidReasons.join(', ') || 'weak structure'}).`
      : isEn
        ? `${m.companyName} (${m.exchange}) is at ${fmtCurrency(m.currentPrice, m.currency)} (${m.dayChangePct >= 0 ? '+' : ''}${m.dayChangePct}% on ${m.asOfDate}). Suitability: ${suitabilityTag}. Short-Term ${shortTermAnalysis.rating}/10 (${shortTermAnalysis.recommendation}) · Long-Term ${longTermAnalysis.rating}/10 (${longTermAnalysis.recommendation}). Action: ${risk.actionLabel} (RSI ${m.rsi14}, ATR ₹${risk.atrRs}).`
        : `${m.companyName} (${m.exchange}) abhi ${fmtCurrency(m.currentPrice, m.currency)} (${m.dayChangePct >= 0 ? '+' : ''}${m.dayChangePct}%, data ${m.asOfDate}) par trade kar raha hai. Suitability: ${suitabilityTag}. Short-Term ${shortTermAnalysis.rating}/10 (${shortTermAnalysis.recommendation}) · Long-Term ${longTermAnalysis.rating}/10 (${longTermAnalysis.recommendation}). Action: ${risk.actionLabel} (RSI ${m.rsi14}, ATR ₹${risk.atrRs}).`;

  const trapAlert = !risk.levelsValid
    ? 'Invalid Risk:Reward or SL/Entry hierarchy detected — strictly NO BUY.'
    : m.isCircuitLocked
      ? `Circuit-Locked / Execution Risk: Last 15 sessions me ${m.circuitLockCount15d ?? 2} circuit-lock days (High = Low = Close) mile hain — Safety Score 3.0 par capped hai.`
      : m.isStale && m.staleWarning
        ? m.staleWarning
        : isChronicMultiYearLaggard
          ? `Multi-Year Laggard / Value-Trap Alert: Stock ${m.ret3YLabel} me ${m.ret3Y}% down hai aur peak (${fmtCurrency(m.multiYearHigh, m.currency)}) se ${m.drawdownFromHighPct}% neeche hai.`
          : m.isMultiYearWeak
            ? `Deep Correction / Falling-Knife Alert: Stock peak (${fmtCurrency(m.multiYearHigh, m.currency)}) se ${m.drawdownFromHighPct}% neeche hai. Jab tak 50 EMA (${fmtCurrency(m.ema50, m.currency)}) reclaim na ho, fresh buying avoid karein.`
            : hasNegativeNewsFlag
              ? `Negative News Alert: ${topNegativeHeadline || 'Negative headline flow detected in Google News RSS — verify impact before entering.'}`
              : m.rsi14 > 68
                ? `Overbought Alert (RSI ${m.rsi14} > 68): CMP par buy mat karein — Wait for Pullback near 20 EMA (${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)}).`
                : m.rsi14 > 65
                  ? `WAIT Zone (RSI ${m.rsi14} between 65–68): Fresh CMP buy avoid karein; 20 EMA (${fmtCurrency(m.ema20, m.currency)}) pullback dekhein.`
                  : m.rsi14 < 45
                    ? `Weak Momentum Alert (RSI ${m.rsi14} < 45): No fresh BUY until RSI recovers into 45–65 zone.`
                    : `Strict Stoploss ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}) follow karein.`;

  const entryRule = !risk.levelsValid
    ? 'Invalid level validation (SL < Entry < Target 1 < Target 2 required) — NO BUY.'
    : bestFitSection === 'avoid'
      ? isEn
        ? `AVOID fresh buying right now (${avoidReasons.join(', ') || 'weak setup'}).`
        : `Abhi fresh buying AVOID karein (${avoidReasons.join(', ') || 'weak setup'}).`
      : risk.buySignalAllowed
        ? isEn
          ? `${risk.actionLabel}: Entry Zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} (RSI ${m.rsi14} in 45–65 & within 3% of 20 EMA ${fmtCurrency(m.ema20, m.currency)}).`
          : `${risk.actionLabel}: Entry Zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} (RSI ${m.rsi14} healthy 45–65 zone & 20 EMA ${fmtCurrency(m.ema20, m.currency)} ke 3% ke andar).`
        : isEn
          ? `${risk.actionLabel}: Do NOT buy at CMP (${fmtCurrency(m.currentPrice, m.currency)}). Entry Zone near 20 EMA: ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)}.`
          : `${risk.actionLabel}: CMP (${fmtCurrency(m.currentPrice, m.currency)}) par buy mat karein. 20 EMA pullback Entry Zone: ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)}.`;

  const exitRule =
    bestFitSection === 'long_term'
      ? `Positional SL ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}). Book 30% at Target 1 (${fmtCurrency(risk.target1, m.currency)}) & trail SL to ${fmtCurrency(risk.trailedSlAfterT1 ?? risk.stopLoss, m.currency)} for Core 70% Target 2 (${fmtCurrency(risk.target2, m.currency)} · ${risk.holdingWindow}).`
      : `Strict SL ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}). Book 50% at Target 1 (${fmtCurrency(risk.target1, m.currency)}) & trail SL to ${fmtCurrency(risk.trailedSlAfterT1 ?? risk.stopLoss, m.currency)} for remaining 50% Target 2 (${fmtCurrency(risk.target2, m.currency)} · ${risk.holdingWindow}).`;

  const resolvedMode: DeepResearchMode =
    options?.mode === 'EXISTING_HOLDING' ? 'EXISTING_HOLDING' : 'FRESH_RESEARCH';
  const resolvedPurpose: DeepResearchPurpose | undefined = options?.purpose;
  const activePurposeForAudit: DeepResearchPurpose =
    resolvedPurpose || (bestFitSection === 'long_term' ? 'long_term' : 'short_term');

  const positionAudit =
    resolvedMode === 'EXISTING_HOLDING' &&
    options?.holding &&
    Number.isFinite(options.holding.buyPrice) &&
    options.holding.buyPrice > 0 &&
    Number.isFinite(options.holding.quantity) &&
    options.holding.quantity > 0
      ? evaluateExistingHoldingPosition({
          holding: options.holding,
          purpose: activePurposeForAudit,
          selectedPlan: sectionPlans[activePurposeForAudit],
          currentPrice: m.currentPrice,
          ema20: m.ema20,
          ema50: m.ema50,
          nearestPivotLow: m.pivotLows.length > 0 ? m.pivotLows[0] : m.low10,
          rsi14: m.rsi14,
          isMultiYearWeak: m.isMultiYearWeak,
          isIlliquid,
          isCircuitLocked: Boolean(m.isCircuitLocked),
          isFin,
          fund,
          valuationUpsidePct: valuation.upsidePct,
          asOfDate: m.asOfDate,
          currency: m.currency,
        })
      : undefined;

  return {
    id: `hdr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    query,
    symbol: resolved.symbol,
    companyName: stockInfo.name,
    exchange: m.exchange,
    sector: stockInfo.sector,
    currency: m.currency,
    currentPrice: m.currentPrice,
    prevClose: m.prevClose,
    dayChangePct: m.dayChangePct,
    asOfDate: m.asOfDate,
    hdRating: finalHdRating,
    fairValue,
    fairValueUpsidePct,
    verdict,
    bestFitSection,
    selectedPurpose: resolvedPurpose,
    mode: resolvedMode,
    plannedCapital: options?.plannedCapital,
    isCircuitLocked: Boolean(m.isCircuitLocked),
    circuitLockCount15d: m.circuitLockCount15d ?? 0,
    positionAudit,
    simpleSummary,
    keyIndicators,
    technicalSummary: {
      overall: overallSignal,
      movingAverages: maSignal,
      indicators: indSignal,
    },
    momentum,
    strengths,
    weaknesses,
    bullCase: [
      liveFundSummaryLine !== DATA_NOT_AVAILABLE
        ? liveFundSummaryLine
        : `Live fundamentals: ${DATA_NOT_AVAILABLE}`,
      `Conservative fair value (${fmtCurrency(fairValue, m.currency)}) based on ${valuation.basisLabel}.`,
      bestFitSection === 'avoid' || !risk.levelsValid
        ? `Turnaround trigger: sustained close above 52W High (${fmtCurrency(m.fiftyTwoWeekHigh, m.currency)}) with rising volume.`
        : `Data-driven Target 1 (${fmtCurrency(risk.target1, m.currency)}) & Target 2 (${fmtCurrency(risk.target2, m.currency)}): ${risk.targetLogic}.`,
    ],
    bearCase: [
      ...(m.isMultiYearWeak
        ? [
            isChronicMultiYearLaggard
              ? `Stock has underperformed over ${m.ret3YLabel} (${m.ret3Y}%) and remains ${m.drawdownFromHighPct}% below peak (${fmtCurrency(m.multiYearHigh, m.currency)}).`
              : `Stock is in a deep ${m.drawdownFromHighPct}% correction from peak (${fmtCurrency(m.multiYearHigh, m.currency)}) with weak 3M momentum (${m.ret3M >= 0 ? '+' : ''}${m.ret3M}%).`,
          ]
        : []),
      `Break below Strict SL ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}) invalidates setup.`,
      fund?.trailingPe && !isFin && fund.trailingPe > 45
        ? `Rich valuation (P/E ${fund.trailingPe.toFixed(1)}x) increases earnings disappointment drawdown risk.`
        : `Overhead supply near 52W High (${fmtCurrency(m.fiftyTwoWeekHigh, m.currency)}) can cap rallies.`,
    ],
    swot: {
      strengths: [
        liveFundSummaryLine !== DATA_NOT_AVAILABLE ? liveFundSummaryLine : `Live fundamentals: ${DATA_NOT_AVAILABLE}`,
        isIlliquid
          ? `Low daily turnover (₹${m.avgTurnoverCr.toFixed(1)} Cr/day)`
          : `Healthy liquidity (₹${m.avgTurnoverCr.toFixed(1)} Cr/day)`,
      ],
      weaknesses: [
        ...(m.isCircuitLocked ? [`Circuit-Locked / Execution Risk (${m.circuitLockCount15d ?? 2}/15 sessions)`] : []),
        ...(m.isMultiYearWeak
          ? [`Trend drawdown (${m.drawdownFromHighPct}% from ${fmtCurrency(m.multiYearHigh, m.currency)})`]
          : []),
        ...(isIlliquid ? [`Low daily turnover (₹${m.avgTurnoverCr.toFixed(1)} Cr/day)`] : []),
        `Daily ATR volatility of ${fmtCurrency(risk.atrRs ?? m.atr14, m.currency)} (${m.atrPct.toFixed(1)}%/day)`,
      ],
      opportunities: [
        bestFitSection === 'avoid' || !risk.levelsValid
          ? `Monitor trend reversal & breakout above ${fmtCurrency(m.fiftyTwoWeekHigh, m.currency)}`
          : `Target path: ${risk.targetLogic}`,
        `Horizon: ${risk.holdingWindow} (${risk.expiryLogic})`,
      ],
      threats: [
        isChronicMultiYearLaggard
          ? 'Continued value-trap sideways/downward drift'
          : 'Market / index volatility & earnings surprise risk',
        'Unexpected asset-quality, margin, or regulatory news',
      ],
    },
    recentNews: newsSummary?.items ?? [],
    trapAlert,
    entryMin: risk.entryMin,
    entryMax: risk.entryMax,
    entryMid: risk.entryMid,
    stopLoss: risk.stopLoss,
    target1: risk.target1,
    target2: risk.target2,
    riskReward: risk.riskReward,
    holdingWindow: risk.holdingWindow,
    expiryDays: risk.expiryDays,
    slLogic: risk.slLogic,
    targetLogic: risk.targetLogic,
    expiryLogic: risk.expiryLogic,
    actionLabel: risk.actionLabel,
    rsiEntryStatus: risk.rsiEntryStatus,
    buySignalAllowed: risk.buySignalAllowed,
    levelsValid: risk.levelsValid,
    trailedSlAfterT1: risk.trailedSlAfterT1,
    shortTermAnalysis,
    longTermAnalysis,
    suitabilityTag,
    trendBreakdown,
    sectorFundamentals: sectorFundPack,
    dataIntegrity,
    sectionPlans,
    entryRule,
    exitRule,
    angles: {
      technical: {
        score: evalRes.angleScores.technical,
        summary: `${trendBreakdown.shortTermTrend} · ${trendBreakdown.longTermTrend}`,
        highlights: [trendBreakdown.momentumStatus, trendBreakdown.volumeConfirmation],
      },
      priceAction: {
        score: evalRes.angleScores.priceAction,
        summary: `${risk.targetLogic}. Support SL: ${risk.slLogic}.`,
        highlights: [
          `10D Low: ${fmtCurrency(m.low10, m.currency)} · 20D/60D High: ${fmtCurrency(Math.max(m.high20, m.high60), m.currency)}`,
          `3M Relative Strength vs ${m.exchange === 'BSE' ? 'Sensex' : 'Nifty'}: ${round2(m.ret3M - (bench?.ret3M ?? 0)) >= 0 ? '+' : ''}${round2(m.ret3M - (bench?.ret3M ?? 0))}% · Peak Drawdown: ${m.drawdownFromHighPct}%`,
        ],
      },
      fundamentals: {
        score: evalRes.angleScores.fundamentals,
        summary:
          liveFundSummaryLine !== DATA_NOT_AVAILABLE
            ? `${isFin ? 'Lending Financial Filter: ' : ''}${liveFundSummaryLine}`
            : `Live Fundamentals: ${DATA_NOT_AVAILABLE}`,
        highlights: [
          `Fair Value: ${fmtCurrency(fairValue, m.currency)} (${valuation.basisLabel})`,
          `Sector Mode: ${isFin ? 'Lending Financials (P/B)' : `${stockInfo.sector} (P/E)`}`,
        ],
      },
      ...(newsSummary && newsSummary.items.length > 0
        ? {
            news: {
              score: newsSummary.sentimentScore,
              summary: `${newsSummary.sentimentLabel} (${newsSummary.positiveCount} Pos / ${newsSummary.negativeCount} Neg / ${newsSummary.neutralCount} Neutral)`,
              highlights: newsSummary.items.slice(0, 2).map((n) => `${n.title} (${n.date})`),
            },
          }
        : {}),
      safety: {
        score: evalRes.angleScores.safety,
        summary: `${m.isCircuitLocked ? 'CIRCUIT-LOCKED RISK · ' : ''}Daily turnover ₹${m.avgTurnoverCr.toFixed(1)} Cr · ${risk.holdingWindow} · ${risk.actionLabel}.`,
        highlights: [
          `Strict SL: ${fmtCurrency(risk.stopLoss, m.currency)} · Trailed SL (post-T1): ${fmtCurrency(risk.trailedSlAfterT1 ?? risk.stopLoss, m.currency)}`,
          `R:R (Entry_Mid): ${risk.riskReward}`,
        ],
      },
    },
    parameters: evalRes.parameters,
    sources,
    language,
    market: resolved.market,
    createdAt: new Date().toISOString(),
  };
}

function withSoftTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

export async function buildDeepResearchLive(
  query: string,
  market: SwingMarket,
  language: ResearchLanguage,
  options?: DeepResearchOptions
): Promise<StockDeepReport> {
  const resolved = await resolveSymbolQuery(query, market);
  if (!resolved) {
    throw new Error(
      market === 'BSE'
        ? 'BSE stock symbol ya 6-digit scrip code (e.g. 500180, HDFCBANK) samajh nahi aaya.'
        : 'NSE stock symbol samajh nahi aaya. Sahi NSE symbol likhein (e.g. HDFCBANK, TATASTEEL, TCS).'
    );
  }

  const benchSymbol = resolved.market === 'BSE' ? '^BSESN' : '^NSEI';
  const [mRes, benchRes, fundRes, newsRes] = await Promise.allSettled([
    fetchChartMetrics(resolved.symbol, resolved.market),
    fetchChartMetrics(benchSymbol, resolved.market),
    fetchLiveFundamentals(resolved.symbol, resolved.market),
    withSoftTimeout(fetchGoogleNews(resolved.symbol, resolved.companyName, resolved.market), 1200),
  ]);

  const m = mRes.status === 'fulfilled' ? mRes.value : null;
  const bench = benchRes.status === 'fulfilled' ? benchRes.value : null;
  const fund = fundRes.status === 'fulfilled' ? fundRes.value : null;
  const newsSummary = newsRes.status === 'fulfilled' ? newsRes.value : null;

  if (!m) {
    throw new Error(
      `"${resolved.symbol}" ka ${resolved.market} exchange par live data nahi mil paya (NSE/BSE data strict separate hai). Symbol verify karke retry karein.`
    );
  }

  return buildDeepResearchFromData({
    query,
    requestedMarket: market,
    resolved,
    m,
    bench,
    fund,
    language,
    newsSummary,
    options,
  });
}

// ============================================================================
// DEDICATED 1-DAY (<= 24H) BREAKING NEWS STRONG BUY + AUTO NO-ENTRY ENGINE
// ============================================================================

interface RawBreakingNewsItem {
  title: string;
  sourceName: string;
  link: string;
  publisherUrl?: string;
  publishedAt: string;
  publishedMs: number;
  ageHours: number;
  sourceTier?: NewsSourceTier;
  sourcePriority?: number;
}

const NEWS_GENERIC_NAME_TOKENS = new Set([
  'india',
  'indian',
  'limited',
  'ltd',
  'corp',
  'corporation',
  'company',
  'industries',
  'enterprises',
  'solutions',
  'services',
  'technologies',
  'tech',
  'financial',
  'finance',
  'bank',
  'banks',
  'group',
  'holdings',
  'global',
  'international',
  'power',
  'energy',
  'infra',
  'infrastructure',
  'capital',
  'small',
  'pharma',
  'motors',
  'metals',
  'steel',
  'cement',
  'oil',
  'gas',
  'electric',
  'electronics',
  'systems',
  'labs',
  'life',
  'care',
  'health',
  'consumer',
  'retail',
  'foods',
  'agro',
  'auto',
  'telecom',
  'media',
  'realty',
  'housing',
  'insurance',
  'securities',
  'exchange',
  'shipping',
  'ports',
  'logistics',
]);

function matchesWordList(text: string, words: string[]): boolean {
  return words.some((w) => {
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(text);
  });
}

function classifyNewsCatalyst(headline: string): NewsCatalystType {
  const isRegulatoryDemandOrder =
    /\b(demand order|gst demand|tax demand|penalty order|show cause|court order|adjudication order|attachment order|sebi order)\b/i.test(
      headline
    );
  if (
    !isRegulatoryDemandOrder &&
    /\b(order win|order book|order inflow|wins.*order|bags.*order|bagged|awarded|contract|contracts|tender|project win|deal worth|letter of award|loa|mou)\b/i.test(
      headline
    )
  ) {
    return 'Order Win';
  }
  if (
    /\b(q1|q2|q3|q4|profit|pat|net profit|earnings|revenue|results|beats|ebitda|margin jumps|record profit)\b/i.test(
      headline
    )
  ) {
    return 'Strong Results';
  }
  if (
    /\b(approval|approved|nod|clearance|clears|fda|usfda|sebi|rbi|license|launch|expansion|capex|commissioned|plant)\b/i.test(
      headline
    )
  ) {
    return 'Approval / Expansion';
  }
  if (
    /\b(buyback|dividend|bonus|split|stake|acquisition|acquires|merger|joint venture|jv)\b/i.test(
      headline
    )
  ) {
    return 'Corporate Action';
  }
  if (
    /\b(upgrade|upgraded|target price|target raised|raises target|hikes target|outperform|overweight|buy rating|initiates coverage|reiterates buy|brokerage)\b/i.test(
      headline
    )
  ) {
    return 'Breakout / Upgrade';
  }
  return 'Market Catalyst';
}

function formatAgeHoursLabel(ageHours: number): string {
  if (ageHours < 1) {
    const mins = Math.max(1, Math.round(ageHours * 60));
    return `${mins}m ago`;
  }
  return `${Math.round(ageHours * 10) / 10}h ago`;
}

function evaluateNewsImpactStatus(params: {
  newsPublishedAt: string;
  newsAgeHours: number;
  currentPrice: number;
  dayChangePct: number;
  entryMax: number;
  stopLoss: number;
  target1: number;
  atr14: number;
  rsi14: number;
  currency: '₹';
  language: ResearchLanguage;
  qualityFailReason?: string;
}): {
  impactStatus: NewsImpactStatus;
  callStatus: 'ACTIVE' | 'UPCOMING_OPEN' | 'TARGET_1_HIT' | 'TARGET_2_HIT' | 'T1_CLOSED_PROFIT' | 'SL_HIT' | 'CLOSED';
  isClosed: boolean;
  noEntryReason: string;
  impactWindowLabel: string;
  marketWindow: ReturnType<typeof computeNewsMarketWindow>;
} {
  const {
    newsPublishedAt,
    currentPrice,
    dayChangePct,
    entryMax,
    stopLoss,
    target1,
    atr14,
    rsi14,
    currency,
    language,
    qualityFailReason,
  } = params;
  const isEn = language === 'en';
  const marketWindow = computeNewsMarketWindow(newsPublishedAt);

  if (qualityFailReason) {
    return {
      impactStatus: 'NO_ENTRY_EFFECT_OVER',
      callStatus: 'CLOSED',
      isClosed: true,
      noEntryReason: qualityFailReason,
      impactWindowLabel: 'CLOSED · Filter Not Passed',
      marketWindow,
    };
  }

  const entryStartMs = Date.parse(marketWindow.entryWindowStartAt);
  const isPreOpen =
    marketWindow.marketSessionStatus === 'NEXT_MARKET_OPEN' ||
    (!Number.isNaN(entryStartMs) && Date.now() < entryStartMs);

  // Market-hours rule: off-market & weekend hours are NOT counted.
  // Call closes cleanly at 03:30 PM Market Close as CLOSED.
  if (marketWindow.isExpiredClosed) {
    return {
      impactStatus: 'NO_ENTRY_EFFECT_OVER',
      callStatus: 'CLOSED',
      isClosed: true,
      noEntryReason: isEn
        ? `Closed — ${marketWindow.tradingDateLabel} market session ended. Fresh entry is closed.`
        : `Closed — ${marketWindow.tradingDateLabel} ka market session poora ho chuka hai. Ab naya entry band hai.`,
      impactWindowLabel: marketWindow.statusHeadline,
      marketWindow,
    };
  }

  if (stopLoss > 0 && currentPrice <= stopLoss) {
    return {
      impactStatus: 'NO_ENTRY_EFFECT_OVER',
      callStatus: isPreOpen ? 'CLOSED' : 'SL_HIT',
      isClosed: true,
      noEntryReason: isEn
        ? `Closed — price (${fmtCurrency(currentPrice, currency)}) is at or below Stop Loss (${fmtCurrency(stopLoss, currency)}).`
        : `Closed — price (${fmtCurrency(currentPrice, currency)}) Stop Loss (${fmtCurrency(stopLoss, currency)}) ke neeche aa gaya.`,
      impactWindowLabel: isPreOpen ? 'Closed · Below Support SL' : 'Closed · SL Hit',
      marketWindow,
    };
  }

  // Fresh entry guard: a brand-new candidate call MUST have Target 1 strictly above Live Price.
  // Never create a pre-open or newly scanned call as "TARGET_1_HIT" before entry!
  if (target1 > 0 && currentPrice >= target1) {
    return {
      impactStatus: 'NO_ENTRY_EFFECT_OVER',
      callStatus: 'CLOSED',
      isClosed: true,
      noEntryReason: isEn
        ? `Closed (Already Extended) — live price (${fmtCurrency(currentPrice, currency)}) is already at/above Target 1 (${fmtCurrency(target1, currency)}). Fresh entry skipped.`
        : `Closed (Already Extended) — live price (${fmtCurrency(currentPrice, currency)}) Target 1 (${fmtCurrency(target1, currency)}) ke upar hai; fresh entry nahi ban sakti.`,
      impactWindowLabel: 'Closed · Target 1 Already Priced In',
      marketWindow,
    };
  }

  if (dayChangePct >= 7.5) {
    return {
      impactStatus: 'NO_ENTRY_EFFECT_OVER',
      callStatus: 'CLOSED',
      isClosed: true,
      noEntryReason: isEn
        ? `Closed (Priced In) — stock already jumped +${dayChangePct.toFixed(1)}% today. Avoid chasing late gap-ups.`
        : `Closed (Priced In) — stock aaj hi +${dayChangePct.toFixed(1)}% bhaag chuka hai. Late chase avoid karein.`,
      impactWindowLabel: `Closed · Priced In (+${dayChangePct.toFixed(1)}%)`,
      marketWindow,
    };
  }

  const chaseThreshold = entryMax + Math.max(atr14 * 0.95, entryMax * 0.02);
  if (entryMax > 0 && currentPrice > chaseThreshold) {
    return {
      impactStatus: 'NO_ENTRY_EFFECT_OVER',
      callStatus: 'CLOSED',
      isClosed: true,
      noEntryReason: isEn
        ? `Closed (Extended) — price (${fmtCurrency(currentPrice, currency)}) moved well above entry zone (${fmtCurrency(entryMax, currency)}).`
        : `Closed (Extended) — price (${fmtCurrency(currentPrice, currency)}) entry zone (${fmtCurrency(entryMax, currency)}) se kaafi upar nikal chuka hai.`,
      impactWindowLabel: 'Closed · Above Entry Zone',
      marketWindow,
    };
  }

  if (rsi14 > 76) {
    return {
      impactStatus: 'NO_ENTRY_EFFECT_OVER',
      callStatus: 'CLOSED',
      isClosed: true,
      noEntryReason: isEn
        ? `Closed (Exhausted RSI ${rsi14}) — post-news rally stretched; avoid fresh chase.`
        : `Closed (Exhausted RSI ${rsi14}) — rally stretch ho chuki hai, profit booking risk.`,
      impactWindowLabel: `Closed · RSI ${rsi14}`,
      marketWindow,
    };
  }

  return {
    impactStatus: 'STRONG_BUY_ACTIVE',
    callStatus: isPreOpen ? 'UPCOMING_OPEN' : 'ACTIVE',
    isClosed: false,
    noEntryReason: '',
    impactWindowLabel: marketWindow.statusHeadline,
    marketWindow,
  };
}

async function fetchOneDayRssFeed(
  query: string,
  _market: SwingMarket
): Promise<RawBreakingNewsItem[]> {
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`;

  try {
    const res = await fetch(rssUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const rawMatches = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 28);
    const nowMs = Date.now();
    const out: RawBreakingNewsItem[] = [];

    for (const m of rawMatches) {
      const block = m[1];
      const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
      const rawLink = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '';
      const rawDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '';
      const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || 'Market News';

      const title = decodeXml(rawTitle).replace(/\s+-\s+[^-]+$/, '').trim();
      const sourceName = decodeXml(rawSource).trim() || 'Market News';
      const sourceKey = sourceName.toLowerCase().replace(/[^a-z0-9]/g, '');
      const link = decodeXml(rawLink).trim();
      if (!title || BLOCKED_SOCIAL_NEWS_SOURCES.has(sourceKey)) continue;

      const parsedDate = rawDate ? new Date(rawDate) : new Date(nowMs);
      const publishedMs = Number.isNaN(parsedDate.getTime()) ? nowMs : parsedDate.getTime();
      const ageHours = Math.max(0, round2((nowMs - publishedMs) / (60 * 60 * 1000)));
      // Keep up to 72h so Friday post-close / Saturday / Sunday news stays eligible for Monday market open!
      if (ageHours > 72) continue;

      out.push({
        title,
        sourceName,
        link,
        publishedAt: new Date(publishedMs).toISOString(),
        publishedMs,
        ageHours,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function isNoiseTickerHeadline(title: string): boolean {
  const t = title.trim();
  if (t.length < 28) return true;

  // Strict Filler Blocker v2: blocks BOARD_MEETING_INTIMATION, schedules, trading window closures,
  // negative news, market wraps, and RESULTS without concrete positive YoY/QoQ numbers.
  const v2 = classifyNewsEventV2(t);
  if (v2.blocked) return true;

  const looksLikeQuotePage =
    /\b(share price|stock price|live nse|live bse|stock price & chart|nse live|bse live|today share price|price today)\b/i.test(
      t
    ) || /^[^:]{2,35}\s+(share|stock)\s+price\b/i.test(t);
  if (looksLikeQuotePage) return true;

  return false;
}

function buildStockMatchPatterns(stock: UniverseStock): RegExp[] {
  const patterns: RegExp[] = [];
  const sym = stock.symbol.trim().toUpperCase();

  // Special guard for BSE Ltd so generic "BSE and NSE" / "BSE Sensex" exchange mentions never false-match!
  if (sym === 'BSE') {
    patterns.push(/\bBSE\s+(Ltd\.?|Limited|shares?|stock|Q[1-4]|profit|revenue|surges|rallies|jumps|wins|bags|dividend|buyback)\b/i);
    patterns.push(/^BSE\b/i);
    return patterns;
  }

  if (sym.length >= 3) {
    const escapedSym = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    patterns.push(new RegExp(`\\b${escapedSym}\\b`, 'i'));
  }

  const cleanName = stock.name
    .replace(/\b(Ltd\.?|Limited|Inc\.?|Corp\.?|Corporation|Industries|Enterprises)\b/gi, '')
    .replace(/[^A-Za-z0-9\s&]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanName.length >= 4) {
    const escapedFull = cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    patterns.push(new RegExp(`\\b${escapedFull}\\b`, 'i'));
  }

  const words = cleanName.split(' ').filter((w) => w.length >= 3);
  if (words.length >= 2) {
    const twoWord = `${words[0]} ${words[1]}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    patterns.push(new RegExp(`\\b${twoWord}\\b`, 'i'));
  } else if (
    words.length === 1 &&
    words[0].length >= 5 &&
    !NEWS_GENERIC_NAME_TOKENS.has(words[0].toLowerCase())
  ) {
    const single = words[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    patterns.push(new RegExp(`\\b${single}\\b`, 'i'));
  }

  return patterns;
}

export async function scanBreakingNewsLive(params: {
  market: SwingMarket;
  language: ResearchLanguage;
  symbolQuery?: string;
  batchType?: NewsBatchType;
  nowMs?: number;
}): Promise<NewsDeskScanResponse> {
  const { market, language } = params;
  const batchType: NewsBatchType = params.batchType === 'LIVE_MARKET' ? 'LIVE_MARKET' : 'MORNING_BATCH';
  const nowMs = params.nowMs ?? Date.now();
  const nowIst = getIstDateParts(nowMs);
  const symbolQuery = (params.symbolQuery || '').trim();
  const isEn = language === 'en';

  // Unified India (NSE + BSE) catalog — NSE primary for dual-listed, BSE for BSE-exclusive stocks
  type TaggedUniverseStock = UniverseStock & { exchangeMarket: SwingMarket };
  const dedupedCatalog: TaggedUniverseStock[] = [];
  const catalogSeen = new Set<string>();
  for (const item of [...NIFTY_500_UNIVERSE, ...NIFTY_1000_HIGH_BETA_UNIVERSE]) {
    if (!catalogSeen.has(item.symbol)) {
      catalogSeen.add(item.symbol);
      dedupedCatalog.push({ ...item, exchangeMarket: 'NSE' });
    }
  }
  for (const item of BSE_LIQUID_UNIVERSE) {
    if (!catalogSeen.has(item.symbol)) {
      catalogSeen.add(item.symbol);
      dedupedCatalog.push({ ...item, exchangeMarket: 'BSE' });
    }
  }

  const feedQueries = [
    'NSE OR BSE stock "order win" OR "bagged" OR "awarded" OR "contract" OR "tender" when:1d',
    'NSE OR BSE stock "Q1" OR "Q2" OR "Q3" OR "Q4" "net profit" OR "PAT" OR "results" OR "beats" when:1d',
    'NSE OR BSE stock "USFDA" OR "approval" OR "expansion" OR "capex" OR "buyback" OR "acquisition" when:1d',
    'NSE OR BSE stock "upgrade" OR "target price" OR "buy rating" OR "MoU" OR "joint venture" when:1d',
  ];

  let targetedStock: TaggedUniverseStock | null = null;
  if (symbolQuery) {
    const resolved = await resolveSymbolQuery(symbolQuery, market);
    if (resolved) {
      const existing = dedupedCatalog.find((u) => u.symbol === resolved.symbol);
      targetedStock = existing
        ? { ...existing, exchangeMarket: resolved.market }
        : {
            symbol: resolved.symbol,
            name: resolved.companyName,
            sector: resolved.sector || 'Equities',
            mtf: true,
            roeHint: 'Verify live fundamentals',
            growthHint: 'Check latest quarterly results',
            exchangeMarket: resolved.market,
          };
      feedQueries.unshift(
        `"${targetedStock.symbol}" OR "${targetedStock.name.split(' ').slice(0, 2).join(' ')}" NSE OR BSE stock when:1d`
      );
    }
  }

  const [benchMetrics, marketFilter, asmGsm, ...feedResults] = await Promise.all([
    fetchChartMetrics('^NSEI', 'NSE'),
    fetchLiveMarketFilterSnapshot(),
    fetchNseAsmGsmSymbols(),
    ...feedQueries.map((q) => fetchOneDayRssFeed(q, 'NSE')),
  ]);

  const rawCombined: RawBreakingNewsItem[] = [];
  for (const list of feedResults) {
    for (const item of list) {
      if (isNoiseTickerHeadline(item.title)) continue;
      // In LIVE_MARKET mode, focus strictly on fresh breaking news from today's trading day (after 09:00 AM IST)
      if (batchType === 'LIVE_MARKET' && !targetedStock) {
        const pubIst = getIstDateParts(item.publishedMs);
        if (pubIst.dateIso !== nowIst.dateIso || pubIst.minutesOfDay < NEWS_DESK_CONFIG.PRE_OPEN_WINDOW_START_MIN) {
          continue;
        }
      }
      rawCombined.push(item);
    }
  }

  // Deduplicate same story across sources while preserving EARLIEST publish timestamp and highest source tier
  const allHeadlines = deduplicateNewsStories(rawCombined).sort(
    (a, b) => b.publishedMs - a.publishedMs
  );

  // Match fresh catalyst headlines against our unified NSE + BSE stock catalog
  const matchedMap = new Map<
    string,
    {
      stock: TaggedUniverseStock;
      headline: RawBreakingNewsItem;
      cls: ReturnType<typeof classifyNewsEventV2>;
    }
  >();

  const compiledCatalog = (targetedStock ? [targetedStock] : dedupedCatalog).map((stock) => ({
    stock,
    patterns: buildStockMatchPatterns(stock),
  }));

  for (const item of allHeadlines) {
    const cls = classifyNewsEventV2(item.title);
    if (!targetedStock && cls.blocked) {
      continue;
    }

    for (const entry of compiledCatalog) {
      if (entry.patterns.some((rx) => rx.test(item.title))) {
        const existing = matchedMap.get(entry.stock.symbol);
        const betterCandidate =
          !existing ||
          (!cls.blocked && existing.cls.blocked) ||
          ((item.sourcePriority ?? 3) < (existing.headline.sourcePriority ?? 3) && !cls.blocked) ||
          (item.ageHours < existing.headline.ageHours && !cls.blocked);
        if (betterCandidate) {
          matchedMap.set(entry.stock.symbol, {
            stock: entry.stock,
            headline: item,
            cls,
          });
        }
        if (!targetedStock) break;
      }
    }
  }

  // If broad scan found very few direct headline matches, check targeted 1-day catalyst RSS for top liquid leaders
  if (!targetedStock && matchedMap.size < 4) {
    const topWatch = dedupedCatalog.slice(0, 14);
    const targetedFeeds = await mapWithConcurrency(topWatch, 7, async (stock) => {
      const q = `"${stock.name.split(' ').slice(0, 2).join(' ')}" (order OR profit OR results OR upgrade OR approval OR contract OR buyback) when:1d`;
      const items = await fetchOneDayRssFeed(q, stock.exchangeMarket);
      return { stock, items };
    });

    for (const { stock, items } of targetedFeeds) {
      if (matchedMap.has(stock.symbol)) continue;
      const patterns = buildStockMatchPatterns(stock);
      const dedupItems = deduplicateNewsStories(items);
      const best = dedupItems.find((it) => {
        if (isNoiseTickerHeadline(it.title)) return false;
        if (!patterns.some((rx) => rx.test(it.title))) return false;
        if (batchType === 'LIVE_MARKET') {
          const pubIst = getIstDateParts(it.publishedMs);
          if (pubIst.dateIso !== nowIst.dateIso || pubIst.minutesOfDay < NEWS_DESK_CONFIG.PRE_OPEN_WINDOW_START_MIN) {
            return false;
          }
        }
        const cls = classifyNewsEventV2(it.title);
        return !cls.blocked;
      });
      if (best) {
        matchedMap.set(stock.symbol, {
          stock,
          headline: best,
          cls: classifyNewsEventV2(best.title),
        });
      }
    }
  }

  const matchedEntries = Array.from(matchedMap.values())
    .sort((a, b) => a.headline.ageHours - b.headline.ageHours)
    .slice(0, 14);

  const benchRet1M = benchMetrics?.ret1M ?? 0;
  const benchRet3M = benchMetrics?.ret3M ?? 0;

  // Run full 8-point + quant verification on every matched fresh-news stock
  const evaluated = await mapWithConcurrency(matchedEntries, 6, async (entry) => {
    const { stock, headline, cls } = entry;
    if (!targetedStock && cls.blocked) return null;

    const stockMarket: SwingMarket = stock.exchangeMarket;
    const isPreOpenWindowNow =
      batchType === 'MORNING_BATCH' &&
      nowIst.minutesOfDay >= NEWS_DESK_CONFIG.PRE_OPEN_WINDOW_START_MIN &&
      nowIst.minutesOfDay <= NEWS_DESK_CONFIG.PRE_OPEN_WINDOW_END_MIN;

    const [m, fund, bars1m, preOpenQuote, resolvedUrl] = await Promise.all([
      fetchChartMetrics(stock.symbol, stockMarket, true),
      fetchLiveFundamentals(stock.symbol, stockMarket),
      fetchIntraday1mBars(stock.symbol, stockMarket, '5d'),
      isPreOpenWindowNow ? fetchNsePreOpenIndicativePrice(stock.symbol, stockMarket) : Promise.resolve(null),
      resolveOriginalNewsUrl(headline.link, headline.publisherUrl),
    ]);
    if (!m || m.currentPrice <= 0) return null;

    const risk = buildSectionRiskLevels(m, 'swing', 'nifty500');
    const mtfInfo = computeDynamicMtfLeverage(m, stock.mtf, fund);
    const isFin = isFinancialSector(stock.sector, stock.name || m.companyName);
    const marketWindow = computeNewsMarketWindow(headline.publishedAt, nowMs);
    const above20 = m.currentPrice >= m.ema20;
    const above50 = m.currentPrice >= m.ema50;
    const above200 = m.currentPrice >= m.ema200;
    const rs1M = round2(m.ret1M - benchRet1M);
    const catalystType = cls.catalystType;
    const isPositiveSignal = !cls.blocked && cls.sentiment === 'POSITIVE';
    const isNegativeSignal = cls.sentiment === 'NEGATIVE';

    // Change 2: Real P0 & Priced-In Guard v2
    const p0Res = findPriceAtNewsP0({
      bars1m,
      earliestNewsMs: headline.publishedMs,
      prevClose: m.prevClose,
    });
    const liveOrPreOpenP1 =
      preOpenQuote && preOpenQuote.preOpenPrice !== null ? preOpenQuote.preOpenPrice : m.currentPrice;

    const pricedIn = evaluatePricedInGuardV2({
      priceAtNewsP0: p0Res.priceAtNewsP0,
      latestOrPreOpenP1: liveOrPreOpenP1,
      prevClose: m.prevClose,
      dayMovePct: m.dayChangePct,
      atr14: m.atr14,
      publishedAtIso: headline.publishedAt,
      nowMs,
    });

    if (!targetedStock && !pricedIn.allowed) {
      return null;
    }

    // Change 6: Stock Safety Filter (Turnover >= Rs.50 Cr/d, ASM/GSM, Circuit Lock)
    const stockSafety = evaluateStockSafetyFilter({
      symbol: stock.symbol,
      avgTurnoverCr: m.avgTurnoverCr,
      dayChangePct: m.dayChangePct,
      dayHigh: m.dayHigh,
      dayLow: m.dayLow,
      asmGsmSymbols: asmGsm.symbols,
      asmGsmFeedAvailable: asmGsm.available,
    });

    if (!targetedStock && !stockSafety.passed) {
      return null;
    }

    const roePct = fund?.roePct ?? null;
    const revG = fund?.revenueGrowthPct ?? null;
    const earnG = fund?.earningsGrowthPct ?? null;
    const pb = fund?.priceToBook ?? null;
    const dte = fund?.debtToEquityRatio ?? null;
    const debtBad = !isFin && dte !== null && dte > 1.5;

    // 1. Strict Event Catalyst Check (Filler Blocker v2)
    const freshStatus: ParameterStatus = cls.blocked
      ? 'fail'
      : isPositiveSignal
        ? 'pass'
        : 'caution';

    // 2. Priced-In Guard v2 (P0 vs P1, ATR% budget, NEWS_IGNORED)
    const impactParamStatus: ParameterStatus =
      pricedIn.verdict === 'FRESH'
        ? 'pass'
        : pricedIn.verdict === 'PARTIAL'
          ? 'caution'
          : 'fail';

    // 3. 20 & 50 EMA Uptrend Structure
    const emaStatus: ParameterStatus =
      above20 && above50 ? 'pass' : above50 || above20 ? 'caution' : 'fail';

    // 4. Multi-Year Trend Guard (3Y & Peak)
    const multiYearStatus: ParameterStatus =
      !m.isMultiYearWeak && above200
        ? 'pass'
        : m.isMultiYearWeak
          ? 'fail'
          : 'caution';

    // 5. RSI (14) & Volume Surge
    const rsiVolStatus: ParameterStatus =
      m.rsi14 >= 45 && m.rsi14 <= 68 && m.volumeRatio >= 1.05
        ? 'pass'
        : m.rsi14 > 76 || m.rsi14 < 40 || m.volumeRatio < 0.55
          ? 'fail'
          : 'caution';

    // 6. MACD & Relative Strength
    const macdRsStatus: ParameterStatus =
      m.macdHist > 0 && rs1M >= -1
        ? 'pass'
        : m.macdHist < 0 && rs1M < -4
          ? 'fail'
          : 'caution';

    // 7. Sector-Specific Fundamental Quality
    const fundPass = isFin
      ? (roePct !== null && roePct >= 12) || (earnG !== null && earnG >= 8) || (pb !== null && pb > 0 && pb <= 3.5)
      : !debtBad &&
        ((roePct !== null && roePct >= 12) ||
          (earnG !== null && earnG >= 8) ||
          (revG !== null && revG >= 10));
    const fundFail = isFin
      ? (roePct !== null && roePct < 7 && (earnG === null || earnG < 0))
      : debtBad || (roePct !== null && roePct < 6 && (earnG === null || earnG < 0));
    const fundStatus: ParameterStatus = fundPass ? 'pass' : fundFail ? 'fail' : 'caution';

    // 8. Liquidity (>= Rs.50 Cr), ASM/GSM & Risk:Reward Safety
    const rrNum = Number(risk.riskReward.split(':')[1] || '0');
    const liqRrStatus: ParameterStatus =
      stockSafety.passed && Boolean(risk.levelsValid) && rrNum >= 1.5
        ? 'pass'
        : !stockSafety.passed || !risk.levelsValid
          ? 'fail'
          : 'caution';

    const parameters: ParameterCheck[] = [
      {
        category: 'News',
        name: 'Strict Catalyst Classifier (v2)',
        value: `${cls.eventType} · ${headline.sourceTier ?? 'AGGREGATOR'}`,
        status: freshStatus,
        note: cls.blocked
          ? cls.blockReason || 'Blocked by Filler Blocker v2.'
          : `Verified ${cls.eventType} from ${headline.sourceName}${cls.yoyPatGrowthPct !== null ? ` (PAT YoY ${cls.yoyPatGrowthPct >= 0 ? '+' : ''}${cls.yoyPatGrowthPct}%)` : ''}.`,
      },
      {
        category: 'News',
        name: 'Priced-In & Move-Remaining Guard',
        value: `${pricedIn.verdict} · Move ${pricedIn.moveSinceNewsPct !== null ? `${pricedIn.moveSinceNewsPct >= 0 ? '+' : ''}${pricedIn.moveSinceNewsPct}%` : DATA_NOT_AVAILABLE}`,
        status: impactParamStatus,
        note: pricedIn.reason,
      },
      {
        category: 'Technical',
        name: '20 & 50 EMA Uptrend Structure',
        value: `20E ${fmtCurrency(m.ema20, m.currency)} · 50E ${fmtCurrency(m.ema50, m.currency)}`,
        status: emaStatus,
        note:
          emaStatus === 'pass'
            ? 'Price 20 aur 50 EMA dono ke upar strong uptrend me hai.'
            : 'Short-term moving average alignment abhi weak hai.',
      },
      {
        category: 'Safety',
        name: `Multi-Year Trend Guard (${m.ret3YLabel})`,
        value: `${m.ret3Y >= 0 ? '+' : ''}${m.ret3Y}% · ${m.drawdownFromHighPct}% vs Peak`,
        status: multiYearStatus,
        note: m.isMultiYearWeak
          ? '3-year weak laggard — 1-day news bounce par trap risk high.'
          : 'Long-term structural trend healthy hai.',
      },
      {
        category: 'Technical',
        name: 'RSI (14) & Volume Surge',
        value: `RSI ${m.rsi14} · Vol ${m.volumeRatio}x avg`,
        status: rsiVolStatus,
        note:
          rsiVolStatus === 'pass'
            ? 'Healthy RSI momentum ke saath strong volume confirmation.'
            : m.rsi14 > 68
              ? 'RSI > 68 — Wait for Pullback near 20 EMA.'
              : 'Volume ya RSI abhi neutral hai.',
      },
      {
        category: 'Technical',
        name: 'MACD & Relative Strength',
        value: `MACD ${m.macdHist >= 0 ? '+' : ''}${m.macdHist} · RS 1M ${rs1M >= 0 ? '+' : ''}${rs1M}%`,
        status: macdRsStatus,
        note:
          macdRsStatus === 'pass'
            ? 'Bullish MACD impulse aur market outperformance.'
            : 'Momentum confirmation moderate hai.',
      },
      {
        category: 'Fundamental',
        name: isFin ? 'Banking Quality (PAT · ROE · P/B)' : 'Fundamental Quality (ROE · PAT)',
        value:
          (isFin
            ? [
                earnG !== null ? `PAT ${earnG >= 0 ? '+' : ''}${earnG.toFixed(1)}%` : '',
                roePct !== null ? `ROE ${roePct.toFixed(1)}%` : '',
                pb !== null ? `P/B ${pb.toFixed(2)}x` : '',
              ]
            : [
                roePct !== null ? `ROE ${roePct.toFixed(1)}%` : '',
                earnG !== null ? `PAT ${earnG >= 0 ? '+' : ''}${earnG.toFixed(1)}%` : '',
                dte !== null ? `D/E ${dte.toFixed(2)}x` : '',
              ]
          )
            .filter(Boolean)
            .join(' · ') || DATA_NOT_AVAILABLE,
        status: fundStatus,
        note:
          fundStatus === 'pass'
            ? 'Strong underlying fundamentals — news move sustainable ho sakta hai.'
            : fundFail
              ? 'Weak fundamentals / high debt — speculative news spike avoid karein.'
              : 'Moderate fundamental profile — strict SL follow karein.',
      },
      {
        category: 'Safety',
        name: 'Liquidity (>=₹50Cr) · ASM/GSM · R:R',
        value: `₹${m.avgTurnoverCr.toFixed(1)} Cr/d · ASM: ${stockSafety.asmGsmStatus}`,
        status: liqRrStatus,
        note: stockSafety.passed
          ? `Smooth liquidity, no circuit lock, strict SL (${fmtCurrency(risk.stopLoss, m.currency)}).`
          : stockSafety.reasons.join(' · '),
      },
    ];

    const passCount = parameters.filter((p) => p.status === 'pass').length;
    const checksLabel = formatChecksLabel(passCount, parameters.length);
    const coreEval = evaluateCandidate(
      stock,
      m,
      benchRet1M,
      benchRet3M,
      'swing',
      stockMarket,
      'nifty500',
      fund
    );

    const newsBonus = isPositiveSignal ? 0.65 : isNegativeSignal ? -2.2 : 0.15;
    let hdRating = round2(Math.max(2.5, Math.min(9.6, coreEval.hdRating + newsBonus)));
    if (m.isMultiYearWeak || !stockSafety.passed || isNegativeSignal || !risk.levelsValid) {
      hdRating = round2(Math.min(hdRating, 5.2));
    }

    const passesSwingRules =
      !m.isMultiYearWeak &&
      above50 &&
      Boolean(risk.levelsValid) &&
      Boolean(risk.buySignalAllowed) &&
      hdRating >= 7.0 &&
      passCount >= 5;

    // Change 4 + Live BTST / Short Swing / Intraday Trade Style Classification
    const horizon = classifyNewsTradeHorizon({
      swingRisk: risk,
      atr14: m.atr14,
      passesSwingRules,
      eventType: cls.eventType,
      pricedInVerdict: pricedIn.verdict,
      currentPrice: m.currentPrice,
      dayHigh: m.dayHigh,
      dayLow: m.dayLow,
      volumeRatio: m.volumeRatio,
      above20Ema: above20,
      above50Ema: above50,
      nowMs,
      batchType,
      entryOverridePrice: preOpenQuote?.preOpenPrice ?? null,
      pullbackOnly: pricedIn.pullbackOnly,
    });

    if (!targetedStock && !horizon.accepted) {
      return null;
    }

    const finalEntryMin = horizon.entryMin;
    const finalEntryMax = horizon.entryMax;
    const finalEntryMid = horizon.entryMid;
    const finalStopLoss = horizon.stopLoss;
    const finalTarget1 = horizon.target1;
    const finalTarget2 = horizon.target2;
    const finalRiskReward = horizon.riskReward;
    const finalHorizonType = horizon.callHorizonType === 'REJECTED' ? 'SWING' : horizon.callHorizonType;

    // Strict Strong Buy Quality Gate
    const structuralFailReasons: string[] = [];
    if (cls.blocked) structuralFailReasons.push(cls.blockReason || 'blocked headline');
    if (!pricedIn.allowed) structuralFailReasons.push(pricedIn.reason);
    if (!stockSafety.passed) structuralFailReasons.push(stockSafety.reasons.join(', '));
    if (marketFilter.blocked) structuralFailReasons.push(`Market filter blocked (${marketFilter.blockReason})`);
    if (!horizon.accepted) structuralFailReasons.push(horizon.gateReason);
    if (m.isMultiYearWeak) structuralFailReasons.push('multi-year weak trend');
    if (!above50) structuralFailReasons.push('price below 50 EMA');
    if (!risk.levelsValid) structuralFailReasons.push('invalid SL/Target hierarchy');
    if (hdRating < 7.0) structuralFailReasons.push(`HD Rating ${hdRating}/10 (<7.0 Strong Buy gate)`);

    const passesStrongBuyQuality =
      structuralFailReasons.length === 0 &&
      !cls.blocked &&
      pricedIn.allowed &&
      stockSafety.passed &&
      horizon.accepted &&
      passCount >= 5;

    if (!targetedStock && !passesStrongBuyQuality) {
      return null;
    }

    // Compute Session Window & Auto-Close based on Batch Type + Trade Style (INTRADAY / BTST / SWING)
    const todayIso = nowIst.dateIso;
    const todayWeekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][nowIst.dow];
    const todayMon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][nowIst.month - 1];
    const todayLabel = `${todayWeekday}, ${String(nowIst.day).padStart(2, '0')} ${todayMon}`;
    const todayCloseUtcMs =
      Date.UTC(nowIst.year, nowIst.month - 1, nowIst.day, 15, 30, 0, 0) - 5.5 * 60 * 60 * 1000;
    const btstDates = computeBtstWindowDates(nowMs);
    const short2to5Dates = computeShortTerm2to5dWindowDates(nowMs, horizon.expiryDays || 4);

    let entryWindowStartAt = marketWindow.entryWindowStartAt;
    let entryWindowEndAt = marketWindow.entryWindowEndAt;
    let autoCloseAt = marketWindow.autoCloseAt;
    let entryWindowLabel = marketWindow.entryWindowLabel;
    let tradingSessionDate = marketWindow.tradingDateLabel;
    let marketSessionStatus = marketWindow.marketSessionStatus;

    if (batchType === 'LIVE_MARKET') {
      entryWindowStartAt = new Date(nowMs).toISOString();
      tradingSessionDate = todayLabel;
      marketSessionStatus = 'LIVE_MARKET_ENTRY';
      if (finalHorizonType === 'BTST') {
        entryWindowEndAt = btstDates.nextMorningReviewAtIso;
        autoCloseAt = btstDates.nextSessionCloseAtIso;
        entryWindowLabel = `Live BTST · Hold Overnight → ${btstDates.nextTradingDayLabel} 09:15–10:30 AM`;
      } else if (finalHorizonType === 'SHORT_TERM_2_5D') {
        entryWindowEndAt = short2to5Dates.autoCloseAtIso;
        autoCloseAt = short2to5Dates.autoCloseAtIso;
        entryWindowLabel = `${todayLabel} · 2–5d Momentum (~${horizon.expiryDays}d → ${short2to5Dates.expiryTradingDateLabel})`;
      } else if (finalHorizonType === 'SWING') {
        const swingExpiryIso = new Date(nowMs + horizon.expiryDays * 24 * 60 * 60 * 1000).toISOString();
        entryWindowEndAt = swingExpiryIso;
        autoCloseAt = swingExpiryIso;
        entryWindowLabel = `News Swing · ${horizon.holdingWindow}`;
      } else {
        entryWindowEndAt = new Date(todayCloseUtcMs).toISOString();
        autoCloseAt = new Date(todayCloseUtcMs).toISOString();
        entryWindowLabel = `${todayLabel} · Live Intraday · Exit 03:30 PM`;
      }
    } else if (finalHorizonType === 'SHORT_TERM_2_5D') {
      const startMs = Date.parse(marketWindow.entryWindowStartAt);
      const smDates = computeShortTerm2to5dWindowDates(
        Number.isNaN(startMs) ? nowMs : startMs,
        horizon.expiryDays || 4
      );
      autoCloseAt = smDates.autoCloseAtIso;
      entryWindowLabel = `${marketWindow.tradingDateLabel} · 2–5d Momentum (~${horizon.expiryDays}d → ${smDates.expiryTradingDateLabel})`;
    } else if (finalHorizonType === 'SWING') {
      const startMs = Date.parse(marketWindow.entryWindowStartAt);
      const swingEndIso = new Date(
        (Number.isNaN(startMs) ? nowMs : startMs) + horizon.expiryDays * 24 * 60 * 60 * 1000
      ).toISOString();
      autoCloseAt = swingEndIso;
      entryWindowLabel = `${marketWindow.tradingDateLabel} · News Swing (${horizon.holdingWindow})`;
    }

    // Late-Viewer Entry Availability Guard (Move Remaining vs Entry Missed)
    const entryAvail = evaluateLiveEntryAvailability({
      entryMin: finalEntryMin,
      entryMax: finalEntryMax,
      entryMid: finalEntryMid,
      stopLoss: finalStopLoss,
      target1: finalTarget1,
      priceAtNewsP0: p0Res.priceAtNewsP0,
      livePrice: m.currentPrice,
      dayMovePct: m.dayChangePct,
      atr14: m.atr14,
      isClosed: !passesStrongBuyQuality,
      nowMs,
      entryWindowStartAt,
      pullbackEntryOnly: pricedIn.pullbackOnly,
    });

    // On broad LIVE_MARKET scans, never lock a brand-new call whose move is ALREADY missed!
    if (
      !targetedStock &&
      batchType === 'LIVE_MARKET' &&
      entryAvail.availability === 'ENTRY_MISSED_MOVE_DONE'
    ) {
      return null;
    }

    const isClosed = !passesStrongBuyQuality;
    const callStatus: NewsCallStatus = isClosed
      ? 'CLOSED'
      : batchType === 'MORNING_BATCH' && nowMs < Date.parse(entryWindowStartAt)
        ? preOpenQuote?.preOpenPrice
          ? 'UPCOMING_OPEN'
          : 'WAITING'
        : 'ACTIVE';

    const impactStatus: NewsImpactStatus = isClosed ? 'NO_ENTRY_EFFECT_OVER' : 'STRONG_BUY_ACTIVE';
    const noEntryReason = isClosed
      ? `Closed — ${structuralFailReasons.join('; ')}.`
      : '';

    const chaseLimit = round2(finalEntryMax * (1 + NEWS_DESK_CONFIG.LIVE_ENTRY_MAX_CHASE_ABOVE_MAX_PCT / 100));
    const entryRule = isClosed
      ? noEntryReason
      : pricedIn.pullbackOnly
        ? isEn
          ? `PARTIAL move (${pricedIn.moveSinceNewsPct ?? 0}%) — do NOT chase CMP. Enter only on pullback to locked Zone ${fmtCurrency(finalEntryMin, m.currency)}–${fmtCurrency(finalEntryMax, m.currency)}.`
          : `PARTIAL move (${pricedIn.moveSinceNewsPct ?? 0}%) — CMP chase mat karein, locked Zone ${fmtCurrency(finalEntryMin, m.currency)}–${fmtCurrency(finalEntryMax, m.currency)} par pullback ka wait karein.`
        : isEn
          ? `${entryWindowLabel}. Locked Entry Zone ${fmtCurrency(finalEntryMin, m.currency)}–${fmtCurrency(finalEntryMax, m.currency)}. Do not chase above ${fmtCurrency(chaseLimit, m.currency)}.`
          : `${entryWindowLabel}. Locked Entry Zone ${fmtCurrency(finalEntryMin, m.currency)}–${fmtCurrency(finalEntryMax, m.currency)} me entry lein; ${fmtCurrency(chaseLimit, m.currency)} ke upar chase mat karein.`;

    const exitRule =
      finalHorizonType === 'BTST'
        ? `BTST Overnight Hold: ${horizon.btstOvernightNote || 'Review next morning 09:15–10:30 AM.'} Strict SL ${fmtCurrency(finalStopLoss, m.currency)}. ${KAB_EXIT_RULE_EXACT} T1: ${fmtCurrency(finalTarget1, m.currency)} · T2: ${fmtCurrency(finalTarget2, m.currency)}.`
        : finalHorizonType === 'SHORT_TERM_2_5D'
          ? `2–5d Momentum (${horizon.holdingWindow}): Strict SL ${fmtCurrency(finalStopLoss, m.currency)} (${horizon.slLogic}). ${KAB_EXIT_RULE_EXACT} T1: ${fmtCurrency(finalTarget1, m.currency)} · T2: ${fmtCurrency(finalTarget2, m.currency)}.`
          : finalHorizonType === 'SWING'
            ? `News Swing (${horizon.holdingWindow}): Strict SL ${fmtCurrency(finalStopLoss, m.currency)} (${horizon.slLogic}). ${KAB_EXIT_RULE_EXACT} T1: ${fmtCurrency(finalTarget1, m.currency)} · T2: ${fmtCurrency(finalTarget2, m.currency)}.`
            : `Intraday Exit at 03:30 PM (or earlier on T1/T2/SL). Strict SL ${fmtCurrency(finalStopLoss, m.currency)} (${horizon.slLogic}). ${KAB_EXIT_RULE_EXACT} T1: ${fmtCurrency(finalTarget1, m.currency)} · T2: ${fmtCurrency(finalTarget2, m.currency)}.`;

    const rationale = isEn
      ? `${stock.name} (${m.exchange}) — ${cls.eventType} [${finalHorizonType}] (${checksLabel}, HD Rating ${hdRating}/10). ${horizon.horizonReason}`
      : `${stock.name} (${m.exchange}) — ${cls.eventType} [${finalHorizonType}] (${checksLabel}, HD Rating ${hdRating}/10). ${horizon.horizonReason}`;

    const liveReturnPct =
      callStatus === 'UPCOMING_OPEN' || callStatus === 'WAITING'
        ? 0
        : finalEntryMid > 0
          ? round2(((m.currentPrice - finalEntryMid) / finalEntryMid) * 100)
          : 0;

    const lockedIso = new Date(nowMs).toISOString();
    const setup: NewsCatalystSetup = {
      id: `news_${batchType === 'LIVE_MARKET' ? 'LIVE_' : ''}${stockMarket}_${stock.symbol}_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
      symbol: stock.symbol,
      companyName: m.companyName || stock.name,
      exchange: m.exchange,
      sector: stock.sector,
      currency: m.currency,
      currentPrice: m.currentPrice,
      prevClose: m.prevClose,
      dayChangePct: m.dayChangePct,
      asOfDate: m.asOfDate,
      hdRating,
      checksLabel,
      passCount,
      totalChecks: parameters.length,
      impactStatus,
      noEntryReason,
      newsHeadline: headline.title,
      newsSource: headline.sourceName,
      newsSourceTier: headline.sourceTier ?? getNewsSourceTier(headline.sourceName, resolvedUrl).tier,
      newsUrl: resolvedUrl || headline.link,
      newsPublishedAt: headline.publishedAt,
      newsAgeHours: headline.ageHours,
      catalystType,
      eventType: cls.eventType,
      yoyPatGrowthPct: cls.yoyPatGrowthPct,
      qoqPatGrowthPct: cls.qoqPatGrowthPct,
      yoyRevenueGrowthPct: cls.yoyRevenueGrowthPct,
      batchType,
      lockedAt: lockedIso,
      atr14Ref: m.atr14,
      entryAvailability: entryAvail.availability,
      entryAvailabilityReason: entryAvail.reason,
      t1ProgressPct: entryAvail.t1ProgressPct,
      priceAtNewsP0: pricedIn.priceAtNewsP0,
      moveSinceNewsPct: pricedIn.moveSinceNewsPct,
      gapPct: pricedIn.gapPct,
      pricedInVerdict: pricedIn.verdict,
      pullbackEntryOnly: pricedIn.pullbackOnly,
      preOpenPrice: preOpenQuote?.preOpenPrice ?? null,
      preOpenStatus:
        preOpenQuote?.source === 'NSE_PRE_OPEN'
          ? 'LIVE_PRE_OPEN'
          : isPreOpenWindowNow
            ? 'DATA_NOT_AVAILABLE'
            : 'NOT_PRE_OPEN_WINDOW',
      callHorizonType: finalHorizonType,
      retaggedFromIntraday: horizon.retaggedFromIntraday,
      intradayGateNote: horizon.gateReason,
      horizonReason: horizon.horizonReason,
      btstOvernightNote: horizon.btstOvernightNote,
      marketFilterStatusLabel: marketFilter.statusLabel,
      asmGsmStatus: stockSafety.asmGsmStatus,
      dailyTurnoverCr: stockSafety.turnoverCr,
      impactWindowLabel:
        callStatus === 'WAITING'
          ? `WAITING · Pre-Open ${DATA_NOT_AVAILABLE}`
          : entryWindowLabel,
      tradingSessionDate,
      marketSessionStatus,
      entryWindowStartAt,
      entryWindowEndAt,
      autoCloseAt,
      entryWindowLabel,
      callStatus,
      isClosed,
      calledAt: lockedIso,
      closedAt: isClosed ? lockedIso : undefined,
      closedPrice: isClosed ? m.currentPrice : undefined,
      closedReason: isClosed ? noEntryReason : undefined,
      entryPriceRef: finalEntryMid,
      trailedSl: undefined,
      liveReturnPct,
      outcome: isClosed ? 'NEUTRAL' : undefined,
      actionLabel: risk.actionLabel,
      levelsValid: risk.levelsValid,
      entryMin: finalEntryMin,
      entryMax: finalEntryMax,
      stopLoss: finalStopLoss,
      target1: finalTarget1,
      target2: finalTarget2,
      riskReward: finalRiskReward,
      holdingWindow: horizon.holdingWindow,
      expiryDays: horizon.expiryDays,
      slLogic: horizon.slLogic,
      targetLogic: horizon.targetLogic,
      entryRule,
      exitRule,
      rationale,
      parameters,
      angleScores: {
        ...coreEval.angleScores,
        news: isPositiveSignal ? 8.8 : 7.0,
      },
      mtfLeverage: mtfInfo.label,
      retentionUntil: new Date(nowMs + NEWS_DESK_CONFIG.RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString(),
      healthStatus: 'INTACT',
      sources: [
        ...(resolvedUrl || headline.link
          ? [
              {
                index: 1,
                title: headline.title,
                uri: resolvedUrl || headline.link,
                domain: headline.sourceName.toLowerCase().replace(/\s+/g, '') || 'news.google.com',
              },
            ]
          : []),
        {
          index: 2,
          title: `${stock.symbol} Live ${m.exchange} Chart`,
          uri: m.chartUrl,
          domain: 'finance.yahoo.com',
        },
      ],
      liveCheckedAt: lockedIso,
    };

    return setup;
  });

  const setups = evaluated
    .filter((s): s is NewsCatalystSetup => s !== null)
    .sort((a, b) => {
      if (a.impactStatus !== b.impactStatus) {
        return a.impactStatus === 'STRONG_BUY_ACTIVE' ? -1 : 1;
      }
      return b.hdRating - a.hdRating;
    });

  const activeStrongBuyCount = setups.filter((s) => s.impactStatus === 'STRONG_BUY_ACTIVE').length;
  const expiredNoEntryCount = setups.filter((s) => s.impactStatus === 'NO_ENTRY_EFFECT_OVER').length;

  const filterNote = marketFilter.blocked
    ? `${marketFilter.statusLabel} (BUY paused: ${marketFilter.blockReason})`
    : marketFilter.statusLabel;

  const modeLabel = batchType === 'LIVE_MARKET' ? 'Live Market News' : 'Morning Batch';
  const marketNote =
    setups.length === 0
      ? isEn
        ? `${filterNote} · ${modeLabel}: Scanned ${allHeadlines.length} headlines (NSE + BSE). No stock currently passes all strict catalyst, Priced-In, and ATR checks.`
        : `${filterNote} · ${modeLabel}: ${allHeadlines.length} headlines (NSE + BSE) scan ki gayi. Abhi koi stock strict catalyst, Priced-In aur ATR filter pass nahi kar raha.`
      : isEn
        ? `${filterNote} · ${modeLabel}: Scanned ${allHeadlines.length} headlines, verified ${matchedEntries.length} stocks — ${activeStrongBuyCount} locked.`
        : `${filterNote} · ${modeLabel}: ${allHeadlines.length} headlines scan karke ${matchedEntries.length} stocks verify kiye — ${activeStrongBuyCount} lock hue.`;

  return {
    scannedAt: new Date(nowMs).toISOString(),
    market,
    language,
    totalHeadlinesScanned: allHeadlines.length,
    matchedStocksEvaluated: matchedEntries.length,
    activeStrongBuyCount,
    expiredNoEntryCount,
    marketNote,
    marketFilter,
    confirmEntryEnabled: NEWS_DESK_CONFIG.CONFIRM_ENTRY,
    setups,
  };
}

export async function recheckNewsSetupsLive(
  setups: Array<{
    id: string;
    symbol: string;
    exchange?: string;
    currency?: '₹';
    entryMax: number;
    stopLoss: number;
    target1: number;
    newsPublishedAt: string;
    hdRating?: number;
    passCount?: number;
  }>,
  language: ResearchLanguage
): Promise<NewsRecheckUpdate[]> {
  const checkedAt = new Date().toISOString();
  const nowMs = Date.now();
  const isEn = language === 'en';

  return mapWithConcurrency(setups, 6, async (s) => {
    const market: SwingMarket = s.exchange === 'BSE' ? 'BSE' : 'NSE';
    const m = await fetchChartMetrics(s.symbol, market, true);
    const pubMs = Date.parse(s.newsPublishedAt);
    const newsAgeHours = Number.isNaN(pubMs)
      ? 25
      : Math.max(0, round2((nowMs - pubMs) / (60 * 60 * 1000)));

    const latestPrice = m?.currentPrice || s.entryMax;
    const prevClose = m?.prevClose || latestPrice;
    const dayChangePct = m?.dayChangePct ?? 0;
    const atr14 = m?.atr14 ?? latestPrice * 0.025;
    const rsi14 = m?.rsi14 ?? 55;
    const currency: '₹' = '₹';

    // Re-verify live structural Strong Buy gates so weak/illiquid stocks never flip to STRONG_BUY_ACTIVE on recheck
    const structuralFailReasons: string[] = [];
    if (m) {
      const isIlliquid = market === 'BSE' ? m.avgTurnoverCr < 1.5 : m.avgTurnoverCr < 8;
      if (m.isMultiYearWeak) {
        structuralFailReasons.push(
          m.ret3Y <= -10 ? 'multi-year weak trend' : 'deep correction / active downtrend'
        );
      }
      if (isIlliquid) structuralFailReasons.push('low daily liquidity');
      if (latestPrice < m.ema50 * 0.99) structuralFailReasons.push('price below 50 EMA');
    }
    if (typeof s.hdRating === 'number' && s.hdRating < 7.0) {
      structuralFailReasons.push(`HD Rating ${s.hdRating}/10 (<7.0 Strong Buy gate)`);
    }
    if (typeof s.passCount === 'number' && s.passCount < 5) {
      structuralFailReasons.push(`only ${s.passCount}/8 checks passed`);
    }

    const qualityFailReason =
      structuralFailReasons.length > 0
        ? isEn
          ? `Closed — failed Strong Buy 8-point filter (${structuralFailReasons.join(', ')}).`
          : `Closed — Strong Buy 8-point filter pass nahi hua (${structuralFailReasons.join(', ')}).`
        : undefined;

    const impactEval = evaluateNewsImpactStatus({
      newsPublishedAt: s.newsPublishedAt,
      newsAgeHours,
      currentPrice: latestPrice,
      dayChangePct,
      entryMax: s.entryMax,
      stopLoss: s.stopLoss,
      target1: s.target1,
      atr14,
      rsi14,
      currency,
      language,
      qualityFailReason,
    });

    return {
      id: s.id,
      latestPrice,
      prevClose,
      dayChangePct,
      newsAgeHours,
      impactStatus: impactEval.impactStatus,
      noEntryReason: impactEval.noEntryReason,
      impactWindowLabel: impactEval.impactWindowLabel,
      callStatus: impactEval.callStatus,
      isClosed: impactEval.isClosed,
      entryWindowLabel: impactEval.marketWindow.entryWindowLabel,
      marketSessionStatus: impactEval.marketWindow.marketSessionStatus,
      checkedAt,
    };
  });
}

