import { Inject, Injectable } from '@nestjs/common';
import { ApiKeyService } from '../api-keys/api-key.service';
import { AuthError } from '../errors';
import { UserService } from '../users/user.service';
import type { RequestApiKey } from './api-key-auth.decorator';
import type { RequestUser } from './current-user.decorator';
import type { AuthenticatedRequest } from './session-auth.service';

export type ApiKeyRequest = AuthenticatedRequest & { apiKey?: RequestApiKey };

/** `Authorization: Bearer <token>` → the token; undefined for any other (or a missing) header. */
function bearerOf(req: AuthenticatedRequest): string | undefined {
  const raw = req.headers.authorization;
  const h = Array.isArray(raw) ? raw[0] : raw;
  if (!h) return undefined;
  const m = /^Bearer\s+(\S+)$/i.exec(h.trim());
  return m?.[1];
}

/**
 * Authenticates an `@ApiKeyAuth()` request by its personal API key (spec 2026-12-06 Part 2, D4): the key must be
 * live (not revoked, not expired), its user active; `permissions` = the user's current permissions ∩ the key's
 * (null = all of the user's), recomputed per request. Cookies are never read. Every failure is the same 401.
 */
@Injectable()
export class ApiKeyAuthenticator {
  constructor(
    @Inject(ApiKeyService) private readonly keys: ApiKeyService,
    @Inject(UserService) private readonly users: UserService,
  ) {}

  async authenticate(req: ApiKeyRequest): Promise<RequestUser> {
    const unauthenticated = () => new AuthError('unauthenticated', 401, 'Authentication required');
    const token = bearerOf(req);
    if (!token) throw unauthenticated();
    const verified = await this.keys.verify(token);
    if (!verified) throw unauthenticated();
    const { key } = verified;
    // Same source as the session path (SessionAuthenticator): permissions computed from the user's groups now.
    const user = await this.users.findById(key.userId);
    if (!user || user.status !== 'active') throw unauthenticated();

    const permissions = key.permissions === null ? user.permissions : user.permissions.filter((p) => key.permissions!.includes(p));
    const result: RequestUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      locale: user.locale,
      groups: user.groups,
      permissions,
      // A key narrowed to some permissions never acts with super-admin standing.
      isSuperAdmin: user.isSuperAdmin && key.permissions === null,
    };
    req.user = result;
    req.apiKey = { id: key.id, allowPublish: key.allowPublish, allowDelete: key.allowDelete };
    return result;
  }
}
