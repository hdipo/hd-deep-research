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

export async function authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers || {});
  if (currentToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${currentToken}`);
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'HDResearch');
  }

  const response = await fetch(input, {
    ...init,
    credentials: 'include',
    headers,
  });

  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const isPublicAuth =
    urlStr.includes('/api/auth/login') ||
    urlStr.includes('/api/auth/setup') ||
    urlStr.includes('/api/auth/status');

  if (response.status === 401 && !isPublicAuth) {
    notifyUnauthorized();
  }

  return response;
}
