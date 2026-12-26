import { LIMITS } from './config';
import type { Callback } from './types';

export interface HttpRequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  data?: unknown;
  timeoutMs?: number;
  onEtag?: (etag: string | null) => void;
  finalHistoryMutation?: boolean;
}

export function httpJson<T>(opts: HttpRequestOptions, cb: Callback<T>): void {
  const hasData = opts.data !== undefined;
  let finished = false;
  const error = (xhr?: { status?: number } | null): void => {
    if (finished) return;
    finished = true;
    const status = xhr?.status ?? 0;
    cb({ status, message: 'HTTP ' + status });
  };
  try {
    $.ajax({
      url: opts.url,
      type: opts.method,
      dataType: 'json',
      timeout: opts.timeoutMs ?? LIMITS.REQUEST_TIMEOUT_MS,
      headers: opts.headers,
      contentType: hasData ? 'application/json' : undefined,
      data: hasData ? JSON.stringify(opts.data) : undefined,
      success(data: T, _status: string, xhr?: { getResponseHeader?: (name: string) => string | null }): void {
        if (finished) return;
        finished = true;
        if (opts.onEtag) {
          let etag: string | null = null;
          try { if (xhr && xhr.getResponseHeader) etag = xhr.getResponseHeader('ETag'); } catch { /* Fail closed. */ }
          opts.onEtag(etag);
        }
        cb(null, data);
      },
      error,
    });
  } catch (exception) {
    if (finished) throw exception;
    error();
  }
}
