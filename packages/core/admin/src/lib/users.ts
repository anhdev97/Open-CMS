// Thin wrappers over `/api/admin/users*` and `/api/auth/password`. Relative imports only (ruling R4).
import { t } from '../i18n';
import { api } from './api';
import { ApiError } from './api-error';

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  status: 'active' | 'disabled' | string;
  /** Sorted by key. */
  groups: Array<{ id: string; key: string; name: string }>;
  lastLoginAt: string | null;
  identities: Array<{ id: string; provider: string; subject: string; email: string | null }>;
}

export interface UserActions {
  canDelete: boolean;
  canDisable: boolean;
  canEnable: boolean;
}

/** Which row actions apply: no delete on your own row, disable only when active, enable only when disabled. */
export function userActions(row: Pick<AdminUser, 'id' | 'status'>, me: { id: string }): UserActions {
  return {
    canDelete: row.id !== me.id,
    canDisable: row.status === 'active',
    canEnable: row.status === 'disabled',
  };
}

/** Key of the system group whose members are super admins (`SUPER_ADMIN_GROUP` in oauth2). */
const SUPER_ADMIN_GROUP = 'super-admin';

/**
 * Ruling R7(b), as the API applies it to revoking another user's API keys: only a super admin may act on a super
 * admin's row (the server answers 403 otherwise, so the action is hidden).
 */
export function canManageUserKeys(row: Pick<AdminUser, 'groups'>, me: { isSuperAdmin: boolean }): boolean {
  return me.isSuperAdmin || !row.groups.some((g) => g.key === SUPER_ADMIN_GROUP);
}

const base = '/api/admin/users';

export const listUsers = () => api<{ data: AdminUser[] }>(base).then((r) => r.data);

export const createUser = (input: { email: string; name: string; password?: string; groupIds: string[] }) =>
  api<{ data: AdminUser }>(base, { method: 'POST', json: input }).then((r) => r.data);

export const setUserGroups = (id: string, groupIds: string[]) =>
  api<{ data: AdminUser }>(`${base}/${id}`, { method: 'PATCH', json: { groupIds } }).then((r) => r.data);

export const setUserStatus = (id: string, status: 'active' | 'disabled') =>
  api<{ data: AdminUser }>(`${base}/${id}`, { method: 'PATCH', json: { status } }).then((r) => r.data);

export const resetUserPassword = (id: string, password: string) =>
  api<void>(`${base}/${id}/password`, { method: 'POST', json: { password } });

export const deleteUser = (id: string) => api<void>(`${base}/${id}`, { method: 'DELETE' });

export const unlinkIdentity = (id: string, identityId: string) =>
  api<void>(`${base}/${id}/identities/${identityId}`, { method: 'DELETE' });

export const changePassword = (currentPassword: string, newPassword: string) =>
  api<void>('/api/auth/password', { method: 'POST', json: { currentPassword, newPassword } });

const KNOWN_ERRORS = ['last_super_admin', 'email_taken', 'forbidden', 'not_found', 'weak_password'];

/** The active-locale message for a known user-management error code; any other error keeps its own message. */
export function userErrorMessage(err: unknown): string {
  if (err instanceof ApiError && KNOWN_ERRORS.includes(err.code)) return t(`users.errors.${err.code}`);
  return err instanceof Error ? err.message : String(err);
}

/** Same error with a known code's active-locale message; keeps status, issues and retryAfterSec. Other errors pass through. */
export function userError(err: unknown): Error {
  if (err instanceof ApiError && KNOWN_ERRORS.includes(err.code)) {
    return new ApiError(err.status, err.code, userErrorMessage(err), err.issues, err.retryAfterSec);
  }
  return err instanceof Error ? err : new Error(String(err));
}
