import { LIMITS } from './config';
import type { Callback } from './types';

export interface HttpRequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  data?: unknown;
  timeoutMs?: number;
}

export function httpJson<T>(opts: HttpRequestOptions, cb: Callback<T>): void {
  const hasData = opts.data !== undefined;
  $.ajax({
    url: opts.url,
    type: opts.method,
    dataType: 'json',
    timeout: opts.timeoutMs ?? LIMITS.REQUEST_TIMEOUT_MS,
    headers: opts.headers,
    contentType: hasData ? 'application/json' : undefined,
    data: hasData ? JSON.stringify(opts.data) : undefined,
    success(data: T): void {
      cb(null, data);
    },
    error(xhr?: { status?: number } | null): void {
      const status = xhr?.status ?? 0;
      cb({ status, message: 'HTTP ' + status });
    },
  });
}
