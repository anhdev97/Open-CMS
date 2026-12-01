import type { ActionDefinition } from './define';
import { describeParam } from './params';
import type { ActionManifest } from './registry.service';

/** What `GET /api/actions/manifest` serves for `defs` (names, labels, param descriptors, flags; no code). */
export function buildActionManifest(defs: readonly ActionDefinition[]): ActionManifest {
  return {
    actions: defs.map((a) => ({
      name: a.name,
      label: a.label,
      params: Object.entries(a.params).map(([k, s]) => describeParam(k, s)),
      hasInput: a.input !== undefined,
      requireCustomer: a.requireCustomer,
      previewSafe: a.previewSafe,
    })),
  };
}
