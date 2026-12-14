import {
  collection,
  doc,
  getDocs,
  limit,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
} from './firebaseNewsClient';
import type { LockedCallSection, LockedSystemCall } from '../types';

const LOCKED_COLLECTION = 'locked_system_calls';

// Quota-smart in-memory dedupe caches so repeated polling never rewrites unchanged docs
const lastSyncedFingerprint = new Map<string, string>();
const knownClosedDocs = new Set<string>();
const knownCreatedAt = new Map<string, string>();
const knownCloudDocIds = new Set<string>();

function clampStr(val: string | undefined | null, maxLen: number): string | null {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  return s ? s.slice(0, maxLen) : null;
}

function cleanNum(val: number | undefined | null): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function sanitizeDocId(rawId: string): string {
  return String(rawId || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
}

function buildLockedCallFingerprint(call: LockedSystemCall): string {
  return [
    call.status,
    call.isClosed ? '1' : '0',
    call.outcome ?? '',
    call.t1HitAt ?? '',
    call.closedAt ?? '',
    call.closedPrice ?? '',
    Math.round((call.currentPrice || 0) * 100),
    Math.round((call.dayChangePct || 0) * 100),
    Math.round((call.liveReturnPct || 0) * 100),
    Math.round((call.highestPriceSinceCall || 0) * 100),
    Math.round((call.lowestPriceSinceCall || 0) * 100),
    call.daysHeld ?? 0,
    call.healthStatus ?? '',
    call.healthWeakStreakDays ?? 0,
    call.thesisStatus ?? '',
    call.activeTrailingSl ?? '',
    call.netReturnPct ?? '',
  ].join('|');
}

/**
 * Returns ONLY the mutable live-tracking fields explicitly permitted by firestore.rules
 * `locked_system_calls` update rule (`affectedKeys().hasOnly([...])`).
 * Prevents PERMISSION_DENIED rejections when immutable creation fields differ slightly.
 */
function buildMutableLockedCallPatch(call: LockedSystemCall): Record<string, unknown> {
  const nowIso = new Date().toISOString();
  return {
    status: call.status === 'MANUAL_EXIT' ? 'EXPIRED' : call.status,
    isClosed: Boolean(call.isClosed),
    outcome: clampStr(call.status === 'MANUAL_EXIT' ? 'NEUTRAL' : call.outcome, 16),
    t1HitAt: clampStr(call.t1HitAt, 40),
    t1HitDateLabel: clampStr(call.t1HitDateLabel, 24),
    closedAt: clampStr(call.closedAt, 40),
    closedDateLabel: clampStr(call.closedDateLabel, 24),
    closedPrice: cleanNum(call.closedPrice),
    closedReason: clampStr(call.closedReason, 280),
    currentPrice: cleanNum(call.currentPrice),
    dayChangePct: cleanNum(call.dayChangePct),
    liveReturnPct: cleanNum(call.liveReturnPct),
    highestPriceSinceCall: cleanNum(call.highestPriceSinceCall),
    lowestPriceSinceCall: cleanNum(call.lowestPriceSinceCall),
    daysHeld: cleanNum(call.daysHeld),
    lastCheckedAt: clampStr(call.lastCheckedAt, 40),
    healthStatus: clampStr(call.healthStatus, 24),
    healthWeakStreakDays: cleanNum(call.healthWeakStreakDays),
    healthWeakLastDate: clampStr(call.healthWeakLastDate, 10),
    rawHealthStatus: clampStr(call.rawHealthStatus, 24),
    activeTrailingSl: cleanNum(call.activeTrailingSl),
    thesisStatus: clampStr(call.thesisStatus, 24),
    lastFundamentalAuditAt: clampStr(call.lastFundamentalAuditAt, 40),
    grossReturnPct: cleanNum(call.grossReturnPct),
    deliveryCostPct: cleanNum(call.deliveryCostPct),
    netReturnPct: cleanNum(call.netReturnPct),
    netR: cleanNum(call.netR),
    updatedAt: nowIso.slice(0, 40),
  };
}

function sanitizeLockedCallForFirestore(
  call: LockedSystemCall,
  ownerUid: string,
  preservedCreatedAt?: string
): Record<string, unknown> {
  const nowIso = new Date().toISOString();
  const id = sanitizeDocId(call.id);
  const symbol =
    String(call.symbol || '')
      .toUpperCase()
      .replace(/\.(NS|BO)$/i, '')
      .replace(/[^A-Z0-9&-]/g, '')
      .slice(0, 30) || 'UNKNOWN';
  const entryPriceRef = Number.isFinite(call.entryPriceRef) && call.entryPriceRef > 0 ? call.entryPriceRef : 1;
  const entryMin =
    Number.isFinite(call.entryMin) && call.entryMin > 0 ? call.entryMin : Number((entryPriceRef * 0.99).toFixed(2));
  const entryMax =
    Number.isFinite(call.entryMax) && call.entryMax >= entryMin
      ? call.entryMax
      : Number((entryPriceRef * 1.01).toFixed(2));
  const stopLoss =
    Number.isFinite(call.stopLoss) && call.stopLoss > 0 && call.stopLoss < entryPriceRef
      ? call.stopLoss
      : Number((entryPriceRef * 0.92).toFixed(2));
  const target1 =
    Number.isFinite(call.target1) && call.target1 > entryPriceRef
      ? call.target1
      : Number((entryPriceRef * 1.1).toFixed(2));
  const target2 =
    Number.isFinite(call.target2) && call.target2 >= target1
      ? call.target2
      : Number((target1 * 1.08).toFixed(2));

  return {
    id,
    section: call.section === 'long_term' ? 'long_term' : 'swing',
    market: call.market === 'BSE' ? 'BSE' : 'NSE',
    symbol,
    companyName: (call.companyName || symbol).trim().slice(0, 120),
    exchange: clampStr(call.exchange || call.market, 10),
    sector: clampStr(call.sector, 60),
    currency: (call.currency || '₹').trim().slice(0, 6),
    calledAt: (call.calledAt || nowIso).slice(0, 40),
    callDateLabel: clampStr(call.callDateLabel, 24),
    expiryAt: clampStr(call.expiryAt, 40),
    callExpiryLabel: clampStr(call.callExpiryLabel, 24),
    expiryDays: cleanNum(call.expiryDays),
    holdingWindow: clampStr(call.holdingWindow, 60),
    entryPriceRef,
    entryMin,
    entryMax,
    stopLoss,
    target1,
    target2,
    riskReward: clampStr(call.riskReward, 24),
    slLogic: clampStr(call.slLogic, 160),
    targetLogic: clampStr(call.targetLogic, 160),
    expiryLogic: clampStr(call.expiryLogic, 160),
    hdRating: Math.max(1, Math.min(10, Number.isFinite(call.hdRating) ? call.hdRating : 8)),
    accuracyScore: cleanNum(call.accuracyScore),
    passCount: cleanNum(call.passCount),
    totalChecks: cleanNum(call.totalChecks),
    setupType: clampStr(call.setupType, 80),
    entryRule: clampStr(call.entryRule, 280),
    exitRule: clampStr(call.exitRule, 280),
    rationale: clampStr(call.rationale, 400),
    status: call.status === 'MANUAL_EXIT' ? 'EXPIRED' : call.status,
    isClosed: Boolean(call.isClosed),
    outcome: clampStr(call.status === 'MANUAL_EXIT' ? 'NEUTRAL' : call.outcome, 16),
    t1HitAt: clampStr(call.t1HitAt, 40),
    t1HitDateLabel: clampStr(call.t1HitDateLabel, 24),
    closedAt: clampStr(call.closedAt, 40),
    closedDateLabel: clampStr(call.closedDateLabel, 24),
    closedPrice: cleanNum(call.closedPrice),
    closedReason: clampStr(call.closedReason, 280),
    currentPrice: cleanNum(call.currentPrice),
    dayChangePct: cleanNum(call.dayChangePct),
    liveReturnPct: cleanNum(call.liveReturnPct),
    highestPriceSinceCall: cleanNum(call.highestPriceSinceCall),
    lowestPriceSinceCall: cleanNum(call.lowestPriceSinceCall),
    daysHeld: cleanNum(call.daysHeld),
    lastCheckedAt: clampStr(call.lastCheckedAt, 40),
    retentionUntil: clampStr(call.retentionUntil, 40),
    healthStatus: clampStr(call.healthStatus, 24),
    healthWeakStreakDays: cleanNum(call.healthWeakStreakDays),
    healthWeakLastDate: clampStr(call.healthWeakLastDate, 10),
    rawHealthStatus: clampStr(call.rawHealthStatus, 24),
    longTermPolicyVersion: clampStr(call.longTermPolicyVersion, 16),
    activeTrailingSl: cleanNum(call.activeTrailingSl),
    thesisStatus: clampStr(call.thesisStatus, 24),
    lastFundamentalAuditAt: clampStr(call.lastFundamentalAuditAt, 40),
    cfoToPatRatio: cleanNum(call.cfoToPatRatio),
    cfoMissingFlag: typeof call.cfoMissingFlag === 'boolean' ? call.cfoMissingFlag : null,
    valuationStretchedFlag:
      typeof call.valuationStretchedFlag === 'boolean' ? call.valuationStretchedFlag : null,
    grossReturnPct: cleanNum(call.grossReturnPct),
    deliveryCostPct: cleanNum(call.deliveryCostPct),
    netReturnPct: cleanNum(call.netReturnPct),
    netR: cleanNum(call.netR),
    complianceDisclaimer: clampStr(call.complianceDisclaimer, 200),
    swingPolicyVersion: clampStr(call.swingPolicyVersion, 16),
    nextEarningsDateIso: clampStr(call.nextEarningsDateIso ?? undefined, 16),
    earningsDateMissingFlag:
      typeof call.earningsDateMissingFlag === 'boolean' ? call.earningsDateMissingFlag : null,
    ownerUid,
    createdAt: (preservedCreatedAt || call.calledAt || nowIso).slice(0, 40),
    updatedAt: nowIso.slice(0, 40),
  };
}

export function clearLockedFirestoreCaches(): void {
  lastSyncedFingerprint.clear();
  knownClosedDocs.clear();
  knownCreatedAt.clear();
  knownCloudDocIds.clear();
}

export async function loadLockedCallsFromFirestore(
  section?: LockedCallSection
): Promise<LockedSystemCall[]> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return [];

  try {
    const q = query(
      collection(db, LOCKED_COLLECTION),
      where('ownerUid', '==', user.uid),
      limit(120)
    );
    const snap = await getDocs(q);
    const out: LockedSystemCall[] = [];
    for (const d of snap.docs) {
      const raw = d.data() as Record<string, unknown>;
      const callSection: LockedCallSection =
        raw.section === 'long_term' ? 'long_term' : 'swing';
      const id = String(raw.id || d.id);
      const cacheKey = `${user.uid}:${id}`;
      knownCloudDocIds.add(cacheKey);
      if (typeof raw.createdAt === 'string' && raw.createdAt) {
        knownCreatedAt.set(cacheKey, raw.createdAt);
      }
      if (raw.isClosed === true) {
        knownClosedDocs.add(cacheKey);
      }
      const hydrated: LockedSystemCall = {
        id,
        section: callSection,
        market: raw.market === 'BSE' ? 'BSE' : 'NSE',
        symbol: String(raw.symbol || ''),
        companyName: String(raw.companyName || raw.symbol || ''),
        exchange: String(raw.exchange || raw.market || 'NSE'),
        sector: String(raw.sector || 'Equity'),
        currency: '₹',
        calledAt: String(raw.calledAt || raw.createdAt || ''),
        callDateLabel: String(raw.callDateLabel || ''),
        expiryAt: String(raw.expiryAt || ''),
        callExpiryLabel: String(raw.callExpiryLabel || ''),
        expiryDays: typeof raw.expiryDays === 'number' ? raw.expiryDays : 0,
        holdingWindow: String(raw.holdingWindow || ''),
        entryPriceRef: Number(raw.entryPriceRef) || 0,
        entryMin: Number(raw.entryMin) || 0,
        entryMax: Number(raw.entryMax) || 0,
        stopLoss: Number(raw.stopLoss) || 0,
        target1: Number(raw.target1) || 0,
        target2: Number(raw.target2) || 0,
        riskReward: String(raw.riskReward || ''),
        slLogic: String(raw.slLogic || ''),
        targetLogic: String(raw.targetLogic || ''),
        expiryLogic: String(raw.expiryLogic || ''),
        hdRating: Number(raw.hdRating) || 8,
        accuracyScore: typeof raw.accuracyScore === 'number' ? raw.accuracyScore : undefined,
        passCount: typeof raw.passCount === 'number' ? raw.passCount : 8,
        totalChecks: typeof raw.totalChecks === 'number' ? raw.totalChecks : 10,
        setupType: String(raw.setupType || ''),
        entryRule: String(raw.entryRule || ''),
        exitRule: String(raw.exitRule || ''),
        rationale: String(raw.rationale || ''),
        parameters: [],
        sources: [],
        status: (raw.status as LockedSystemCall['status']) || 'ACTIVE',
        isClosed: raw.isClosed === true,
        outcome: (raw.outcome as LockedSystemCall['outcome']) || undefined,
        t1HitAt: typeof raw.t1HitAt === 'string' ? raw.t1HitAt : undefined,
        t1HitDateLabel: typeof raw.t1HitDateLabel === 'string' ? raw.t1HitDateLabel : undefined,
        closedAt: typeof raw.closedAt === 'string' ? raw.closedAt : undefined,
        closedDateLabel: typeof raw.closedDateLabel === 'string' ? raw.closedDateLabel : undefined,
        closedPrice: typeof raw.closedPrice === 'number' ? raw.closedPrice : undefined,
        closedReason: typeof raw.closedReason === 'string' ? raw.closedReason : undefined,
        currentPrice: Number(raw.currentPrice) || Number(raw.entryPriceRef) || 0,
        dayChangePct: typeof raw.dayChangePct === 'number' ? raw.dayChangePct : 0,
        liveReturnPct: typeof raw.liveReturnPct === 'number' ? raw.liveReturnPct : 0,
        highestPriceSinceCall:
          typeof raw.highestPriceSinceCall === 'number'
            ? raw.highestPriceSinceCall
            : Number(raw.entryPriceRef) || 0,
        lowestPriceSinceCall:
          typeof raw.lowestPriceSinceCall === 'number'
            ? raw.lowestPriceSinceCall
            : Number(raw.entryPriceRef) || 0,
        daysHeld: typeof raw.daysHeld === 'number' ? raw.daysHeld : 0,
        lastCheckedAt: String(raw.lastCheckedAt || raw.updatedAt || ''),
        retentionUntil: String(raw.retentionUntil || ''),
        healthStatus: (raw.healthStatus as LockedSystemCall['healthStatus']) || 'INTACT',
        healthWeakStreakDays:
          typeof raw.healthWeakStreakDays === 'number' ? raw.healthWeakStreakDays : 0,
        healthWeakLastDate:
          typeof raw.healthWeakLastDate === 'string' ? raw.healthWeakLastDate : undefined,
        rawHealthStatus: (raw.rawHealthStatus as LockedSystemCall['rawHealthStatus']) || 'INTACT',
        longTermPolicyVersion: raw.longTermPolicyVersion === 'v2' ? 'v2' : undefined,
        activeTrailingSl: typeof raw.activeTrailingSl === 'number' ? raw.activeTrailingSl : undefined,
        thesisStatus:
          raw.thesisStatus === 'FUNDAMENTAL_BREAK'
            ? 'FUNDAMENTAL_BREAK'
            : raw.thesisStatus === 'INTACT'
              ? 'INTACT'
              : undefined,
        lastFundamentalAuditAt:
          typeof raw.lastFundamentalAuditAt === 'string' ? raw.lastFundamentalAuditAt : undefined,
        cfoToPatRatio: typeof raw.cfoToPatRatio === 'number' ? raw.cfoToPatRatio : undefined,
        cfoMissingFlag: typeof raw.cfoMissingFlag === 'boolean' ? raw.cfoMissingFlag : undefined,
        valuationStretchedFlag:
          typeof raw.valuationStretchedFlag === 'boolean' ? raw.valuationStretchedFlag : undefined,
        grossReturnPct: typeof raw.grossReturnPct === 'number' ? raw.grossReturnPct : undefined,
        deliveryCostPct: typeof raw.deliveryCostPct === 'number' ? raw.deliveryCostPct : undefined,
        netReturnPct: typeof raw.netReturnPct === 'number' ? raw.netReturnPct : undefined,
        netR: typeof raw.netR === 'number' ? raw.netR : undefined,
        complianceDisclaimer:
          typeof raw.complianceDisclaimer === 'string' ? raw.complianceDisclaimer : undefined,
        swingPolicyVersion: raw.swingPolicyVersion === 'v2' ? 'v2' : undefined,
        nextEarningsDateIso:
          typeof raw.nextEarningsDateIso === 'string' ? raw.nextEarningsDateIso : undefined,
        earningsDateMissingFlag:
          typeof raw.earningsDateMissingFlag === 'boolean' ? raw.earningsDateMissingFlag : undefined,
      };
      lastSyncedFingerprint.set(cacheKey, buildLockedCallFingerprint(hydrated));
      if (!section || hydrated.section === section) {
        out.push(hydrated);
      }
    }
    return out;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, LOCKED_COLLECTION);
  }
}

export async function syncLockedCallsToFirestore(calls: LockedSystemCall[]): Promise<number> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return 0;

  let synced = 0;
  for (const call of calls) {
    const id = sanitizeDocId(call.id);
    if (!id || id.length < 5) continue;
    const cacheKey = `${user.uid}:${id}`;
    const fingerprint = buildLockedCallFingerprint(call);

    if (lastSyncedFingerprint.get(cacheKey) === fingerprint) {
      continue;
    }
    // Terminal closed docs are locked in Firestore rules — never attempt redundant updates
    if (knownClosedDocs.has(cacheKey)) {
      lastSyncedFingerprint.set(cacheKey, fingerprint);
      continue;
    }

    const docRef = doc(db, LOCKED_COLLECTION, id);
    const mutablePatch = buildMutableLockedCallPatch(call);

    try {
      if (knownCloudDocIds.has(cacheKey)) {
        try {
          await updateDoc(docRef, mutablePatch);
        } catch (updateErr) {
          const code = (updateErr as { code?: string })?.code || '';
          if (code === 'not-found') {
            const fullPayload = sanitizeLockedCallForFirestore(
              call,
              user.uid,
              knownCreatedAt.get(cacheKey)
            );
            await setDoc(docRef, fullPayload, { merge: false });
            if (typeof fullPayload.createdAt === 'string') {
              knownCreatedAt.set(cacheKey, fullPayload.createdAt);
            }
          } else {
            throw updateErr;
          }
        }
      } else {
        // Try creating first; if doc already exists in cloud (from another device), patch only mutable live fields
        try {
          const fullPayload = sanitizeLockedCallForFirestore(
            call,
            user.uid,
            knownCreatedAt.get(cacheKey)
          );
          await setDoc(docRef, fullPayload, { merge: false });
          if (typeof fullPayload.createdAt === 'string') {
            knownCreatedAt.set(cacheKey, fullPayload.createdAt);
          }
        } catch (createErr) {
          const code = (createErr as { code?: string })?.code || '';
          if (code === 'permission-denied') {
            await updateDoc(docRef, mutablePatch);
          } else {
            throw createErr;
          }
        }
        knownCloudDocIds.add(cacheKey);
      }

      lastSyncedFingerprint.set(cacheKey, fingerprint);
      if (call.isClosed) {
        knownClosedDocs.add(cacheKey);
      }
      synced += 1;
    } catch (err) {
      console.warn(
        `[FirestoreLockedSync] Skipped write for ${LOCKED_COLLECTION}/${id}:`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }
  return synced;
}
