// In-memory Bearer session token manager (never persisted in localStorage or sessionStorage)

type UnauthorizedListener = () => void;

let currentToken: string | null = null;
const unauthorizedListeners = new Set<UnauthorizedListener>();

export function setAuthToken(token: string | null): void {
  currentToken = token && token.trim() ? token.trim() : null;
}

export function getAuthToken(): string | null {
  return currentToken;
}

export function clearAuthToken(): void {
  currentToken = null;
}

export function subscribeUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  currentToken = null;
  for (const listener of unauthorizedListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isHtmlContentType(res: Response): boolean {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return ct.includes('text/html') || ct.includes('application/xhtml+xml');
}

function isTransientProxyStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

export async function authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers || {});
  if (currentToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${currentToken}`);
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'HDResearch');
  }

  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const isApiUrl = urlStr.includes('/api/');
  const method = (init?.method || 'GET').toUpperCase();
  const canRetryTransient = isApiUrl && (method === 'GET' || method === 'HEAD');
  const maxAttempts = canRetryTransient ? 3 : 1;

  let response: Response | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    response = await fetch(input, {
      ...init,
      credentials: 'include',
      headers,
    });

    const gotHtmlOrProxyErr =
      isApiUrl && (isHtmlContentType(response) || isTransientProxyStatus(response.status));
    if (!gotHtmlOrProxyErr || attempt === maxAttempts - 1) {
      break;
    }
    await sleepWithAbort(900 * (attempt + 1), init?.signal);
  }

  const finalRes = response!;
  const isPublicAuth =
    urlStr.includes('/api/auth/login') ||
    urlStr.includes('/api/auth/setup') ||
    urlStr.includes('/api/auth/status');

  if (finalRes.status === 401 && !isPublicAuth) {
    notifyUnauthorized();
  }

  // Never let an unexpected HTML gateway/SPA page crash caller's res.json() with "Unexpected token '<'"
  if (isApiUrl && isHtmlContentType(finalRes)) {
    const safeStatus = finalRes.ok ? 503 : finalRes.status;
    return new Response(
      JSON.stringify({
        error:
          safeStatus === 404
            ? 'API endpoint server par nahi mila (404). App refresh karke dobara try karein.'
            : 'Server abhi start / sync ho raha hai — 2–3 second baad retry karein.',
      }),
      {
        status: safeStatus,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }
    );
  }

  return finalRes;
}
