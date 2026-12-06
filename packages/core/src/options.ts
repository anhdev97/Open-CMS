import type { Kysely } from 'kysely';
import type { AssetsModuleOptions } from '@opencloudcms/assets';
import type { AuthFileConfig, AuthHooks, OtpOptions } from '@opencloudcms/oauth2';
import type { BlockManifest, ContentGroupDefinition, ContentTypeDefinition, OpenCloudCmsConfig, ResolvedConfig } from '@opencloudcms/schema';
import type { ActionDefinition } from './actions/define';
import type { LoadNext } from './web';

export const OPENCLOUDCMS_OPTIONS = Symbol('OPENCLOUDCMS_OPTIONS');
export const OPENCLOUDCMS_DB = Symbol('OPENCLOUDCMS_DB');
/** Provides a `CoreReady` holder that OpenCloudCmsModule settles once the database is known to be migrated. */
export const CORE_READY_CORE = Symbol('CORE_READY_CORE');

/** Who caused the write: an admin user, a storefront customer, or trusted server-side code. */
export type HookActor = { kind: 'admin'; id: string } | { kind: 'customer'; id: string } | { kind: 'system' };

export interface HookContext {
  apiId: string;
  locale: string;
  db: Kysely<any>;
  /** Always set. Admin API calls run as the signed-in admin; server-side calls as `system` unless they name a customer or user. */
  actor: HookActor;
  /**
   * Set on publish / unpublish when the request asked to skip checks that honour it (pages: publish `{ force: true }`
   * skips unknown-block checks; unpublish `?force=true` unpublishes a base page that pages still use).
   */
  force?: boolean;
}

export interface EntryHooks {
  /** May return modified data. Throw to reject. */
  beforeCreate?(data: Record<string, unknown>, ctx: HookContext): unknown;
  beforeUpdate?(data: Record<string, unknown>, ctx: HookContext & { documentId: string }): unknown;
  /** Runs after the entry is committed, with the stored draft. A throw propagates to the caller (the write stays). */
  afterCreate?(entry: Record<string, unknown>, ctx: HookContext): unknown;
  /** Runs after the update is committed, with the updated draft. A throw propagates to the caller (the write stays). */
  afterUpdate?(entry: Record<string, unknown>, ctx: HookContext & { documentId: string }): unknown;
  /** Throw to block publishing (e.g. business validation). */
  beforePublish?(document: PublishedDocument, ctx: HookContext): unknown;
  /**
   * Runs inside the publish transaction, before the published rows are written (`ctx.db` is that transaction), so it
   * can take locks and see what it guards. Throw to refuse.
   */
  inPublishTransaction?(documentId: string, ctx: HookContext): unknown;
  afterPublish?(document: PublishedDocument, ctx: HookContext): unknown;
  /**
   * Throw to refuse unpublishing. Runs inside the unpublish transaction (`ctx.db` is that transaction).
   * `ctx.force`: the request asked to override guards that honour it.
   */
  beforeUnpublish?(documentId: string, ctx: HookContext): unknown;
  afterUnpublish?(documentId: string, ctx: HookContext): unknown;
  /** Throw to refuse deleting. Runs inside the delete transaction (`ctx.db` is that transaction). */
  beforeDelete?(documentId: string, ctx: HookContext): unknown;
  afterDelete?(documentId: string, ctx: HookContext): unknown;
  /**
   * Throw to refuse a review-workflow `submit`, `withdraw` or `reject`. Runs inside the transition transaction
   * (`ctx.db` is it) after the permission, note, existence and state checks and the row lock, so it only fires for
   * a transition that would otherwise succeed. `approve` is a publish and runs the publish hooks instead.
   */
  beforeTransition?(documentId: string, action: 'submit' | 'withdraw' | 'reject', ctx: HookContext): unknown;
  /** Runs after the transition is committed. A throw propagates to the caller (the transition stays). */
  afterTransition?(documentId: string, action: 'submit' | 'withdraw' | 'reject', ctx: HookContext): unknown;
}

export interface PublishedDocument {
  documentId: string;
  /** Shared (non-localizable) field values. */
  shared: Record<string, unknown>;
  /** Localizable field values per locale. */
  translations: Record<string, Record<string, unknown>>;
}

export interface HookRegistration {
  apiId: string;
  hooks: EntryHooks;
}

/** Used in `src/extensions/<type>/<type>.hooks.ts`. */
export function defineHooks(apiId: string, hooks: EntryHooks): HookRegistration {
  return { apiId, hooks };
}

export interface OpenCloudCmsModuleOptions {
  /** Project root (where opencloudcms.config.ts lives). */
  root: string;
  config: OpenCloudCmsConfig;
  /** The generated registry: `import { contentTypes } from './generated'`. */
  contentTypes: ContentTypeDefinition[];
  /** `import contentGroups from './content-groups'`. Default: none. */
  contentGroups?: ContentGroupDefinition[];
  hooks?: HookRegistration[];
  /**
   * Page actions (`defineAction`, collected in `src/actions/index.ts`): run through `POST /api/actions/:name` and
   * described at `GET /api/actions/manifest`. Names must be unique and not a built-in (`sign-in`, `sign-out`,
   * `navigate-back`); the module refuses to start otherwise. Default: none.
   */
  actions?: ActionDefinition[];
  /**
   * Enables the Content Type Builder API (writes schema files, generates
   * migrations and applies them). Keep it off in production. Default: NODE_ENV !== 'production'.
   */
  schemaEditable?: boolean;
  /** Apply pending migrations on startup instead of refusing to start. Default false. */
  autoMigrate?: boolean;
  /** Non-secret `auth` section (see @opencloudcms/oauth2). Secrets come from the environment. */
  auth?: Partial<AuthFileConfig>;
  /** Customer sign-in hooks (`defineAuthHooks`): before/after sign-up, sign-in and the like. See @opencloudcms/oauth2. */
  authHooks?: AuthHooks[];
  /** One-time-code generator and senders (sms / email) for customer OTP sign-in. Default: random codes, console senders outside production. */
  otp?: OtpOptions;
  web?: {
    /** Serve the project's Next app (the admin UI under /admin, the site elsewhere). Default true. */
    enabled?: boolean;
    /** Directory of the Next app. Default `process.cwd()`. */
    dir?: string;
    /** Run Next in dev mode. Default `NODE_ENV !== 'production'`. */
    dev?: boolean;
    /** Undocumented; for tests. */
    loadNext?: LoadNext;
  };
  /** Asset upload + storage. Omit to keep only register-by-URL (no upload, no static serving). */
  assets?: AssetsModuleOptions;
  /** Exact origins allowed to read `/api/content/**` cross-origin (GET, HEAD, OPTIONS; no credentials). */
  cors?: { origins: string[] };
  /**
   * Page builder: the blocks the project defines (`blockManifest` from its block files). When set, publishing a
   * page that uses other blocks fails with 422 `unknown_block` (unless the request sends `force: true`).
   * Absent: no check (a warning is logged at boot).
   */
  pages?: { blocks?: BlockManifest };
  /** Environment for the auth module. Default `process.env`. */
  env?: NodeJS.ProcessEnv;
}

export interface ResolvedOpenCloudCmsOptions extends Omit<OpenCloudCmsModuleOptions, 'config'> {
  config: ResolvedConfig;
  schemaEditable: boolean;
  autoMigrate: boolean;
  hooks: HookRegistration[];
}
