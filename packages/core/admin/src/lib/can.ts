import type { Permission } from '@opencloudcms/schema';
import { useAuth } from '../auth/AuthContext';
import { customerItems, settingsItems } from '../navigation';
import type { RouteId } from '../router/match';

/** True when the effective permission list holds `p`. Pure. */
export function can(perms: readonly string[], p: Permission): boolean {
  return perms.includes(p);
}

/** `can` bound to the signed-in user (`/api/auth/me`). Must run inside AuthGate. */
export function useCan(): (p: Permission) => boolean {
  const { user } = useAuth();
  return (p) => can(user.permissions, p);
}

const ROUTE_PERMISSIONS: Partial<Record<RouteId, Permission>> = {
  settingsUsers: 'settings.users',
  settingsGroups: 'settings.groups',
  settingsContentTypes: 'settings.content-types',
  settingsContentTypeNew: 'settings.content-types',
  settingsContentTypeDetail: 'settings.content-types',
  settingsContentTypeEdit: 'settings.content-types',
  settingsContentGroups: 'settings.content-types',
  settingsLanguages: 'settings.languages',
  settingsCustomerSignIn: 'settings.customer-auth',
  settingsCors: 'settings.cors',
  settingsBlocks: 'settings.content-types',
  settingsTheme: 'settings.content-types',
  blockEditor: 'settings.content-types',
  content: 'content.read',
  contentNew: 'content.create',
  contentDetail: 'content.read',
  contentEdit: 'content.update',
  assets: 'content.read',
  pages: 'content.read',
  pageEditor: 'content.read',
  customers: 'customers.read',
};

/** The permission a route needs; `undefined` means any signed-in user. */
export function routePermission(id: RouteId): Permission | undefined {
  return ROUTE_PERMISSIONS[id];
}

/** Settings items the user may open; empty means the caller hides the whole Settings group. */
export function visibleSettingsItems<T extends { permission?: Permission }>(items: readonly T[], perms: readonly string[]): T[] {
  return items.filter((i) => !i.permission || can(perms, i.permission));
}

export type LandingState = 'content' | 'settings' | 'forbidden';

/** What Home shows: the content list, a Settings welcome, or the forbidden notice. */
export function landingState(perms: readonly string[]): LandingState {
  if (can(perms, 'content.read')) return 'content';
  return visibleSettingsItems([...settingsItems, ...customerItems], perms).length > 0 ? 'settings' : 'forbidden';
}
