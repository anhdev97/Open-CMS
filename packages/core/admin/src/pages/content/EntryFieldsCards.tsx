import { useWatch, type Control, type UseFormReturn } from 'react-hook-form';
import { FieldInput, type EntryFile } from '../../components/FieldInput';
import { Badge } from '../../components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { FormDescription, FormField, FormItem, FormMessage, useFormField } from '../../components/ui/form';
import { Label } from '../../components/ui/label';
import { t } from '../../i18n';
import type { ContentTypeDefinition, FieldDefinition } from '../../lib/types';
import { SlugField, slugSources } from './SlugField';
import type { Values } from './useEntry';

const noop = () => undefined;

function FieldLabel({ id, field, locale }: { id: string; field: FieldDefinition; locale: string }) {
  return (
    <Label id={`${id}-label`} htmlFor={id}>
      {field.label ?? field.name}
      {field.required && !field.readOnly && (
        <>
          <span aria-hidden="true"> *</span>
          <span className="sr-only"> {t('field.required')}</span>
        </>
      )}
      {field.localizable && <Badge variant="outline">{locale}</Badge>}
    </Label>
  );
}

function FieldHelp({ field }: { field: FieldDefinition }) {
  const text = helpText(field);
  return text ? <p className="text-sm text-muted-foreground">{text}</p> : null;
}

const helpText = (field: FieldDefinition) => (field.readOnly ? t('content.readOnlyHint') : field.description);

/** Inside a FormItem: the widget gets `aria-invalid` and `aria-describedby` (help and error message ids). */
function FormFieldBody({
  id,
  field,
  value,
  onChange,
  disabled,
  privateAssets,
}: {
  id: string;
  field: FieldDefinition;
  value: unknown;
  onChange: (v: unknown) => void;
  disabled: boolean;
  privateAssets?: { apiId: string; files: EntryFile[] };
}) {
  const { error, formDescriptionId, formMessageId } = useFormField();
  const help = helpText(field);
  const describedBy = [help ? formDescriptionId : '', error ? formMessageId : ''].filter(Boolean).join(' ');
  return (
    <>
      <FieldInput
        id={id}
        field={field}
        value={value ?? null}
        onChange={onChange}
        disabled={disabled}
        privateAssets={privateAssets}
        invalid={!!error}
        describedBy={describedBy}
      />
      {help && <FormDescription>{help}</FormDescription>}
      <FormMessage />
    </>
  );
}

/**
 * A slug field in the form: read-only without a pattern, else generated / custom (`SlugField`). Only the pattern's
 * source fields are watched, so typing elsewhere does not re-render it.
 */
function SlugFormBody({ id, field, def, control, value, saved, documentId, locale, disabled, onChange }: {
  id: string;
  field: FieldDefinition;
  def: ContentTypeDefinition;
  control: Control<Values>;
  value: unknown;
  saved: Values;
  documentId: string | null;
  locale: string;
  disabled: boolean;
  onChange: (v: unknown) => void;
}) {
  const { error, formMessageId } = useFormField();
  const sources = slugSources(field, def);
  // `useWatch` with an empty list would watch the whole form: watch nothing then.
  const watched = useWatch({ control, name: sources.length ? sources : ['__none__'], disabled: !sources.length }) as unknown[];
  const live: Values = {};
  sources.forEach((name, i) => (live[name] = watched?.[i]));
  const savedValues: Values = {};
  for (const name of sources) savedValues[name] = saved[name];
  return (
    <>
      <SlugField
        id={id}
        field={field}
        value={value}
        values={live}
        saved={{ slug: saved[field.name], values: savedValues }}
        documentId={documentId}
        locale={locale}
        disabled={disabled}
        invalid={!!error}
        describedBy={error ? formMessageId : undefined}
        onChange={onChange}
      />
      <FormMessage />
    </>
  );
}

interface Props {
  def: ContentTypeDefinition;
  locale: string;
  /** Private entry files (filename, size) for asset fields. */
  files: EntryFile[];
}

/**
 * The entry's fields as cards (one "Fields" card: content types define no field sections). Pass `form` to edit;
 * without it the values are shown read-only. readOnly fields are always disabled.
 */
export function EntryFieldsCards({
  def,
  locale,
  files,
  form,
  values,
  locked = false,
  documentId = null,
}: Props & { form?: UseFormReturn<Values>; values?: Values; locked?: boolean; documentId?: string | null }) {
  const privateAssets = def.private ? { apiId: def.apiId, files } : undefined;
  // Values as last saved (the form is created, and re-created after a save, from the stored entry).
  const saved = (form?.formState.defaultValues ?? {}) as Values;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('content.fieldsCard')}</CardTitle>
        <CardDescription>{t('content.fieldsDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        {def.fields.map((f) => {
          const id = `field-${f.id}`;
          if (!form) {
            return (
              <div key={f.id} className="grid gap-2">
                <FieldLabel id={id} field={f} locale={locale} />
                <FieldInput id={id} field={f} value={values?.[f.name] ?? null} onChange={noop} disabled privateAssets={privateAssets} />
                <FieldHelp field={f} />
              </div>
            );
          }
          return (
            <FormField
              key={f.id}
              control={form.control}
              name={f.name}
              render={({ field }) => (
                <FormItem>
                  <FieldLabel id={id} field={f} locale={locale} />
                  {f.kind === 'slug' ? (
                    <SlugFormBody
                      id={id}
                      field={f}
                      def={def}
                      control={form.control}
                      value={field.value}
                      saved={saved}
                      documentId={documentId}
                      locale={locale}
                      disabled={locked || !!f.readOnly}
                      onChange={(v) => field.onChange(v)}
                    />
                  ) : (
                  <FormFieldBody
                    id={id}
                    field={f}
                    value={field.value}
                    onChange={(v) => field.onChange(v)}
                    disabled={locked || !!f.readOnly}
                    privateAssets={privateAssets}
                  />
                  )}
                </FormItem>
              )}
            />
          );
        })}
      </CardContent>
    </Card>
  );
}
