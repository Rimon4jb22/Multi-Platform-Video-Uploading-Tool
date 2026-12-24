const API_ROOT = '/api/';

interface ErrorDetails {
  message: string;
  code: string;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(message: string, code: string, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

function csrfToken(): string {
  return document.cookie
    .split('; ')
    .find((part) => part.startsWith('csrftoken='))
    ?.split('=')[1] ?? '';
}

function formatFieldName(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .replace(/^./, character => character.toUpperCase());
}

function extractResponseMessage(payload: unknown): string {
  if (typeof payload === 'string') return payload.trim();
  if (Array.isArray(payload)) return payload.map(extractResponseMessage).filter(Boolean).join(' ');
  if (!payload || typeof payload !== 'object') return '';

  const record = payload as Record<string, unknown>;
  for (const key of ['detail', 'message', 'error', 'non_field_errors']) {
    if (key in record) {
      const message = extractResponseMessage(record[key]);
      if (message) return message;
    }
  }

  return Object.entries(record)
    .filter(([key]) => !['code', 'error_code', 'request_id'].includes(key.toLowerCase()))
    .map(([key, value]) => {
      const message = extractResponseMessage(value);
      return message ? `${formatFieldName(key)}: ${message}` : '';
    })
    .filter(Boolean)
    .join(' · ');
}

function statusMessage(status: number): string {
  if (status === 400) return 'The server rejected the submitted fields, destination, or schedule. Review the form values.';
  if (status === 401) return 'Your sign-in is missing or expired. Sign in again.';
  if (status === 403) return 'Your account does not have permission to do this.';
  if (status === 404) return 'The selected item or requested API route does not exist.';
  if (status === 409) return 'The saved data changed while you were editing. Refresh the page and retry.';
  if (status === 413) return 'The selected upload exceeds the server file-size limit.';
  if (status === 415) return 'The selected file format is not accepted by this field.';
  if (status === 429) return 'The server rate limit was reached. Wait before retrying.';
  if (status >= 500) return 'Server encountered an unexpected error. Please try again.';
  return `The server rejected this request with HTTP ${status}. Check the form and account permissions.`;
}

function responseCode(payload: unknown, status: number): string {
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    const value = record.error_code ?? record.code;
    if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(value)) return value;
  }
  return `SMP-HTTP-${status}`;
}

export function formatError(error: unknown, fallback = 'The application could not process this operation. Check the error details and retry.'): ErrorDetails {
  if (error instanceof ApiError) return { message: error.message || fallback, code: error.code };
  if (error instanceof Error && error.message.trim()) {
    return { message: error.message.trim(), code: 'SMP-CLIENT-ERROR' };
  }
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message?: unknown }).message || '').trim();
    if (message) return { message, code: 'SMP-CLIENT-ERROR' };
  }
  return { message: fallback, code: 'SMP-UNKNOWN-ERROR' };
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!(options.body instanceof FormData) && options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.method && !['GET', 'HEAD', 'OPTIONS'].includes(options.method.toUpperCase())) {
    headers.set('X-CSRFToken', decodeURIComponent(csrfToken()));
  }

  let response: Response;
  try {
    response = await fetch(`${API_ROOT}${path}`, {
      ...options,
      headers,
      credentials: 'same-origin'
    });
  } catch {
    throw new ApiError(
      'Could not connect to the application server. Check that it is running, then retry.',
      'SMP-NETWORK-ERROR'
    );
  }

  if (response.status === 204) return undefined as T;

  const rawBody = await response.text().catch(() => '');
  let payload: unknown = null;
  if (rawBody.trim()) {
    try {
      payload = JSON.parse(rawBody);
    } catch {

    }
  }

  if (!response.ok) {
    const message = extractResponseMessage(payload) || statusMessage(response.status);
    throw new ApiError(message, responseCode(payload, response.status), response.status);
  }

  if (!rawBody.trim()) return undefined as T;
  if (payload === null) {
    throw new ApiError('The server returned an unreadable response. Retry, and share the error code if it continues.', 'SMP-INVALID-RESPONSE', response.status);
  }
  return payload as T;
}

interface UploadProgress {
  loadedBytes: number;
  totalBytes: number | null;
}

export function apiUpload<T>(
  path: string,
  body: FormData,
  onProgress?: (progress: UploadProgress) => void,
  method: 'POST' | 'PATCH' | 'PUT' = 'POST'
): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(method, `${API_ROOT}${path}`);
    request.withCredentials = true;
    request.setRequestHeader('X-CSRFToken', decodeURIComponent(csrfToken()));
    request.upload.addEventListener('progress', event => {
      onProgress?.({ loadedBytes: event.loaded, totalBytes: event.lengthComputable ? event.total : null });
    });
    request.addEventListener('load', () => {
      if (request.status === 204) {
        resolve(undefined as T);
        return;
      }

      let payload: unknown = null;
      if (request.responseText.trim()) {
        try { payload = JSON.parse(request.responseText); }
        catch {  }
      }
      if (request.status < 200 || request.status >= 300) {
        reject(new ApiError(extractResponseMessage(payload) || statusMessage(request.status), responseCode(payload, request.status), request.status));
        return;
      }
      if (!request.responseText.trim()) {
        resolve(undefined as T);
        return;
      }
      if (payload === null) {
        reject(new ApiError('The server returned an unreadable response. Retry, and share the error code if it continues.', 'SMP-INVALID-RESPONSE', request.status));
        return;
      }
      resolve(payload as T);
    });
    request.addEventListener('error', () => reject(new ApiError(
      'Could not connect to the application server. Check that it is running, then retry.',
      'SMP-NETWORK-ERROR'
    )));
    request.addEventListener('abort', () => reject(new ApiError('The upload was canceled before the server received the package.', 'SMP-UPLOAD-CANCELED')));
    request.send(body);
  });
}

export function jsonBody(value: unknown): string {
  return JSON.stringify(value);
}

export async function apiList<T>(path: string): Promise<T[]> {
  const results: T[] = [];
  const visited = new Set<string>();
  let pagePath = path;

  while (pagePath) {
    if (visited.has(pagePath)) {
      throw new ApiError('The server repeated a list page while loading workspace data.', 'SMP-PAGINATION-LOOP');
    }
    visited.add(pagePath);

    const page = await api<T[] | { results: T[]; next: string | null }>(pagePath);
    if (Array.isArray(page)) return results.concat(page);
    if (!page || !Array.isArray(page.results)) {
      throw new ApiError('The server returned an invalid list page.', 'SMP-INVALID-LIST-RESPONSE');
    }
    results.push(...page.results);
    if (!page.next) return results;

    const nextUrl = new URL(page.next, window.location.origin);
    if (nextUrl.origin !== window.location.origin || !nextUrl.pathname.startsWith(API_ROOT)) {
      throw new ApiError('The server returned an unsafe list-page link.', 'SMP-INVALID-PAGINATION-LINK');
    }
    pagePath = `${nextUrl.pathname.slice(API_ROOT.length)}${nextUrl.search}`;
  }

  return results;
}
