import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  setDoc,
  Timestamp,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { NewsIntradayCall, NewsRejectRecord } from '../types';

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

const TERMINAL_STATUSES = new Set([
  'TARGET_HIT',
  'SL_HIT',
  'NOT_TRIGGERED',
  'MISSED_MOVE',
  'MISSED_GAP_PAST_LIMIT',
  'CLOSED_1515',
  'OUT_OF_RANGE',
  'SL_TOUCHED_PRE_ENTRY',
  'TARGET_TOUCHED_PRE_ENTRY',
  'CIRCUIT_AT_ENTRY',
  'SKIPPED_CAP',
  'SKIPPED_KILL_SWITCH',
  'RR_FAILED_AT_ENTRY',
  'DATA_MISSING_AT_ENTRY',
]);

// Quota-smart in-memory caches so polling loops never rewrite unchanged Firestore docs
const lastSyncedCallFingerprint = new Map<string, string>();
const existingDocRawMeta = new Map<
  string,
  { status: string; expiresAtRaw: unknown }
>();
const syncedRejectIds = new Set<string>();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: Array<{
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

export function subscribeFirebaseUser(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

export async function signInFirebaseWithGoogle(): Promise<User> {
  const provider = new GoogleAuthProvider();
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  lastSyncedCallFingerprint.clear();
  existingDocRawMeta.clear();
  syncedRejectIds.clear();
  await signOut(auth);
}

function clampStr(val: string | undefined | null, maxLen: number): string | null {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  return s ? s.slice(0, maxLen) : null;
}

function cleanNum(val: number | undefined | null): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function toFirestoreExpiresAt(isoOrRaw: unknown, preservedRaw?: unknown): Timestamp | string {
  if (preservedRaw !== undefined && preservedRaw !== null) {
    if (preservedRaw instanceof Timestamp || typeof preservedRaw === 'string') {
      return preservedRaw;
    }
  }
  const isoStr = typeof isoOrRaw === 'string' && isoOrRaw.trim() ? isoOrRaw.trim() : new Date().toISOString();
  const ms = Date.parse(isoStr);
  if (Number.isFinite(ms)) {
    return Timestamp.fromMillis(ms);
  }
  return isoStr.slice(0, 40);
}

function normalizeExpiresAtToIso(val: unknown): string {
  if (val && typeof val === 'object' && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    try {
      return (val as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  if (typeof val === 'string' && val.trim()) {
    return val.trim();
  }
  return new Date().toISOString();
}

function buildCallFingerprint(call: NewsIntradayCall): string {
  return [
    call.status,
    call.rank,
    call.entry ?? '',
    call.sl ?? '',
    call.target ?? '',
    call.exitPrice ?? '',
    call.outcome ?? '',
    call.updatedAt ?? '',
  ].join('|');
}

function sanitizeCallForFirestore(
  call: NewsIntradayCall,
  ownerUid: string,
  preservedExpiresAt?: unknown
): Record<string, unknown> {
  const nowIso = new Date().toISOString();
  const sanitizedId = call.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  const sanitizedSymbol = call.symbol.toUpperCase().replace(/[^A-Z0-9&-]/g, '').slice(0, 30) || 'UNKNOWN';
  return {
    id: sanitizedId,
    tradeDate: call.tradeDate.slice(0, 10),
    symbol: sanitizedSymbol,
    companyName: clampStr(call.companyName, 120),
    exchange: clampStr(call.exchange, 10),
    sector: clampStr(call.sector, 60),
    side: call.side === 'SELL' ? 'SELL' : 'BUY',
    category: clampStr(call.category, 40),
    newsTitle: (call.newsTitle || 'Verified Exchange Filing').trim().slice(0, 300),
    newsSource: (call.newsSource || 'NSE/BSE').trim().slice(0, 100),
    newsUrl: clampStr(call.newsUrl, 500),
    newsTime: (call.newsTime || nowIso).slice(0, 40),
    filterTime: (call.filterTime || nowIso).slice(0, 40),
    score: Math.max(0, Math.min(10, Number.isFinite(call.score) ? call.score : 0)),
    impactTag:
      call.impactTag === 'IMPACT_LEFT' ||
      call.impactTag === 'PARTLY_PRICED' ||
      call.impactTag === 'PENDING_CHECK'
        ? call.impactTag
        : 'PENDING_CHECK',
    entry: cleanNum(call.entry),
    entryMin: cleanNum(call.entryMin),
    entryMax: cleanNum(call.entryMax),
    sl: cleanNum(call.sl),
    target: cleanNum(call.target),
    risk: cleanNum(call.risk),
    rr: cleanNum(call.rr),
    limitRr: cleanNum(call.limitRr),
    costR: cleanNum(call.costR),
    surveillanceStale: typeof call.surveillanceStale === 'boolean' ? call.surveillanceStale : null,
    first5mVolume: cleanNum(call.first5mVolume),
    tag: call.tag === 'LOW LIQUIDITY' ? 'LOW LIQUIDITY' : 'LIQUID',
    qtyMultiplier: cleanNum(call.qtyMultiplier),
    status: call.status,
    statusReason: clampStr(call.statusReason, 280),
    rank: Math.max(1, Math.min(999, Math.round(Number.isFinite(call.rank) ? call.rank : 999))),
    rankScore: cleanNum(call.rankScore),
    source: call.source === 'LIVE' ? 'LIVE' : 'MORNING',
    ownerUid,
    atr14: cleanNum(call.atr14),
    prevClose: cleanNum(call.prevClose),
    preOpenPrice: cleanNum(call.preOpenPrice),
    volumeSurgeRatio: cleanNum(call.volumeSurgeRatio),
    gapPct: cleanNum(call.gapPct),
    tenDayMoveAtr: cleanNum(call.tenDayMoveAtr),
    dailyTurnoverCr: cleanNum(call.dailyTurnoverCr),
    triggeredAt: clampStr(call.triggeredAt, 40),
    triggerPrice: cleanNum(call.triggerPrice),
    exitTime: clampStr(call.exitTime, 40),
    exitPrice: cleanNum(call.exitPrice),
    grossR: cleanNum(call.grossR),
    netR: cleanNum(call.netR),
    outcome: clampStr(call.outcome, 16),
    createdAt: (call.createdAt || nowIso).slice(0, 40),
    expiresAt: toFirestoreExpiresAt(call.expiresAt || nowIso, preservedExpiresAt),
    updatedAt: (call.updatedAt || nowIso).slice(0, 40),
  };
}

function sanitizeRejectForFirestore(
  rec: NewsRejectRecord,
  ownerUid: string
): Record<string, unknown> {
  const nowIso = new Date().toISOString();
  const sanitizedId = rec.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return {
    id: sanitizedId,
    tradeDate: rec.tradeDate.slice(0, 10),
    symbol: (rec.symbol || 'UNKNOWN').toUpperCase().slice(0, 30),
    source: rec.source === 'LIVE' ? 'LIVE' : 'MORNING',
    stage: rec.stage,
    newsTitle: (rec.newsTitle || 'Skipped item').trim().slice(0, 300),
    newsSource: (rec.newsSource || 'Unknown').trim().slice(0, 100),
    newsTime: clampStr(rec.newsTime, 40),
    filterTime: clampStr(rec.filterTime, 40),
    reason: (rec.reason || 'Filtered').trim().slice(0, 300),
    ownerUid,
    createdAt: (rec.createdAt || nowIso).slice(0, 40),
    expiresAt: toFirestoreExpiresAt(rec.expiresAt || nowIso),
  };
}

export async function syncNewsCallsToFirestore(calls: NewsIntradayCall[]): Promise<number> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return 0;

  let synced = 0;
  for (const call of calls) {
    const sanitizedId = call.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    const cacheKey = `${user.uid}:${sanitizedId}`;
    const fingerprint = buildCallFingerprint(call);

    // Skip write when nothing material changed since last sync
    if (lastSyncedCallFingerprint.get(cacheKey) === fingerprint) {
      continue;
    }

    // Never attempt to overwrite an already-terminal doc in Firestore (saves quota & respects rules)
    const existingMeta = existingDocRawMeta.get(cacheKey);
    if (existingMeta && TERMINAL_STATUSES.has(existingMeta.status)) {
      lastSyncedCallFingerprint.set(cacheKey, fingerprint);
      continue;
    }

    const payload = sanitizeCallForFirestore(call, user.uid, existingMeta?.expiresAtRaw);
    const id = String(payload.id);
    try {
      await setDoc(doc(db, 'news_intraday_calls', id), payload, { merge: false });
      lastSyncedCallFingerprint.set(cacheKey, fingerprint);
      existingDocRawMeta.set(cacheKey, {
        status: call.status,
        expiresAtRaw: payload.expiresAt,
      });
      synced += 1;
    } catch (err) {
      // Log and continue syncing other docs so one rejected/immutable doc never blocks the ledger
      console.warn(
        `[FirestoreSync] Skipped write for news_intraday_calls/${id}:`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }
  return synced;
}

export async function loadNewsCallsFromFirestore(): Promise<NewsIntradayCall[]> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return [];

  const path = 'news_intraday_calls';
  try {
    const q = query(
      collection(db, 'news_intraday_calls'),
      where('ownerUid', '==', user.uid),
      orderBy('createdAt', 'desc'),
      limit(250)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const raw = d.data() as Record<string, unknown>;
      const normalized: NewsIntradayCall = {
        ...(raw as unknown as NewsIntradayCall),
        expiresAt: normalizeExpiresAtToIso(raw.expiresAt),
      };
      const cacheKey = `${user.uid}:${normalized.id}`;
      existingDocRawMeta.set(cacheKey, {
        status: normalized.status,
        expiresAtRaw: raw.expiresAt,
      });
      lastSyncedCallFingerprint.set(cacheKey, buildCallFingerprint(normalized));
      return normalized;
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function syncNewsRejectsToFirestore(rejects: NewsRejectRecord[]): Promise<number> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return 0;

  let synced = 0;
  for (const rec of rejects) {
    const payload = sanitizeRejectForFirestore(rec, user.uid);
    const id = String(payload.id);
    const cacheKey = `${user.uid}:${id}`;
    if (syncedRejectIds.has(cacheKey)) continue;
    try {
      await setDoc(doc(db, 'news_rejects', id), payload, { merge: false });
      syncedRejectIds.add(cacheKey);
      synced += 1;
    } catch {
      // Reject docs are append-only (update: false); ignore already-existing reject IDs
      syncedRejectIds.add(cacheKey);
    }
  }
  return synced;
}

export async function deleteUnlockedWatchlistFromFirestore(callId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const sanitizedId = callId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  const cacheKey = `${user.uid}:${sanitizedId}`;
  try {
    await deleteDoc(doc(db, 'news_intraday_calls', sanitizedId));
    lastSyncedCallFingerprint.delete(cacheKey);
    existingDocRawMeta.delete(cacheKey);
  } catch (err) {
    console.warn(
      `[FirestoreSync] Cleanup delete skipped for news_intraday_calls/${sanitizedId}:`,
      err instanceof Error ? err.message : String(err)
    );
  }
}
