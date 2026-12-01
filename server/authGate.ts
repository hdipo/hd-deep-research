import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type express from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const AUTH_STORE_PATH = path.resolve(DATA_DIR, 'app-auth.json');

// Ephemeral in-memory fallback signing secret when SESSION_SECRET env var is unset
const SIGNING_KEY = process.env.SESSION_SECRET?.trim()
  ? crypto.createHash('sha256').update(process.env.SESSION_SECRET.trim()).digest()
  : crypto.randomBytes(32);

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (once-a-day login)
const TOKEN_TTL_SECONDS = 24 * 60 * 60;
const SESSION_COOKIE_NAME = 'hd_session';
const RATE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const RATE_MAX_ATTEMPTS = 10;
const MAX_USER_KEYS = 30;

export type AuthRole = 'owner' | 'user';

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
  lockEnabled: boolean;
  lockMessage: string;
  globalUserVersion: number;
  userKeys: UserAccessKeyRecord[];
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

function defaultStore(): StoredAuthRecord {
  const now = new Date().toISOString();
  return {
    ownerTokenVersion: 1,
    lockEnabled: true,
    lockMessage: 'Ye private research app hai. Access ke liye owner se password lein.',
    globalUserVersion: 1,
    userKeys: [],
    createdAt: now,
    updatedAt: now,
  };
}

function readStoredAuth(): StoredAuthRecord | null {
  try {
    if (!fs.existsSync(AUTH_STORE_PATH)) return null;
    const raw = fs.readFileSync(AUTH_STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoredAuthRecord> & {
      // Backwards-compatible migration from earlier { salt, hash, tokenVersion } format
      salt?: string;
      hash?: string;
      tokenVersion?: number;
    };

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

    const base = defaultStore();
    return {
      ownerSalt,
      ownerHash,
      ownerTokenVersion,
      lockEnabled: typeof parsed.lockEnabled === 'boolean' ? parsed.lockEnabled : true,
      lockMessage:
        typeof parsed.lockMessage === 'string' && parsed.lockMessage.trim()
          ? parsed.lockMessage.trim().slice(0, 160)
          : base.lockMessage,
      globalUserVersion: Number.isFinite(parsed.globalUserVersion)
        ? Number(parsed.globalUserVersion)
        : 1,
      userKeys,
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

function writeStoredAuth(record: StoredAuthRecord): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpPath = `${AUTH_STORE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, AUTH_STORE_PATH);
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

function isOwnerConfigured(): boolean {
  if (getEnvPassword()) return true;
  const stored = readStoredAuth();
  return Boolean(stored?.ownerSalt && stored?.ownerHash);
}

function verifyOwnerPassword(inputPassword: string): boolean {
  const envPass = getEnvPassword();
  if (envPass) {
    // Compare SHA-256 digests so timing never leaks password length
    const a = crypto.createHash('sha256').update(inputPassword).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }

  const stored = readStoredAuth();
  if (!stored?.ownerSalt || !stored?.ownerHash) return false;
  return verifyScryptHash(inputPassword, stored.ownerSalt, stored.ownerHash);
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

function signSessionToken(
  role: AuthRole,
  store: StoredAuthRecord,
  userKey?: UserAccessKeyRecord
): { token: string; expiresAt: string } {
  const now = Date.now();
  const exp = now + TOKEN_TTL_MS;
  const payload: VerifiedTokenPayload & { jti: string } = {
    sub: role,
    ...(role === 'user' && userKey
      ? { keyId: userKey.id, keyLabel: userKey.label, keyVer: userKey.version }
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

    // User role token must match active globalUserVersion + active non-expired key
    if (decoded.userVer !== store.globalUserVersion) return null;
    if (!decoded.keyId) return null;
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

function setSessionCookie(req: express.Request, res: express.Response, token: string): void {
  const https = isHttpsRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${TOKEN_TTL_SECONDS}`,
    'HttpOnly',
    ...(https ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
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
    ...(https ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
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

  // Custom header set by SPA fetch client cannot be forged cross-site without CORS preflight approval
  const customHeader = String(req.headers['x-requested-with'] || '').trim();
  if (customHeader === 'HDResearch') return true;

  // Fallback: verify Origin host matches X-Forwarded-Host or Host
  const origin = req.headers.origin;
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (typeof origin === 'string' && origin && hostHeader) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost === hostHeader) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function getClientKey(req: express.Request): string {
  const xff = req.headers['x-forwarded-for'];
  const firstIp = Array.isArray(xff)
    ? xff[0]
    : typeof xff === 'string'
      ? xff.split(',')[0]
      : req.ip || req.socket.remoteAddress || 'unknown';
  return String(firstIp).trim().slice(0, 64);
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

function serializeOwnerSettings(store: StoredAuthRecord) {
  return {
    envManaged: Boolean(getEnvPassword()),
    lockEnabled: store.lockEnabled,
    lockMessage: store.lockMessage,
    activeKeysCount: store.userKeys.filter((k) => k.active).length,
    userKeys: store.userKeys.map((k) => ({
      id: k.id,
      label: k.label,
      active: k.active,
      createdAt: k.createdAt,
      expiresAt: k.expiresAt || null,
      lastUsedAt: k.lastUsedAt || null,
    })),
  };
}

function requireOwnerSession(
  req: express.Request,
  res: express.Response
): VerifiedTokenPayload | null {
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
      lockEnabled: store.lockEnabled,
      lockMessage: store.lockMessage,
      authenticated: Boolean(verified),
      role: verified?.sub || null,
      keyLabel: verified?.keyLabel || null,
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

  // 2. First-Run One-Time Owner Password Setup (locks itself once claimed or when env var is set)
  app.post('/api/auth/setup', (req, res) => {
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

    const body = (req.body || {}) as { password?: unknown };
    const validated = validatePasswordInput(body.password);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const { salt, hash } = hashPasswordScrypt(validated.value);
    const nowIso = new Date().toISOString();
    const nextStore: StoredAuthRecord = {
      ...(existing || defaultStore()),
      ownerSalt: salt,
      ownerHash: hash,
      ownerTokenVersion: 1,
      lockEnabled: true,
      updatedAt: nowIso,
    };
    writeStoredAuth(nextStore);

    const session = signSessionToken('owner', nextStore);
    setSessionCookie(req, res, session.token);
    res.status(201).json({
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      role: 'owner' as AuthRole,
      envManaged: false,
      lockEnabled: nextStore.lockEnabled,
    });
  });

  // 3. Login (accepts either Owner Master Password OR any active User Access Password created by Owner)
  app.post('/api/auth/login', (req, res) => {
    const envManaged = Boolean(getEnvPassword());
    if (!isOwnerConfigured()) {
      res.status(409).json({
        error: 'Abhi koi Owner password set nahi hai. Pehle Owner password set karein.',
      });
      return;
    }

    const clientKey = getClientKey(req);
    const rate = checkRateLimit(clientKey);
    if (!rate.allowed) {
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
      res.status(401).json({ error: 'Galat password hai. Sahi password daalein.' });
      return;
    }

    const store = getOrCreateStore();

    // Check Owner Master Password first
    if (verifyOwnerPassword(rawPassword)) {
      clearRateLimit(clientKey);
      const session = signSessionToken('owner', store);
      setSessionCookie(req, res, session.token);
      res.json({
        ok: true,
        token: session.token,
        expiresAt: session.expiresAt,
        role: 'owner' as AuthRole,
        envManaged,
        lockEnabled: store.lockEnabled,
      });
      return;
    }

    if (ownerOnly) {
      recordFailedAttempt(clientKey);
      res.status(401).json({ error: 'Galat Owner password hai.' });
      return;
    }

    // Check Owner-created User Access Keys
    const match = findMatchingUserKey(rawPassword, store);
    if (match.expiredOrPausedReason) {
      recordFailedAttempt(clientKey);
      res.status(403).json({ error: match.expiredOrPausedReason });
      return;
    }

    if (match.key) {
      clearRateLimit(clientKey);
      match.key.lastUsedAt = new Date().toISOString();
      store.updatedAt = match.key.lastUsedAt;
      writeStoredAuth(store);

      const session = signSessionToken('user', store, match.key);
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
    res.status(401).json({ error: 'Galat password hai. Owner se sahi password lein.' });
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

    // Owner control endpoints ALWAYS require Owner session (even if lockEnabled === false!)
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

  // Get full owner control state
  app.get('/api/owner/settings', (_req, res) => {
    const store = getOrCreateStore();
    res.json(serializeOwnerSettings(store));
  });

  // Toggle App Lock ON/OFF or update custom Lock Screen Message
  app.post('/api/owner/settings', (req, res) => {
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
    writeStoredAuth(store);

    res.json({
      ok: true,
      ...serializeOwnerSettings(store),
    });
  });

  // Create a new User Access Password (e.g. for a friend or shared guest key)
  app.post('/api/owner/keys', (req, res) => {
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
    if (store.userKeys.length >= MAX_USER_KEYS) {
      res.status(400).json({ error: `Max ${MAX_USER_KEYS} access passwords allowed hain. Purane delete karein.` });
      return;
    }

    // Prevent duplicate user password collision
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
    writeStoredAuth(store);

    res.status(201).json({
      ok: true,
      ...serializeOwnerSettings(store),
    });
  });

  // Pause / Resume or Update Password of an existing User Access Key
  app.post('/api/owner/keys/:id/toggle', (req, res) => {
    const keyId = String(req.params.id || '').trim();
    const store = getOrCreateStore();
    const key = store.userKeys.find((k) => k.id === keyId);
    if (!key) {
      res.status(404).json({ error: 'Access key nahi mili.' });
      return;
    }

    key.active = !key.active;
    if (!key.active) {
      // Increment version so active sessions using this key are kicked immediately
      key.version += 1;
    }
    store.updatedAt = new Date().toISOString();
    writeStoredAuth(store);

    res.json({
      ok: true,
      ...serializeOwnerSettings(store),
    });
  });

  // Delete / Revoke a User Access Key permanently
  app.delete('/api/owner/keys/:id', (req, res) => {
    const keyId = String(req.params.id || '').trim();
    const store = getOrCreateStore();
    const beforeLen = store.userKeys.length;
    store.userKeys = store.userKeys.filter((k) => k.id !== keyId);
    if (store.userKeys.length === beforeLen) {
      res.status(404).json({ error: 'Access key nahi mili.' });
      return;
    }
    store.updatedAt = new Date().toISOString();
    writeStoredAuth(store);

    res.json({
      ok: true,
      ...serializeOwnerSettings(store),
    });
  });

  // Force Logout All Non-Owner Users Immediately
  app.post('/api/owner/logout-all-users', (_req, res) => {
    const store = getOrCreateStore();
    store.globalUserVersion += 1;
    store.updatedAt = new Date().toISOString();
    writeStoredAuth(store);

    res.json({
      ok: true,
      message: 'Sabhi non-owner users turant logout ho gaye hain.',
      ...serializeOwnerSettings(store),
    });
  });

  // Change Owner Password (when not managed via APP_ACCESS_PASSWORD env secret)
  app.post('/api/auth/change-password', (req, res) => {
    if (getEnvPassword()) {
      res.status(400).json({
        error:
          'Owner Master Password Settings > Secrets (APP_ACCESS_PASSWORD) se set hai. Wahan se badlein — aur user passwords aap yahin Owner Control Panel se jab chahe badal sakte hain.',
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

    const { salt, hash } = hashPasswordScrypt(nextValidated.value);
    store.ownerSalt = salt;
    store.ownerHash = hash;
    store.ownerTokenVersion += 1;
    store.updatedAt = new Date().toISOString();
    writeStoredAuth(store);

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
