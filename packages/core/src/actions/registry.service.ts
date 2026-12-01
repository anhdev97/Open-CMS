import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { LocalizedText } from '@opencloudcms/schema';
import { EntriesService } from '../entries.service';
import { OPENCLOUDCMS_OPTIONS, type ResolvedOpenCloudCmsOptions } from '../options';
import { ContentRegistry } from '../registry.service';
import { RESERVED_ACTION_NAMES, type ActionDefinition } from './define';
import { checkParam, describeParam, type ParamDescriptor, type ParamIssue } from './params';

export interface ActionManifestEntry {
  name: string;
  label: LocalizedText;
  params: ParamDescriptor[];
  hasInput: boolean;
  requireCustomer: boolean;
  previewSafe: boolean;
}

/** What `GET /api/actions/manifest` serves: everything the builder and the client runner need, no code. */
export interface ActionManifest {
  actions: ActionManifestEntry[];
}

/** The project's actions (`forRoot({ actions })`), checked at boot. */
@Injectable()
export class ActionsRegistry {
  private readonly byName = new Map<string, ActionDefinition>();
  private readonly cachedManifest: ActionManifest;

  constructor(
    @Inject(OPENCLOUDCMS_OPTIONS) options: ResolvedOpenCloudCmsOptions,
    @Inject(ContentRegistry) private readonly content: ContentRegistry,
    @Inject(EntriesService) private readonly entries: EntriesService,
  ) {
    for (const a of options.actions ?? []) {
      if (!a || typeof a.name !== 'string' || typeof a.run !== 'function') {
        throw new Error('OpenCloudCmsModule: every entry of `actions` must come from defineAction()');
      }
      if (RESERVED_ACTION_NAMES.includes(a.name)) {
        throw new Error(`Action "${a.name}" is a reserved built-in action name (${RESERVED_ACTION_NAMES.join(', ')})`);
      }
      if (this.byName.has(a.name)) throw new Error(`Action "${a.name}" is defined twice`);
      for (const [k, s] of Object.entries(a.params)) {
        if (s.kind !== 'entryRef') continue;
        // Types added later through the Content Type Builder are checked per call instead.
        const def = this.content.all().find((d) => d.apiId === s.apiId);
        if (def?.private) {
          throw new Error(`Action "${a.name}": param "${k}" refers to the private content type "${s.apiId}" (entryRef needs a public type)`);
        }
      }
      this.byName.set(a.name, a);
    }
    this.cachedManifest = {
      actions: [...this.byName.values()].map((a) => ({
        name: a.name,
        label: a.label,
        params: Object.entries(a.params).map(([k, s]) => describeParam(k, s)),
        hasInput: a.input !== undefined,
        requireCustomer: a.requireCustomer,
        previewSafe: a.previewSafe,
      })),
    };
  }

  get(name: string): ActionDefinition | undefined {
    return this.byName.get(name);
  }

  manifest(): ActionManifest {
    return this.cachedManifest;
  }

  /**
   * Validates browser-sent params against the action's params (untrusted): unknown keys, shapes, and that every
   * entryRef names a published entry of its (public) type. Issues carry `path: ['params', <name>]`.
   */
  async validateParams(action: ActionDefinition, raw: unknown, locale?: string): Promise<{ values: Record<string, unknown>; issues: ParamIssue[] }> {
    const issues: ParamIssue[] = [];
    const values: Record<string, unknown> = {};
    if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) {
      return { values, issues: [{ path: ['params'], message: 'Expected an object' }] };
    }
    const given = (raw ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(given)) {
      if (!Object.prototype.hasOwnProperty.call(action.params, k)) issues.push({ path: ['params', k], message: 'Unknown param' });
    }
    for (const [k, s] of Object.entries(action.params)) {
      const r = checkParam(s, Object.prototype.hasOwnProperty.call(given, k) ? given[k] : undefined);
      if (!r.ok) {
        issues.push({ path: ['params', k], message: r.message });
        continue;
      }
      if (r.value !== undefined && s.kind === 'entryRef' && !(await this.isPublished(s.apiId, r.value as string, locale))) {
        issues.push({ path: ['params', k], message: 'No such entry' });
        continue;
      }
      if (r.value !== undefined) values[k] = r.value;
    }
    return { values, issues };
  }

  /** Database errors propagate (the controller answers them as `500 action_failed`). */
  private async isPublished(apiId: string, documentId: string, locale?: string): Promise<boolean> {
    const def = this.content.all().find((d) => d.apiId === apiId);
    if (!def || def.private) return false;
    try {
      await this.entries.get(apiId, documentId, 'published', locale);
      return true;
    } catch (e) {
      if (e instanceof NotFoundException) return false;
      throw e;
    }
  }
}
