// Thin wrappers over `/api/auth/api-keys*` and `/api/admin/api-keys*` plus the pure helpers of the API keys UI. Relative imports only (ruling R4).
import { PERMISSIONS, type Permission } from '@opencloudcms/schema';
import { api } from './api';

export interface ApiKeyView {
  id: string;
  name: string;
  prefix: string;
  /** `null` means every permission of the owner. */
  permissions: Permission[] | null;
  allowPublish: boolean;
  allowDelete: boolean;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export type AdminApiKeyView = ApiKeyView & { userId: string; userEmail: string };

export type ExpiryDays = 7 | 30 | 90 | 365 | null;
export const EXPIRY_OPTIONS: readonly ExpiryDays[] = [7, 30, 90, 365, null];
export const DEFAULT_EXPIRY: ExpiryDays = 90;

export interface CreateApiKeyInput {
  name: string;
  permissions?: Permission[] | null;
  allowPublish?: boolean;
  allowDelete?: boolean;
  expiresInDays?: ExpiryDays;
}

const mine = '/api/auth/api-keys';
const all = '/api/admin/api-keys';

export const listApiKeys = () => api<{ data: ApiKeyView[] }>(mine).then((r) => r.data);

export const createApiKey = (input: CreateApiKeyInput) =>
  api<ApiKeyView & { token: string }>(mine, { method: 'POST', json: input });

export const revokeApiKey = (id: string) => api<void>(`${mine}/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const listAllApiKeys = () => api<{ data: AdminApiKeyView[] }>(all).then((r) => r.data);

export const revokeUserApiKeys = (userId: string) =>
  api<{ revoked: number }>(`/api/admin/users/${encodeURIComponent(userId)}/api-keys`, { method: 'DELETE' });

/** The caller's own permissions, in catalog order: a key can only hold what its owner holds. */
export function grantablePermissions(own: readonly Permission[]): Permission[] {
  const has = new Set<string>(own);
  return PERMISSIONS.filter((p) => has.has(p));
}

/** Env variable the `.mcp.json` snippet reads the key from (the token itself never goes into the file). */
export const MCP_API_KEY_ENV = 'OPENCLOUDCMS_API_KEY';

/** Shell line that exports a freshly created key for the MCP client. */
export function mcpEnvLine(token: string): string {
  return `export ${MCP_API_KEY_ENV}=${token}`;
}

/** Ready-to-paste `.mcp.json` block; it references the key through `${OPENCLOUDCMS_API_KEY}`, never the raw token. */
export function mcpConfigSnippet(publicUrl: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        opencloudcms: {
          type: 'http',
          url: `${publicUrl.replace(/\/+$/, '')}/api/mcp`,
          headers: { Authorization: `Bearer \${${MCP_API_KEY_ENV}}` },
        },
      },
    },
    null,
    2,
  );
}

export function keyStatus(k: Pick<ApiKeyView, 'revokedAt' | 'expiresAt'>, now: Date): 'active' | 'expired' | 'revoked' {
  if (k.revokedAt) return 'revoked';
  if (k.expiresAt && new Date(k.expiresAt).getTime() <= now.getTime()) return 'expired';
  return 'active';
}

/** Request value of `permissions`: `null` (all of the owner's) when "all" is on, otherwise the chosen subset in catalog order. */
export function permissionsPayload(all: boolean, selected: readonly Permission[]): Permission[] | null {
  if (all) return null;
  const has = new Set<string>(selected);
  return PERMISSIONS.filter((p) => has.has(p));
}
