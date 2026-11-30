// Slug input of the entry form (collection list spec §2): read-only without a pattern (the value is the entry id);
// with a pattern, editable with the generated value shown and "Regenerate" (an empty value asks the server for the
// pattern again).
import { parseSlugPattern, renderSlugPattern, SLUG_MAX_LENGTH, slugPattern } from '@opencloudcms/schema';
import { RotateCcwIcon } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { t } from '../../i18n';
import type { FieldDefinition } from '../../lib/types';

/** The field's pattern (legacy `from` read as `{from}`), or null: the slug is then the entry id. */
export const fieldPattern = (f: FieldDefinition): string | null => slugPattern(f as never);

/**
 * What the server would generate for `values` (the default/locale values the form holds); `''` when the pattern
 * renders nothing yet. `documentId` is unknown before the first save: `{id}` parts are then left out.
 */
export function generatedSlug(f: FieldDefinition, values: Record<string, unknown>, documentId: string | null, locale: string, idLength = 6): string {
  const pattern = fieldPattern(f);
  if (!pattern) return documentId ?? '';
  const max = typeof f.options.maxLength === 'number' ? f.options.maxLength : SLUG_MAX_LENGTH;
  return renderSlugPattern(pattern, values, documentId ?? '', locale, max, idLength);
}

/** Names of the fields the slug pattern of `f` reads (`[]` without a pattern or field placeholders). */
export function slugSources(f: FieldDefinition, def: { fields: readonly FieldDefinition[] }): string[] {
  const pattern = fieldPattern(f);
  if (!pattern) return [];
  return [...new Set(parseSlugPattern(pattern, def as never).parts.flatMap((p) => (p.kind === 'field' ? [p.name] : [])))];
}

/** Same rule as the server (`followsPattern` in core slugs.ts): `stored` is `base` or `base-N`. */
const followsBase = (stored: string, base: string): boolean =>
  base !== '' && (stored === base || (stored.startsWith(`${base}-`) && /^[1-9]\d*$/.test(stored.slice(base.length + 1))));

/**
 * Whether the slug follows the pattern (the hint), as the server decides on save (decision 7):
 * - empty: the server fills the pattern result;
 * - unchanged since the last save: generated when the saved slug is the pattern result of the *saved* values (with
 *   6 or 8 id characters, optionally `-N`), so it will follow edits to the source fields;
 * - typed in this form: only when it is exactly the pattern result of the current values.
 */
export function slugFollowsPattern(
  f: FieldDefinition, current: string, saved: { slug: unknown; values: Record<string, unknown> }, live: Record<string, unknown>,
  documentId: string | null, locale: string,
): boolean {
  if (current === '') return true;
  const savedSlug = typeof saved.slug === 'string' ? saved.slug : '';
  if (savedSlug !== '' && current === savedSlug) {
    return [6, 8].some((n) => followsBase(savedSlug, generatedSlug(f, saved.values, documentId, locale, n)));
  }
  return current === generatedSlug(f, live, documentId, locale);
}

export function SlugField({
  id,
  field,
  value,
  values,
  saved,
  documentId,
  locale,
  disabled,
  invalid,
  describedBy,
  onChange,
}: {
  id: string;
  field: FieldDefinition;
  value: unknown;
  /** Current values of the pattern's source fields. */
  values: Record<string, unknown>;
  /** The slug and source values as last saved (the form's default values). */
  saved?: { slug: unknown; values: Record<string, unknown> };
  documentId: string | null;
  locale: string;
  disabled: boolean;
  invalid?: boolean;
  describedBy?: string;
  onChange: (v: unknown) => void;
}) {
  const pattern = fieldPattern(field);
  const current = typeof value === 'string' ? value : '';
  if (!pattern) {
    return (
      <div className="space-y-1">
        <Input id={id} className="font-mono" value={current || documentId || ''} placeholder={t('content.slug.idOnSave')} readOnly aria-readonly="true" aria-describedby={describedBy} />
        <p className="text-xs text-muted-foreground">{t('content.slug.idHint')}</p>
      </div>
    );
  }
  const generated = generatedSlug(field, values, documentId, locale);
  const follows = slugFollowsPattern(field, current, saved ?? { slug: '', values: {} }, values, documentId, locale);
  return (
    <div className="space-y-1">
      <div className="flex gap-2">
        <Input
          id={id}
          className="font-mono"
          value={current}
          placeholder={generated || t('content.slug.generatedOnSave')}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        />
        <Button type="button" variant="outline" disabled={disabled || current === ''} onClick={() => onChange('')} title={t('content.slug.regenerateHint')}>
          <RotateCcwIcon aria-hidden="true" />
          {t('content.slug.regenerate')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {follows
          ? t('content.slug.patternHint', { pattern, example: generated || '…' })
          : t('content.slug.customHint', { pattern })}
      </p>
    </div>
  );
}
