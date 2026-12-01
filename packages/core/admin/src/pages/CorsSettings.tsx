import { GlobeIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import { ErrorAlert } from '../components/ErrorAlert';
import { PageHeader } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Skeleton } from '../components/ui/skeleton';
import { Switch } from '../components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { Textarea } from '../components/ui/textarea';
import { t } from '../i18n';
import {
  corsError, createCorsOrigin, deleteCorsOrigin, fetchCorsOrigins, parseRedirectUris, updateCorsOrigin,
  type CorsOrigin, type CorsOriginsResponse,
} from '../lib/cors-origins';

function OriginDialog({ row, onClose, onDone }: { row: CorsOrigin | null; onClose: () => void; onDone: () => void }) {
  const [origin, setOrigin] = useState(row?.origin ?? '');
  const [label, setLabel] = useState(row?.label ?? '');
  const [allowContent, setAllowContent] = useState(row?.allowContent ?? true);
  const [allowCustomer, setAllowCustomer] = useState(row?.allowCustomer ?? false);
  const [uris, setUris] = useState((row?.redirectUris ?? []).join('\n'));
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { label: label.trim(), allowContent, allowCustomer, redirectUris: parseRedirectUris(uris) };
      if (row) await updateCorsOrigin(row.id, { ...body, origin: origin.trim() });
      else await createCorsOrigin({ ...body, origin: origin.trim() });
      toast.success(t(row ? 'corsSettings.savedToast' : 'corsSettings.addedToast'));
      onDone();
      onClose();
    } catch (err) {
      setError(corsError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(row ? 'corsSettings.editTitle' : 'corsSettings.addTitle')}</DialogTitle>
          <DialogDescription>{t('corsSettings.dialogDescription')}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <ErrorAlert error={error} />
          <div className="grid gap-2">
            <Label htmlFor="cors-origin">{t('corsSettings.origin')}</Label>
            <Input id="cors-origin" value={origin} onChange={(e) => setOrigin(e.target.value)} placeholder="https://shop.example.com" autoComplete="off" autoFocus />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cors-label">{t('corsSettings.label')}</Label>
            <Input id="cors-label" value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
          </div>
          <div className="flex items-center gap-2">
            <Switch id="cors-content" checked={allowContent} onCheckedChange={setAllowContent} />
            <Label htmlFor="cors-content">{t('corsSettings.allowContent')}</Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch id="cors-customer" checked={allowCustomer} onCheckedChange={setAllowCustomer} />
            <Label htmlFor="cors-customer">{t('corsSettings.allowCustomer')}</Label>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cors-uris">{t('corsSettings.redirectUris')}</Label>
            <Textarea id="cors-uris" value={uris} onChange={(e) => setUris(e.target.value)} placeholder="https://shop.example.com/auth/callback" rows={3} />
            <p className="text-sm text-muted-foreground">{t('corsSettings.redirectUrisHint')}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy || origin.trim() === ''}>
              {t('corsSettings.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Dialogs = { kind: 'form'; row: CorsOrigin | null } | { kind: 'delete'; row: CorsOrigin };

export function CorsSettings() {
  const [data, setData] = useState<CorsOriginsResponse | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  const lastDialog = useRef<Dialogs | null>(null);
  if (dialog) lastDialog.current = dialog;
  const shown = dialog ?? lastDialog.current;

  const load = useCallback(() => {
    setError(null);
    fetchCorsOrigins()
      .then(setData)
      .catch((e) => setError(corsError(e)));
  }, []);
  useEffect(load, [load]);

  const remove = async (row: CorsOrigin) => {
    setError(null);
    try {
      await deleteCorsOrigin(row.id);
      toast.success(t('corsSettings.deletedToast'));
      load();
    } catch (e) {
      setError(corsError(e));
    }
  };

  const header = (
    <PageHeader
      title={t('corsSettings.title')}
      description={t('corsSettings.description')}
      actions={
        data && (
          <Button size="sm" onClick={() => setDialog({ kind: 'form', row: null })}>
            <PlusIcon aria-hidden="true" /> {t('corsSettings.add')}
          </Button>
        )
      }
    />
  );

  if (!data) {
    return (
      <div className="space-y-6">
        {header}
        <ErrorAlert error={error} />
        {!error && <Skeleton className="h-40 w-full" aria-hidden="true" />}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {header}
      <ErrorAlert error={error} />
      {data.data.length === 0 ? (
        <EmptyState icon={GlobeIcon} title={t('corsSettings.emptyTitle')} description={t('corsSettings.emptyDescription')} />
      ) : (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('corsSettings.origin')}</TableHead>
                <TableHead>{t('corsSettings.label')}</TableHead>
                <TableHead>{t('corsSettings.scopes')}</TableHead>
                <TableHead>{t('corsSettings.redirectUris')}</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">{t('corsSettings.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.data.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-mono">{r.origin}</TableCell>
                  <TableCell>{r.label}</TableCell>
                  <TableCell className="space-x-1">
                    {r.allowContent && <Badge variant="secondary">{t('corsSettings.scopeContent')}</Badge>}
                    {r.allowCustomer && <Badge variant="secondary">{t('corsSettings.scopeCustomer')}</Badge>}
                  </TableCell>
                  <TableCell className="tabular-nums">{r.redirectUris.length}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="icon" aria-label={t('corsSettings.edit', { origin: r.origin })} onClick={() => setDialog({ kind: 'form', row: r })}>
                      <PencilIcon aria-hidden="true" />
                    </Button>
                    <Button variant="ghost" size="icon" aria-label={t('corsSettings.delete', { origin: r.origin })} onClick={() => setDialog({ kind: 'delete', row: r })}>
                      <Trash2Icon aria-hidden="true" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      <section className="space-y-2">
        <h2 className="text-base font-semibold">{t('corsSettings.configTitle')}</h2>
        <p className="text-sm text-muted-foreground">{t('corsSettings.configDescription')}</p>
        {data.config.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('corsSettings.configEmpty')}</p>
        ) : (
          <ul className="space-y-1">
            {data.config.map((o) => (
              <li key={o} className="font-mono text-sm">
                {o}
              </li>
            ))}
          </ul>
        )}
      </section>
      {dialog?.kind === 'form' && <OriginDialog row={dialog.row} onClose={() => setDialog(null)} onDone={load} />}
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t('corsSettings.deleteTitle')}
        description={t('corsSettings.deleteDescription', { origin: shown?.kind === 'delete' ? shown.row.origin : '' })}
        confirmLabel={t('corsSettings.deleteAction')}
        destructive
        onConfirm={() => shown?.kind === 'delete' && void remove(shown.row)}
      />
    </div>
  );
}
