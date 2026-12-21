import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type express from 'express';
import { readJsonSafe, writeJsonAtomic } from './safeJsonStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const AUTH_STORE_PATH = path.resolve(DATA_DIR, 'app-auth.json');

// Derive a stable signing key from server-side process.env secrets so Cloud Run cold starts
// do not invalidate active 24-hour HttpOnly sessions when SESSION_SECRET is unset
function resolveServerSigningKey(): Buffer {
  const explicitSecret = process.env.SESSION_SECRET?.trim();
  if (explicitSecret) {
    return crypto.createHash('sha256').update(explicitSecret).digest();
  }
  const stableEnvSeed =
    process.env.APP_ACCESS_PASSWORD?.trim() ||
    process.env.GEMINI_API_KEY?.trim() ||
    '';
  if (stableEnvSeed && stableEnvSeed !== 'MY_GEMINI_API_KEY') {
    return crypto
      .createHmac('sha256', stableEnvSeed)
      .update('hd-deep-research-session-signing-v1')
      .digest();
  }
  return crypto.randomBytes(32);
}

const SIGNING_KEY = resolveServerSigningKey();

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (once-a-day login)
const TOKEN_TTL_SECONDS = 24 * 60 * 60;
const SESSION_COOKIE_NAME = 'hd_session';
const RATE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const RATE_MAX_ATTEMPTS = 10;
const MAX_USER_KEYS = 30;
const MAX_LOGIN_AUDIT_LOGS = 80;
const PRIMARY_NORMAL_KEY_ID = 'normal_primary';

export type AuthRole = 'owner' | 'user';
export type LoginAuditOutcome =
  | 'success'
  | 'wrong_password'
  | 'paused'
  | 'expired'
  | 'rate_limited'
  | 'owner_only_denied';

export interface LoginAuditEntry {
  id: string;
  at: string;
  outcome: LoginAuditOutcome;
  role: AuthRole | null;
  label: string;
  clientMask: string;
  detail: string;
}

interface UserAccessKeyRecord {
  id: string;
  label: string;
  salt: string;
  hash: string;
  active: boolean;
  version: number;
  createdAt: string;
  expiresAt?: string;
  lastUsedAt?: string;
}

interface StoredAuthRecord {
  ownerSalt?: string;
  ownerHash?: string;
  ownerTokenVersion: number;
  ownerLastLoginAt?: string;
  normalSalt?: string;
  normalHash?: string;
  normalActive: boolean;
  normalPasswordVersion: number;
  normalUpdatedAt?: string;
  normalLastUsedAt?: string;
  cronSalt?: string;
  cronHash?: string;
  cronUpdatedAt?: string;
  lockEnabled: boolean;
  lockMessage: string;
  globalUserVersion: number;
  userKeys: UserAccessKeyRecord[];
  loginAuditLogs: LoginAuditEntry[];
  createdAt: string;
  updatedAt: string;
}

interface VerifiedTokenPayload {
  sub: AuthRole;
  keyId?: string;
  keyLabel?: string;
  ownerVer: number;
  userVer: number;
  keyVer?: number;
  iat: number;
  exp: number;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const loginRateLimits = new Map<string, RateBucket>();

function getEnvPassword(): string {
  return (process.env.APP_ACCESS_PASSWORD || '').trim();
}

function getEnvNormalPassword(): string {
  return (process.env.APP_USER_PASSWORD || '').trim();
}

function getEnvCronSecret(): string {
  return (process.env.CRON_SECRET || '').trim();
}

function defaultStore(): StoredAuthRecord {
  const now = new Date().toISOString();
  return {
    ownerTokenVersion: 1,
    normalActive: true,
    normalPasswordVersion: 1,
    lockEnabled: true,
    lockMessage: 'Ye private research app hai. Access ke liye owner se password lein.',
    globalUserVersion: 1,
    userKeys: [],
    loginAuditLogs: [],
    createdAt: now,
    updatedAt: now,
  };
}

function readStoredAuth(): StoredAuthRecord | null {
  try {
    const parsed = readJsonSafe<
      (Partial<StoredAuthRecord> & {
        salt?: string;
        hash?: string;
        tokenVersion?: number;
      }) | null
    >(AUTH_STORE_PATH, null);
    if (!parsed || typeof parsed !== 'object') return null;

    const ownerSalt =
      typeof parsed.ownerSalt === 'string' && parsed.ownerSalt.length >= 16
        ? parsed.ownerSalt
        : typeof parsed.salt === 'string' && parsed.salt.length >= 16
          ? parsed.salt
          : undefined;
    const ownerHash =
      typeof parsed.ownerHash === 'string' && parsed.ownerHash.length >= 64
        ? parsed.ownerHash
        : typeof parsed.hash === 'string' && parsed.hash.length >= 64
          ? parsed.hash
          : undefined;

    const ownerTokenVersion = Number.isFinite(parsed.ownerTokenVersion)
      ? Number(parsed.ownerTokenVersion)
      : Number.isFinite(parsed.tokenVersion)
        ? Number(parsed.tokenVersion)
        : 1;

    const normalSalt =
      typeof parsed.normalSalt === 'string' && parsed.normalSalt.length >= 16
        ? parsed.normalSalt
        : undefined;
    const normalHash =
      typeof parsed.normalHash === 'string' && parsed.normalHash.length >= 64
        ? parsed.normalHash
        : undefined;

    const cronSalt =
      typeof parsed.cronSalt === 'string' && parsed.cronSalt.length >= 16
        ? parsed.cronSalt
        : undefined;
    const cronHash =
      typeof parsed.cronHash === 'string' && parsed.cronHash.length >= 64
        ? parsed.cronHash
        : undefined;

    const rawKeys = Array.isArray(parsed.userKeys) ? parsed.userKeys : [];
    const userKeys: UserAccessKeyRecord[] = rawKeys
      .filter(
        (k): k is UserAccessKeyRecord =>
          Boolean(k) &&
          typeof k.id === 'string' &&
          typeof k.label === 'string' &&
          typeof k.salt === 'string' &&
          typeof k.hash === 'string'
      )
      .slice(0, MAX_USER_KEYS)
      .map((k) => ({
        id: k.id,
        label: k.label.slice(0, 40),
        salt: k.salt,
        hash: k.hash,
        active: k.active !== false,
        version: Number.isFinite(k.version) ? Number(k.version) : 1,
        createdAt: typeof k.createdAt === 'string' ? k.createdAt : new Date().toISOString(),
        expiresAt: typeof k.expiresAt === 'string' && k.expiresAt ? k.expiresAt : undefined,
        lastUsedAt: typeof k.lastUsedAt === 'string' && k.lastUsedAt ? k.lastUsedAt : undefined,
      }));

    const rawLogs = Array.isArray(parsed.loginAuditLogs) ? parsed.loginAuditLogs : [];
    const loginAuditLogs: LoginAuditEntry[] = rawLogs
      .filter(
        (l): l is LoginAuditEntry =>
          Boolean(l) && typeof l.id === 'string' && typeof l.at === 'string' && typeof l.outcome === 'string'
      )
      .slice(0, MAX_LOGIN_AUDIT_LOGS)
      .map((l) => ({
        id: l.id.slice(0, 48),
        at: l.at,
        outcome: l.outcome,
        role: l.role === 'owner' || l.role === 'user' ? l.role : null,
        label: String(l.label || 'Unknown').slice(0, 48),
        clientMask: String(l.clientMask || 'client').slice(0, 32),
        detail: String(l.detail || '').slice(0, 140),
      }));

    const base = defaultStore();
    return {
      ownerSalt,
      ownerHash,
      ownerTokenVersion,
      ownerLastLoginAt:
        typeof parsed.ownerLastLoginAt === 'string' ? parsed.ownerLastLoginAt : undefined,
      normalSalt,
      normalHash,
      normalActive: typeof parsed.normalActive === 'boolean' ? parsed.normalActive : true,
      normalPasswordVersion: Number.isFinite(parsed.normalPasswordVersion)
        ? Number(parsed.normalPasswordVersion)
        : 1,
      normalUpdatedAt:
        typeof parsed.normalUpdatedAt === 'string' ? parsed.normalUpdatedAt : undefined,
      normalLastUsedAt:
        typeof parsed.normalLastUsedAt === 'string' ? parsed.normalLastUsedAt : undefined,
      cronSalt,
      cronHash,
      cronUpdatedAt:
        typeof parsed.cronUpdatedAt === 'string' ? parsed.cronUpdatedAt : undefined,
      lockEnabled: typeof parsed.lockEnabled === 'boolean' ? parsed.lockEnabled : true,
      lockMessage:
        typeof parsed.lockMessage === 'string' && parsed.lockMessage.trim()
          ? parsed.lockMessage.trim().slice(0, 160)
          : base.lockMessage,
      globalUserVersion: Number.isFinite(parsed.globalUserVersion)
        ? Number(parsed.globalUserVersion)
        : 1,
      userKeys,
      loginAuditLogs,
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : base.createdAt,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : base.updatedAt,
    };
  } catch {
    return null;
  }
}

function getOrCreateStore(): StoredAuthRecord {
  return readStoredAuth() || defaultStore();
}

async function writeStoredAuth(record: StoredAuthRecord): Promise<void> {
  await writeJsonAtomic(AUTH_STORE_PATH, record, { mode: 0o600 });
}

function hashPasswordScrypt(password: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return { salt, hash: derived.toString('hex') };
}

function verifyScryptHash(inputPassword: string, salt: string, hashHex: string): boolean {
  try {
    const candidate = crypto.scryptSync(inputPassword, salt, 64, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(hashHex, 'hex');
    if (candidate.length !== expected.length) return false;
    return crypto.timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

function constantTimeCompareString(aInput: string, bInput: string): boolean {
  const a = crypto.createHash('sha256').update(aInput).digest();
  const b = crypto.createHash('sha256').update(bInput).digest();
  return crypto.timingSafeEqual(a, b);
}

function isOwnerConfigured(): boolean {
  if (getEnvPassword()) return true;
  const stored = readStoredAuth();
  return Boolean(stored?.ownerSalt && stored?.ownerHash);
}

function isNormalPasswordConfigured(store: StoredAuthRecord): boolean {
  if (getEnvNormalPassword()) return true;
  return Boolean(store.normalSalt && store.normalHash);
}

function isCronSecretConfiguredInStore(store: StoredAuthRecord): boolean {
  if (getEnvCronSecret()) return true;
  return Boolean(store.cronSalt && store.cronHash);
}

/**
 * Verifies Cloud Scheduler /api/tick x-cron-secret against either:
 * 1) CRON_SECRET environment secret (Settings > Secrets / Cloud Run)
 * 2) Owner-generated CRON_SECRET hash stored in data/app-auth.json
 * Fails closed with HTTP 503 if neither is configured.
 */
export function verifyOwnerCronSecretRequest(
  headerSecretRaw: string | string[] | undefined
): { ok: true } | { ok: false; status: 503 | 401; error: string } {
  const envSecret = getEnvCronSecret();
  const headerSecret = (
    Array.isArray(headerSecretRaw) ? headerSecretRaw[0] : String(headerSecretRaw || '')
  ).trim();

  if (envSecret) {
    if (!headerSecret) {
      return { ok: false, status: 401, error: 'Unauthorized tick request.' };
    }
    if (!constantTimeCompareString(headerSecret, envSecret)) {
      return { ok: false, status: 401, error: 'Unauthorized tick request.' };
    }
    return { ok: true };
  }

  const store = getOrCreateStore();
  if (!store.cronSalt || !store.cronHash) {
    return {
      ok: false,
      status: 503,
      error: 'CRON_SECRET is not configured on server.',
    };
  }
  if (!headerSecret) {
    return { ok: false, status: 401, error: 'Unauthorized tick request.' };
  }
  if (!verifyScryptHash(headerSecret, store.cronSalt, store.cronHash)) {
    return { ok: false, status: 401, error: 'Unauthorized tick request.' };
  }
  return { ok: true };
}

function verifyOwnerPassword(inputPassword: string): boolean {
  const envPass = getEnvPassword();
  if (envPass) {
    return constantTimeCompareString(inputPassword, envPass);
  }

  const stored = readStoredAuth();
  if (!stored?.ownerSalt || !stored?.ownerHash) return false;
  return verifyScryptHash(inputPassword, stored.ownerSalt, stored.ownerHash);
}

function verifyPrimaryNormalPassword(
  inputPassword: string,
  store: StoredAuthRecord
): { matched: boolean; pausedReason?: string } {
  const envNormal = getEnvNormalPassword();
  if (envNormal) {
    if (!constantTimeCompareString(inputPassword, envNormal)) {
      return { matched: false };
    }
    if (!store.normalActive) {
      return {
        matched: false,
        pausedReason: 'Normal App Password abhi Owner ne pause kar diya hai.',
      };
    }
    return { matched: true };
  }

  if (!store.normalSalt || !store.normalHash) {
    return { matched: false };
  }
  if (!verifyScryptHash(inputPassword, store.normalSalt, store.normalHash)) {
    return { matched: false };
  }
  if (!store.normalActive) {
    return {
      matched: false,
      pausedReason: 'Normal App Password abhi Owner ne pause kar diya hai.',
    };
  }
  return { matched: true };
}

function findMatchingUserKey(
  inputPassword: string,
  store: StoredAuthRecord
): { key: UserAccessKeyRecord | null; expiredOrPausedReason?: string } {
  const nowMs = Date.now();
  for (const key of store.userKeys) {
    if (!verifyScryptHash(inputPassword, key.salt, key.hash)) continue;
    if (!key.active) {
      return {
        key: null,
        expiredOrPausedReason: 'Ye access password owner ne temporarily pause kar diya hai.',
      };
    }
    if (key.expiresAt) {
      const expMs = Date.parse(key.expiresAt);
      if (Number.isFinite(expMs) && nowMs > expMs) {
        return {
          key: null,
          expiredOrPausedReason: 'Ye access password expire ho chuka hai. Owner se naya password lein.',
        };
      }
    }
    return { key };
  }
  return { key: null };
}

function getActiveOwnerVersion(store: StoredAuthRecord): number {
  const envPass = getEnvPassword();
  if (envPass) {
    const digest = crypto.createHash('sha256').update(envPass).digest();
    return (digest.readUInt32BE(0) ^ store.ownerTokenVersion) >>> 0;
  }
  return store.ownerTokenVersion;
}

function getActiveNormalVersion(store: StoredAuthRecord): number {
  const envNormal = getEnvNormalPassword();
  if (envNormal) {
    const digest = crypto.createHash('sha256').update(envNormal).digest();
    return (digest.readUInt32BE(0) ^ store.normalPasswordVersion) >>> 0;
  }
  return store.normalPasswordVersion;
}

function signSessionToken(
  role: AuthRole,
  store: StoredAuthRecord,
  options?: { userKey?: UserAccessKeyRecord; isPrimaryNormal?: boolean }
): { token: string; expiresAt: string } {
  const now = Date.now();
  const exp = now + TOKEN_TTL_MS;
  const payload: VerifiedTokenPayload & { jti: string } = {
    sub: role,
    ...(role === 'user' && options?.isPrimaryNormal
      ? {
          keyId: PRIMARY_NORMAL_KEY_ID,
          keyLabel: 'Normal App',
          keyVer: getActiveNormalVersion(store),
        }
      : {}),
    ...(role === 'user' && options?.userKey
      ? {
          keyId: options.userKey.id,
          keyLabel: options.userKey.label,
          keyVer: options.userKey.version,
        }
      : {}),
    ownerVer: getActiveOwnerVersion(store),
    userVer: store.globalUserVersion,
    iat: now,
    exp,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
  return {
    token: `${encoded}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

function verifySessionToken(token: string): VerifiedTokenPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  try {
    const expectedSig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf-8');
    const expBuf = Buffer.from(expectedSig, 'utf-8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const decoded = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf-8')
    ) as Partial<VerifiedTokenPayload>;

    if (decoded.sub !== 'owner' && decoded.sub !== 'user') return null;
    if (!Number.isFinite(decoded.exp) || Date.now() > Number(decoded.exp)) return null;

    const store = getOrCreateStore();

    if (decoded.sub === 'owner') {
      if (decoded.ownerVer !== getActiveOwnerVersion(store)) return null;
      return decoded as VerifiedTokenPayload;
    }

    // User role token must match active globalUserVersion + valid key
    if (decoded.userVer !== store.globalUserVersion) return null;
    if (!decoded.keyId) return null;

    if (decoded.keyId === PRIMARY_NORMAL_KEY_ID) {
      if (!isNormalPasswordConfigured(store) || !store.normalActive) return null;
      if (decoded.keyVer !== getActiveNormalVersion(store)) return null;
      return decoded as VerifiedTokenPayload;
    }

    const key = store.userKeys.find((k) => k.id === decoded.keyId);
    if (!key || !key.active || key.version !== decoded.keyVer) return null;
    if (key.expiresAt) {
      const expMs = Date.parse(key.expiresAt);
      if (Number.isFinite(expMs) && Date.now() > expMs) return null;
    }

    return decoded as VerifiedTokenPayload;
  } catch {
    return null;
  }
}

function parseCookieHeader(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return '';
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const k = part.slice(0, eqIdx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return part.slice(eqIdx + 1).trim();
      }
    }
  }
  return '';
}

function isHttpsRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

const CAPACITOR_ALLOWED_ORIGINS = new Set([
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
]);

/**
 * Strict CORS/Origin whitelist covering Capacitor Android APK origins and
 * Web PWA origins (same host or explicitly listed in ALLOWED_CORS_ORIGINS / APP_URL).
 */
export function isAllowedOwnerOrigin(
  origin: string | undefined,
  hostHeader?: string | undefined,
  extraAllowedCsv: string | undefined = process.env.ALLOWED_CORS_ORIGINS || process.env.APP_URL
): boolean {
  if (!origin || typeof origin !== 'string') return false;
  const trimmed = origin.trim();
  if (!trimmed || trimmed === 'null') return false;

  if (CAPACITOR_ALLOWED_ORIGINS.has(trimmed)) {
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') {
    return false;
  }

  const normalizedOrigin = parsedOrigin.origin.toLowerCase();
  if (extraAllowedCsv) {
    const extras = extraAllowedCsv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const entry of extras) {
      try {
        if (new URL(entry).origin.toLowerCase() === normalizedOrigin) {
          return true;
        }
      } catch {
        // ignore invalid configured entry
      }
    }
  }

  const cleanHost = String(hostHeader || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (cleanHost && parsedOrigin.host.toLowerCase() === cleanHost) {
    return true;
  }

  return false;
}

function setSessionCookie(req: express.Request, res: express.Response, token: string): void {
  const https = isHttpsRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${TOKEN_TTL_SECONDS}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(https ? ['Secure'] : []),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req: express.Request, res: express.Response): void {
  const https = isHttpsRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
    ...(https ? ['Secure'] : []),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function extractSessionToken(req: express.Request): { token: string; source: 'bearer' | 'cookie' | 'none' } {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const bearer = auth.slice(7).trim();
    if (bearer) return { token: bearer, source: 'bearer' };
  }
  const cookieToken = parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME);
  if (cookieToken) return { token: cookieToken, source: 'cookie' };
  return { token: '', source: 'none' };
}

function verifyCsrfForCookieMutation(req: express.Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  const origin = req.headers.origin;
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  if (typeof origin === 'string' && origin) {
    return isAllowedOwnerOrigin(origin, hostHeader);
  }

  const customHeader = String(req.headers['x-requested-with'] || '').trim();
  if (customHeader === 'HDResearch') return true;

  return false;
}

function getClientKey(req: express.Request): string {
  // Prefer req.ip resolved via Express `trust proxy: 1` (prevents client X-Forwarded-For spoofing)
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return String(ip).trim().slice(0, 64);
}

function maskClientKey(clientKey: string): string {
  const clean = clientKey.replace(/^::ffff:/, '').trim();
  if (!clean || clean === 'unknown') return 'client';
  if (clean === '127.0.0.1' || clean === '::1') return 'localhost';
  const ipv4 = clean.split('.');
  if (ipv4.length === 4) {
    return `${ipv4[0]}.${ipv4[1]}.*.*`;
  }
  const shortHash = crypto.createHash('sha256').update(clean).digest('hex').slice(0, 6);
  return `client-${shortHash}`;
}

async function appendLoginAudit(
  store: StoredAuthRecord,
  entry: Omit<LoginAuditEntry, 'id' | 'at' | 'clientMask'>,
  clientKey: string
): Promise<void> {
  const nowIso = new Date().toISOString();
  const nextEntry: LoginAuditEntry = {
    id: `lg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    at: nowIso,
    outcome: entry.outcome,
    role: entry.role,
    label: entry.label.slice(0, 48),
    clientMask: maskClientKey(clientKey),
    detail: entry.detail.slice(0, 140),
  };
  store.loginAuditLogs = [nextEntry, ...(store.loginAuditLogs || [])].slice(0, MAX_LOGIN_AUDIT_LOGS);
  store.updatedAt = nowIso;
  await writeStoredAuth(store);
}

function checkRateLimit(clientKey: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const existing = loginRateLimits.get(clientKey);
  if (!existing || now >= existing.resetAt) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (existing.count >= RATE_MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordFailedAttempt(clientKey: string): void {
  const now = Date.now();
  const existing = loginRateLimits.get(clientKey);
  if (!existing || now >= existing.resetAt) {
    loginRateLimits.set(clientKey, { count: 1, resetAt: now + RATE_WINDOW_MS });
  } else {
    existing.count += 1;
  }
  if (loginRateLimits.size > 500) {
    for (const [k, v] of loginRateLimits.entries()) {
      if (now >= v.resetAt) loginRateLimits.delete(k);
    }
  }
}

function clearRateLimit(clientKey: string): void {
  loginRateLimits.delete(clientKey);
}

function validatePasswordInput(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Password daalna zaroori hai.' };
  }
  const value = raw.trim();
  if (value.length < 4) {
    return { ok: false, error: 'Password kam se kam 4 characters ka hona chahiye.' };
  }
  if (value.length > 128) {
    return { ok: false, error: 'Password 128 characters se kam hona chahiye.' };
  }
  return { ok: true, value };
}

function buildLoginSummary(logs: LoginAuditEntry[]) {
  const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;
  let ownerSuccess24h = 0;
  let normalSuccess24h = 0;
  let failed24h = 0;
  let rateLimited24h = 0;
  for (const l of logs) {
    const ts = Date.parse(l.at);
    if (!Number.isFinite(ts) || ts < cutoff24h) continue;
    if (l.outcome === 'success') {
      if (l.role === 'owner') ownerSuccess24h += 1;
      else normalSuccess24h += 1;
    } else if (l.outcome === 'rate_limited') {
      rateLimited24h += 1;
      failed24h += 1;
    } else {
      failed24h += 1;
    }
  }

  let activeRateLimitBlocks = 0;
  const now = Date.now();
  for (const bucket of loginRateLimits.values()) {
    if (bucket.count >= RATE_MAX_ATTEMPTS && now < bucket.resetAt) {
      activeRateLimitBlocks += 1;
    }
  }

  return {
    totalLogs: logs.length,
    ownerSuccess24h,
    normalSuccess24h,
    failed24h,
    rateLimited24h,
    activeRateLimitBlocks,
  };
}

function serializeOwnerSettings(store: StoredAuthRecord) {
  const normalEnvManaged = Boolean(getEnvNormalPassword());
  const normalConfigured = isNormalPasswordConfigured(store);
  const cronEnvManaged = Boolean(getEnvCronSecret());
  const cronConfigured = isCronSecretConfiguredInStore(store);
  const logs = store.loginAuditLogs || [];
  return {
    envManaged: Boolean(getEnvPassword()),
    lockEnabled: store.lockEnabled,
    lockMessage: store.lockMessage,
    sessionTtlHours: 24,
    ownerLastLoginAt: store.ownerLastLoginAt || null,
    normalPassword: {
      configured: normalConfigured,
      envManaged: normalEnvManaged,
      active: normalConfigured ? store.normalActive : false,
      updatedAt: store.normalUpdatedAt || null,
      lastUsedAt: store.normalLastUsedAt || null,
    },
    cronSecret: {
      configured: cronConfigured,
      envManaged: cronEnvManaged,
      updatedAt: store.cronUpdatedAt || null,
    },
    activeKeysCount: store.userKeys.filter((k) => k.active).length,
    userKeys: store.userKeys.map((k) => ({
      id: k.id,
      label: k.label,
      active: k.active,
      createdAt: k.createdAt,
      expiresAt: k.expiresAt || null,
      lastUsedAt: k.lastUsedAt || null,
    })),
    loginSummary: buildLoginSummary(logs),
    loginAuditLogs: logs.slice(0, 40),
  };
}

/**
 * Safe read-only snapshot used by server/ownerAuditEngine.ts (never exposes passwords, salts, or hashes).
 */
export function getAuthAuditSnapshot() {
  const store = getOrCreateStore();
  const ownerEnvManaged = Boolean(getEnvPassword());
  const ownerConfigured = isOwnerConfigured();
  const normalEnvManaged = Boolean(getEnvNormalPassword());
  const normalConfigured = isNormalPasswordConfigured(store);
  const cronEnvManaged = Boolean(getEnvCronSecret());
  const cronConfigured = isCronSecretConfiguredInStore(store);
  const logs = store.loginAuditLogs || [];
  const summary = buildLoginSummary(logs);

  return {
    ownerConfigured,
    ownerEnvManaged,
    normalConfigured,
    normalEnvManaged,
    normalActive: normalConfigured ? store.normalActive : false,
    cronConfigured,
    cronEnvManaged,
    cronUpdatedAt: store.cronUpdatedAt || null,
    lockEnabled: store.lockEnabled,
    sessionTtlHours: 24,
    sessionSecretPersisted: Boolean(process.env.SESSION_SECRET?.trim()),
    activeUserKeysCount: store.userKeys.filter((k) => k.active).length,
    totalUserKeysCount: store.userKeys.length,
    ownerLastLoginAt: store.ownerLastLoginAt || null,
    normalLastUsedAt: store.normalLastUsedAt || null,
    loginSummary: summary,
    recentLoginLogs: logs.slice(0, 20),
  };
}

function requireOwnerSession(
  req: express.Request,
  res: express.Response
): VerifiedTokenPayload | null {
  const origin = req.headers.origin;
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  if (typeof origin === 'string' && origin && !isAllowedOwnerOrigin(origin, hostHeader)) {
    res.status(403).json({ error: 'Origin not allowed for owner endpoint.' });
    return null;
  }

  const { token, source } = extractSessionToken(req);
  if (source === 'cookie' && !verifyCsrfForCookieMutation(req)) {
    res.status(403).json({ error: 'Invalid request origin.' });
    return null;
  }
  const payload = verifySessionToken(token);
  if (!payload || payload.sub !== 'owner') {
    res.status(403).json({
      error: 'Sirf Owner hi ye settings control kar sakta hai. Owner password se login karein.',
    });
    return null;
  }
  return payload;
}

const PUBLIC_API_PATHS = new Set([
  '/api/health',
  '/api/keepalive',
  '/api/tick',
  '/api/auth/status',
  '/api/auth/setup',
  '/api/auth/login',
  '/api/auth/logout',
]);

export function mountAuthGate(app: express.Express): void {
  // 1. Auth Status (public — returns only safe flags, never hashes or passwords)
  app.get('/api/auth/status', (req, res) => {
    const envManaged = Boolean(getEnvPassword());
    const configured = isOwnerConfigured();
    const store = getOrCreateStore();
    const { token } = extractSessionToken(req);
    const verified = configured ? verifySessionToken(token) : null;

    res.json({
      configured,
      envManaged,
      normalConfigured: isNormalPasswordConfigured(store) && store.normalActive,
      lockEnabled: store.lockEnabled,
      lockMessage: store.lockMessage,
      sessionTtlHours: 24,
      authenticated: Boolean(verified),
      role: verified?.sub || null,
      keyLabel: verified?.keyLabel || (verified?.sub === 'owner' ? 'Owner Admin' : null),
    });
  });

  // 1b. Logout — clears the 24-hour HttpOnly session cookie
  app.post('/api/auth/logout', (req, res) => {
    if (!verifyCsrfForCookieMutation(req)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // 2. First-Run One-Time Setup: Claim Owner Password (Password 2) + optional Normal App Password (Password 1)
  app.post('/api/auth/setup', async (req, res) => {
    if (getEnvPassword()) {
      res.status(409).json({
        error: 'Owner password pehle se server me set hai. Seedha us password se login karein.',
        alreadyConfigured: true,
        envManaged: true,
      });
      return;
    }

    const existing = readStoredAuth();
    if (existing?.ownerSalt && existing?.ownerHash) {
      res.status(409).json({
        error: 'Owner password pehle hi set ho chuka hai. Seedha login karein.',
        alreadyConfigured: true,
        envManaged: false,
      });
      return;
    }

    const body = (req.body || {}) as {
      password?: unknown;
      ownerPassword?: unknown;
      normalPassword?: unknown;
    };
    const rawOwnerPass = body.ownerPassword !== undefined ? body.ownerPassword : body.password;
    const validatedOwner = validatePasswordInput(rawOwnerPass);
    if (!validatedOwner.ok) {
      res.status(400).json({ error: `Owner Password: ${validatedOwner.error}` });
      return;
    }

    let normalSalt: string | undefined;
    let normalHash: string | undefined;
    const rawNormal = typeof body.normalPassword === 'string' ? body.normalPassword.trim() : '';
    if (rawNormal) {
      const validatedNormal = validatePasswordInput(rawNormal);
      if (!validatedNormal.ok) {
        res.status(400).json({ error: `Normal App Password: ${validatedNormal.error}` });
        return;
      }
      if (constantTimeCompareString(validatedNormal.value, validatedOwner.value)) {
        res.status(400).json({
          error: 'Normal App Password (Password 1) aur Owner Password (Password 2) alag-alag hone chahiye.',
        });
        return;
      }
      const hashedNormal = hashPasswordScrypt(validatedNormal.value);
      normalSalt = hashedNormal.salt;
      normalHash = hashedNormal.hash;
    }

    const { salt, hash } = hashPasswordScrypt(validatedOwner.value);
    const nowIso = new Date().toISOString();
    const clientKey = getClientKey(req);
    const nextStore: StoredAuthRecord = {
      ...(existing || defaultStore()),
      ownerSalt: salt,
      ownerHash: hash,
      ownerTokenVersion: 1,
      ownerLastLoginAt: nowIso,
      ...(normalSalt && normalHash
        ? {
            normalSalt,
            normalHash,
            normalActive: true,
            normalPasswordVersion: 1,
            normalUpdatedAt: nowIso,
          }
        : {}),
      lockEnabled: true,
      updatedAt: nowIso,
    };

    await appendLoginAudit(
      nextStore,
      {
        outcome: 'success',
        role: 'owner',
        label: 'Owner Admin',
        detail: normalHash
          ? 'First-run setup complete (Owner + Normal App password configured)'
          : 'First-run Owner setup complete',
      },
      clientKey
    );

    const session = signSessionToken('owner', nextStore);
    setSessionCookie(req, res, session.token);
    res.status(201).json({
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      role: 'owner' as AuthRole,
      keyLabel: 'Owner Admin',
      envManaged: false,
      lockEnabled: nextStore.lockEnabled,
    });
  });

  // 3. Dual-Password Login:
  //    - Password 2 (Owner Master Password) -> Owner role + Owner Admin Dashboard
  //    - Password 1 (Normal App Password) -> Normal User role (24h once-a-day session)
  //    - Extra Owner-created User Keys -> Normal User role (24h once-a-day session)
  app.post('/api/auth/login', async (req, res) => {
    const envManaged = Boolean(getEnvPassword());
    if (!isOwnerConfigured()) {
      res.status(409).json({
        error: 'Abhi koi Owner password set nahi hai. Pehle Owner password set karein.',
      });
      return;
    }

    const clientKey = getClientKey(req);
    const store = getOrCreateStore();
    const rate = checkRateLimit(clientKey);
    if (!rate.allowed) {
      await appendLoginAudit(
        store,
        {
          outcome: 'rate_limited',
          role: null,
          label: 'Blocked Client',
          detail: `Rate limit triggered (${rate.retryAfterSec}s cooldown)`,
        },
        clientKey
      );
      res.status(429).json({
        error: `Bahut zyada galat attempts ho gaye. ${rate.retryAfterSec} seconds baad retry karein.`,
      });
      return;
    }

    const body = (req.body || {}) as { password?: unknown; ownerOnly?: unknown };
    const rawPassword = typeof body.password === 'string' ? body.password.trim() : '';
    const ownerOnly = body.ownerOnly === true;

    if (!rawPassword || rawPassword.length > 128) {
      recordFailedAttempt(clientKey);
      await appendLoginAudit(
        store,
        {
          outcome: 'wrong_password',
          role: null,
          label: ownerOnly ? 'Owner Login' : 'App Login',
          detail: 'Empty or invalid password submitted',
        },
        clientKey
      );
      res.status(401).json({ error: 'Galat password hai. Sahi password daalein.' });
      return;
    }

    // 1. Check Owner Master Password (Password 2)
    if (verifyOwnerPassword(rawPassword)) {
      clearRateLimit(clientKey);
      const nowIso = new Date().toISOString();
      store.ownerLastLoginAt = nowIso;
      await appendLoginAudit(
        store,
        {
          outcome: 'success',
          role: 'owner',
          label: 'Owner Admin',
          detail: 'Owner Admin Dashboard unlocked (24h session)',
        },
        clientKey
      );

      const session = signSessionToken('owner', store);
      setSessionCookie(req, res, session.token);
      res.json({
        ok: true,
        token: session.token,
        expiresAt: session.expiresAt,
        role: 'owner' as AuthRole,
        keyLabel: 'Owner Admin',
        envManaged,
        lockEnabled: store.lockEnabled,
      });
      return;
    }

    if (ownerOnly) {
      recordFailedAttempt(clientKey);
      await appendLoginAudit(
        store,
        {
          outcome: 'owner_only_denied',
          role: null,
          label: 'Owner Login',
          detail: 'Non-owner password tried on Owner Login prompt',
        },
        clientKey
      );
      res.status(401).json({ error: 'Galat Owner password hai.' });
      return;
    }

    // 2. Check Primary Normal App Password (Password 1 — daily 1x login)
    const normalMatch = verifyPrimaryNormalPassword(rawPassword, store);
    if (normalMatch.pausedReason) {
      recordFailedAttempt(clientKey);
      await appendLoginAudit(
        store,
        {
          outcome: 'paused',
          role: 'user',
          label: 'Normal App',
          detail: 'Normal App password login blocked because access is paused',
        },
        clientKey
      );
      res.status(403).json({ error: normalMatch.pausedReason });
      return;
    }

    if (normalMatch.matched) {
      clearRateLimit(clientKey);
      const nowIso = new Date().toISOString();
      store.normalLastUsedAt = nowIso;
      await appendLoginAudit(
        store,
        {
          outcome: 'success',
          role: 'user',
          label: 'Normal App',
          detail: 'Normal App daily login verified (24h session)',
        },
        clientKey
      );

      const session = signSessionToken('user', store, { isPrimaryNormal: true });
      setSessionCookie(req, res, session.token);
      res.json({
        ok: true,
        token: session.token,
        expiresAt: session.expiresAt,
        role: 'user' as AuthRole,
        keyLabel: 'Normal App',
        envManaged,
        lockEnabled: store.lockEnabled,
      });
      return;
    }

    // 3. Check Owner-created Extra User Access Keys
    const match = findMatchingUserKey(rawPassword, store);
    if (match.expiredOrPausedReason) {
      recordFailedAttempt(clientKey);
      await appendLoginAudit(
        store,
        {
          outcome: match.expiredOrPausedReason.includes('expire') ? 'expired' : 'paused',
          role: 'user',
          label: 'User Key',
          detail: match.expiredOrPausedReason,
        },
        clientKey
      );
      res.status(403).json({ error: match.expiredOrPausedReason });
      return;
    }

    if (match.key) {
      clearRateLimit(clientKey);
      const nowIso = new Date().toISOString();
      match.key.lastUsedAt = nowIso;
      await appendLoginAudit(
        store,
        {
          outcome: 'success',
          role: 'user',
          label: match.key.label,
          detail: `User key "${match.key.label}" verified (24h session)`,
        },
        clientKey
      );

      const session = signSessionToken('user', store, { userKey: match.key });
      setSessionCookie(req, res, session.token);
      res.json({
        ok: true,
        token: session.token,
        expiresAt: session.expiresAt,
        role: 'user' as AuthRole,
        keyLabel: match.key.label,
        envManaged,
        lockEnabled: store.lockEnabled,
      });
      return;
    }

    recordFailedAttempt(clientKey);
    await appendLoginAudit(
      store,
      {
        outcome: 'wrong_password',
        role: null,
        label: 'App Login',
        detail: 'Wrong password entered',
      },
      clientKey
    );
    res.status(401).json({ error: 'Galat password hai. Sahi Normal ya Owner password daalein.' });
  });

  // 4. Server-side Enforcement Middleware on ALL other /api/* routes
  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/')) {
      next();
      return;
    }
    if (PUBLIC_API_PATHS.has(req.path)) {
      next();
      return;
    }

    // Owner control & audit endpoints ALWAYS require Owner session (even if lockEnabled === false!)
    if (req.path.startsWith('/api/owner/') || req.path === '/api/auth/change-password') {
      if (!requireOwnerSession(req, res)) return;
      next();
      return;
    }

    if (!isOwnerConfigured()) {
      res.status(401).json({ error: 'App setup pending hai. Pehle Owner password set karein.' });
      return;
    }

    const store = getOrCreateStore();

    // If Owner turned the app lock OFF, allow public app API calls while keeping /api/owner/* strictly owner-only
    if (!store.lockEnabled) {
      next();
      return;
    }

    const { token, source } = extractSessionToken(req);
    if (source === 'cookie' && !verifyCsrfForCookieMutation(req)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
    const verified = verifySessionToken(token);
    if (!verified) {
      res.status(401).json({
        error: 'Session expired ya access revoked hai. Password daal kar unlock karein.',
      });
      return;
    }

    next();
  });

  // 5. OWNER CONTROL PANEL ROUTES (Strictly Owner-Only)

  // Get full owner control state + login audit logs
  app.get('/api/owner/settings', (_req, res) => {
    const store = getOrCreateStore();
    res.json(serializeOwnerSettings(store));
  });

  // Toggle App Lock ON/OFF or update custom Lock Screen Message
  app.post('/api/owner/settings', async (req, res) => {
    const body = (req.body || {}) as { lockEnabled?: unknown; lockMessage?: unknown };
    const store = getOrCreateStore();

    if (typeof body.lockEnabled === 'boolean') {
      store.lockEnabled = body.lockEnabled;
    }
    if (typeof body.lockMessage === 'string') {
      const cleaned = body.lockMessage.trim().slice(0, 160);
      store.lockMessage =
        cleaned || 'Ye private research app hai. Access ke liye owner se password lein.';
    }
    store.updatedAt = new Date().toISOString();
    await writeStoredAuth(store);

    res.json({
      ok: true,
      ...serializeOwnerSettings(store),
    });
  });

  // Set, change, pause/resume, or clear Primary Normal App Password (Password 1)
  app.post('/api/owner/normal-password', async (req, res) => {
    const body = (req.body || {}) as {
      action?: 'set' | 'toggle' | 'clear';
      password?: unknown;
    };
    const action = body.action || 'set';
    const store = getOrCreateStore();

    if (action === 'toggle') {
      if (!isNormalPasswordConfigured(store)) {
        res.status(400).json({ error: 'Pehle Normal App Password set karein.' });
        return;
      }
      store.normalActive = !store.normalActive;
      if (!store.normalActive) {
        store.normalPasswordVersion += 1;
      }
      store.updatedAt = new Date().toISOString();
      await writeStoredAuth(store);
      res.json({
        ok: true,
        message: store.normalActive
          ? 'Normal App Password active ho gaya.'
          : 'Normal App Password pause ho gaya aur active sessions logout ho gaye.',
        ...serializeOwnerSettings(store),
      });
      return;
    }

    if (action === 'clear') {
      if (getEnvNormalPassword()) {
        res.status(400).json({
          error:
            'Normal App Password Settings > Secrets (APP_USER_PASSWORD) se set hai. Aap ise Pause kar sakte hain ya Secrets se hata sakte hain.',
        });
        return;
      }
      delete store.normalSalt;
      delete store.normalHash;
      store.normalActive = false;
      store.normalPasswordVersion += 1;
      store.updatedAt = new Date().toISOString();
      await writeStoredAuth(store);
      res.json({
        ok: true,
        message: 'Normal App Password hata diya gaya.',
        ...serializeOwnerSettings(store),
      });
      return;
    }

    // Set or update Normal App Password
    if (getEnvNormalPassword()) {
      res.status(400).json({
        error:
          'Normal App Password abhi Settings > Secrets (APP_USER_PASSWORD) se managed hai. Wahan se badlein ya pause toggle use karein.',
      });
      return;
    }

    const validated = validatePasswordInput(body.password);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    if (verifyOwnerPassword(validated.value)) {
      res.status(400).json({
        error: 'Normal App Password (Password 1), Owner Password (Password 2) se alag hona chahiye.',
      });
      return;
    }

    const dupKey = store.userKeys.some((k) => verifyScryptHash(validated.value, k.salt, k.hash));
    if (dupKey) {
      res.status(409).json({
        error: 'Ye password kisi extra user key me pehle se use ho raha hai. Alag password rakhein.',
      });
      return;
    }

    const { salt, hash } = hashPasswordScrypt(validated.value);
    const nowIso = new Date().toISOString();
    store.normalSalt = salt;
    store.normalHash = hash;
    store.normalActive = true;
    store.normalPasswordVersion += 1;
    store.normalUpdatedAt = nowIso;
    store.updatedAt = nowIso;
    await writeStoredAuth(store);

    res.json({
      ok: true,
      message: 'Normal App Password (Password 1) save ho gaya — din me 1 baar (24h) login chalega.',
      ...serializeOwnerSettings(store),
    });
  });

  // Generate / Rotate Owner-managed CRON_SECRET for POST /api/tick (returns plaintext once)
  app.post('/api/owner/cron-secret/generate', async (_req, res) => {
    if (getEnvCronSecret()) {
      res.status(400).json({
        error:
          'CRON_SECRET abhi Settings > Secrets se set hai. Wahan se badlein ya remove karein.',
      });
      return;
    }

    const rawSecret = crypto.randomBytes(24).toString('base64url');
    const { salt, hash } = hashPasswordScrypt(rawSecret);
    const nowIso = new Date().toISOString();
    const store = getOrCreateStore();
    store.cronSalt = salt;
    store.cronHash = hash;
    store.cronUpdatedAt = nowIso;
    store.updatedAt = nowIso;
    await writeStoredAuth(store);

    res.status(201).json({
      ok: true,
      generatedCronSecret: rawSecret,
      message:
        'Naya CRON_SECRET generate ho gaya. Ise copy karke Cloud Scheduler x-cron-secret header me daalein (ye dubara nahi dikhega).',
      ...serializeOwnerSettings(store),
    });
  });

  // Clear Owner-managed CRON_SECRET hash
  app.post('/api/owner/cron-secret/clear', async (_req, res) => {
    if (getEnvCronSecret()) {
      res.status(400).json({
        error: 'CRON_SECRET Settings > Secrets me set hai — use Settings > Secrets se hatayein.',
      });
      return;
    }

    const store = getOrCreateStore();
    delete store.cronSalt;
    delete store.cronHash;
    delete store.cronUpdatedAt;
    store.updatedAt = new Date().toISOString();
    await writeStoredAuth(store);

    res.json({
      ok: true,
      message: 'Owner-managed CRON_SECRET hata diya gaya.',
      ...serializeOwnerSettings(store),
    });
  });

  // Get Login Audit Logs (Owner-only)
  app.get('/api/owner/login-logs', (_req, res) => {
    const store = getOrCreateStore();
    const logs = store.loginAuditLogs || [];
    res.json({
      summary: buildLoginSummary(logs),
      logs: logs.slice(0, 80),
    });
  });

  // Clear Login Audit Logs (Owner-only)
  app.post('/api/owner/login-logs/clear', async (_req, res) => {
    const store = getOrCreateStore();
    store.loginAuditLogs = [];
    store.updatedAt = new Date().toISOString();
    await writeStoredAuth(store);
    res.json({
      ok: true,
      ...serializeOwnerSettings(store),
    });
  });

  // Create a new User Access Password (e.g. for a friend or shared guest key)
  app.post('/api/owner/keys', async (req, res) => {
    const body = (req.body || {}) as {
      label?: unknown;
      password?: unknown;
      expiresInDays?: unknown;
    };

    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 40) : '';
    if (!label) {
      res.status(400).json({ error: 'User/Pass ka naam (label) daalein (e.g. Guest ya Friend Name).' });
      return;
    }

    const validatedPass = validatePasswordInput(body.password);
    if (!validatedPass.ok) {
      res.status(400).json({ error: validatedPass.error });
      return;
    }

    if (verifyOwnerPassword(validatedPass.value)) {
      res.status(400).json({
        error: 'User password, Owner master password se alag rakhein taaki Owner control safe rahe.',
      });
      return;
    }

    const store = getOrCreateStore();
    if (verifyPrimaryNormalPassword(validatedPass.value, store).matched) {
      res.status(409).json({
        error: 'Ye password pehle se Primary Normal App Password (Password 1) ke liye set hai.',
      });
      return;
    }

    if (store.userKeys.length >= MAX_USER_KEYS) {
      res.status(400).json({ error: `Max ${MAX_USER_KEYS} access passwords allowed hain. Purane delete karein.` });
      return;
    }

    const dup = store.userKeys.some((k) => verifyScryptHash(validatedPass.value, k.salt, k.hash));
    if (dup) {
      res.status(409).json({ error: 'Ye password pehle se kisi aur user key me use ho raha hai.' });
      return;
    }

    let expiresAt: string | undefined;
    if (body.expiresInDays !== undefined && body.expiresInDays !== null && body.expiresInDays !== '') {
      const days = Number(body.expiresInDays);
      if (!Number.isFinite(days) || days < 1 || days > 365) {
        res.status(400).json({ error: 'Expiry days 1 se 365 ke beech hone chahiye (ya blank chhodein).' });
        return;
      }
      expiresAt = new Date(Date.now() + Math.floor(days) * 24 * 60 * 60 * 1000).toISOString();
    }

    const { salt, hash } = hashPasswordScrypt(validatedPass.value);
    const nowIso = new Date().toISOString();
    store.userKeys.unshift({
      id: `uk_${crypto.randomBytes(6).toString('hex')}`,
      label,
      salt,
      hash,
      active: true,
      version: 1,
      createdAt: nowIso,
      expiresAt,
    });
    store.updatedAt = nowIso;
    await writeStoredAuth(store);

    res.status(201).json({
      ok: true,
      ...serializeOwnerSettings(store),
    });
  });

  // Pause / Resume an existing User Access Key
  app.post('/api/owner/keys/:id/toggle', async (req, res) => {
    const keyId = String(req.params.id || '').trim();
    const store = getOrCreateStore();
    const key = store.userKeys.find((k) => k.id === keyId);
    if (!key) {
      res.status(404).json({ error: 'Access key nahi mili.' });
      return;
    }

    key.active = !key.active;
    if (!key.active) {
      key.version += 1;
    }
    store.updatedAt = new Date().toISOString();
    await writeStoredAuth(store);

    res.json({
      ok: true,
      ...serializeOwnerSettings(store),
    });
  });

  // Delete / Revoke a User Access Key permanently
  app.delete('/api/owner/keys/:id', async (req, res) => {
    const keyId = String(req.params.id || '').trim();
    const store = getOrCreateStore();
    const beforeLen = store.userKeys.length;
    store.userKeys = store.userKeys.filter((k) => k.id !== keyId);
    if (store.userKeys.length === beforeLen) {
      res.status(404).json({ error: 'Access key nahi mili.' });
      return;
    }
    store.updatedAt = new Date().toISOString();
    await writeStoredAuth(store);

    res.json({
      ok: true,
      ...serializeOwnerSettings(store),
    });
  });

  // Force Logout All Non-Owner Users Immediately (Normal App + All Extra Keys)
  app.post('/api/owner/logout-all-users', async (_req, res) => {
    const store = getOrCreateStore();
    store.globalUserVersion += 1;
    store.updatedAt = new Date().toISOString();
    await writeStoredAuth(store);

    res.json({
      ok: true,
      message: 'Sabhi Normal App aur non-owner users turant logout ho gaye hain.',
      ...serializeOwnerSettings(store),
    });
  });

  // Change Owner Password (when not managed via APP_ACCESS_PASSWORD env secret)
  app.post('/api/auth/change-password', async (req, res) => {
    if (getEnvPassword()) {
      res.status(400).json({
        error:
          'Owner Master Password Settings > Secrets (APP_ACCESS_PASSWORD) se set hai. Wahan se badlein — aur Normal/User passwords aap yahin Owner Dashboard se jab chahe badal sakte hain.',
      });
      return;
    }

    const store = getOrCreateStore();
    if (!store.ownerSalt || !store.ownerHash) {
      res.status(409).json({ error: 'Owner password record nahi mila.' });
      return;
    }

    const body = (req.body || {}) as { currentPassword?: unknown; newPassword?: unknown };
    const currentPass = typeof body.currentPassword === 'string' ? body.currentPassword.trim() : '';
    if (!currentPass || !verifyOwnerPassword(currentPass)) {
      res.status(401).json({ error: 'Current Owner password galat hai.' });
      return;
    }

    const nextValidated = validatePasswordInput(body.newPassword);
    if (!nextValidated.ok) {
      res.status(400).json({ error: nextValidated.error });
      return;
    }

    if (verifyPrimaryNormalPassword(nextValidated.value, store).matched) {
      res.status(400).json({
        error: 'Naya Owner Password, Normal App Password (Password 1) se alag hona chahiye.',
      });
      return;
    }

    const { salt, hash } = hashPasswordScrypt(nextValidated.value);
    store.ownerSalt = salt;
    store.ownerHash = hash;
    store.ownerTokenVersion += 1;
    store.updatedAt = new Date().toISOString();
    await writeStoredAuth(store);

    const session = signSessionToken('owner', store);
    setSessionCookie(req, res, session.token);
    res.json({
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      message: 'Naya Owner password save ho gaya hai.',
    });
  });
}
