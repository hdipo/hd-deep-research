export interface RuntimeErrorRecord {
  id: string;
  at: string;
  method: string;
  path: string;
  statusCode: number;
  source: 'api' | 'server' | 'unhandled';
  message: string;
}

const MAX_ERRORS = 60;
const runtimeErrors: RuntimeErrorRecord[] = [];
let errorSeq = 1;

function sanitizeErrorText(input: unknown): string {
  const raw =
    input instanceof Error
      ? input.message
      : typeof input === 'string'
        ? input
        : String(input || 'Unknown runtime error');
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/(api[_-]?key|token|password|secret)=[^&\s]+/gi, '$1=[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .slice(0, 260);
}

function sanitizeRoutePath(rawPath: string): string {
  return String(rawPath || '/')
    .split('?')[0]
    .slice(0, 120);
}

export function recordRuntimeError(params: {
  method?: string;
  path?: string;
  statusCode?: number;
  source?: 'api' | 'server' | 'unhandled';
  message: unknown;
}): void {
  const entry: RuntimeErrorRecord = {
    id: `err_${Date.now()}_${errorSeq++}`,
    at: new Date().toISOString(),
    method: String(params.method || 'GET').toUpperCase().slice(0, 10),
    path: sanitizeRoutePath(params.path || '/'),
    statusCode: Number.isFinite(params.statusCode) ? Number(params.statusCode) : 500,
    source: params.source || 'api',
    message: sanitizeErrorText(params.message),
  };
  runtimeErrors.unshift(entry);
  if (runtimeErrors.length > MAX_ERRORS) {
    runtimeErrors.length = MAX_ERRORS;
  }
}

export function getRuntimeErrors(): RuntimeErrorRecord[] {
  return [...runtimeErrors];
}

export function clearRuntimeErrors(): void {
  runtimeErrors.length = 0;
}
