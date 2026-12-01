// Thin wrappers over `/api/admin/cors-origins*`. Relative imports only (ruling R4).
import { t } from '../i18n';
import { api } from './api';
import { ApiError } from './api-error';

export interface CorsOrigin {
  id: string;
  origin: string;
  label: string;
  allowContent: boolean;
  allowCustomer: boolean;
  redirectUris: string[];
}

export interface CorsOriginInput {
  origin: string;
  label?: string;
  allowContent?: boolean;
  allowCustomer?: boolean;
  redirectUris?: string[];
}

export interface CorsOriginsResponse {
  /** Origins stored in the database: editable here. */
  data: CorsOrigin[];
  /** Origins from `cors.origins` in code: content scope, read-only. */
  config: string[];
}

const base = '/api/admin/cors-origins';

export const fetchCorsOrigins = () => api<CorsOriginsResponse>(base);

export const createCorsOrigin = (input: CorsOriginInput) =>
  api<{ data: CorsOrigin }>(base, { method: 'POST', json: input }).then((r) => r.data);

export const updateCorsOrigin = (id: string, patch: Partial<CorsOriginInput>) =>
  api<{ data: CorsOrigin }>(`${base}/${id}`, { method: 'PATCH', json: patch }).then((r) => r.data);

export const deleteCorsOrigin = (id: string) => api<void>(`${base}/${id}`, { method: 'DELETE' });

/** One redirect URI per line (commas and blank lines tolerated); de-duplicated, in order. */
export function parseRedirectUris(text: string): string[] {
  return [...new Set(text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean))];
}

const KNOWN_ERRORS = ['invalid_origin', 'invalid_redirect_uri', 'origin_taken', 'forbidden', 'not_found'];

/** Same error with a known code's active-locale message (status, code and issues kept); other errors pass through. */
export function corsError(err: unknown): Error {
  if (err instanceof ApiError && KNOWN_ERRORS.includes(err.code)) {
    return new ApiError(err.status, err.code, t(`corsSettings.errors.${err.code}`), err.issues, err.retryAfterSec);
  }
  return err instanceof Error ? err : new Error(String(err));
}
