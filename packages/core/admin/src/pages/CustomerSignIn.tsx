import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ErrorAlert } from '../components/ErrorAlert';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Skeleton } from '../components/ui/skeleton';
import { Switch } from '../components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { t } from '../i18n';
import {
  SIGN_IN_KINDS, fetchSignInMethods, previewSignInMethods, saveSignInMethods, signInError, signInMethodsDirty,
  type KindMethods, type SignInKind, type SignInMethods,
} from '../lib/customer-auth';

export function CustomerSignIn() {
  const [saved, setSaved] = useState<SignInMethods | null>(null);
  const [draft, setDraft] = useState<SignInMethods | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [affected, setAffected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchSignInMethods()
      .then((m) => {
        setSaved(m);
        setDraft(m);
      })
      .catch((e) => setError(signInError(e)));
  }, []);

  if (!saved || !draft) {
    return (
      <div className="space-y-6">
        <PageHeader title={t('customerSignIn.title')} description={t('customerSignIn.description')} />
        <ErrorAlert error={error} />
        {!error && <Skeleton className="h-40 w-full" aria-hidden="true" />}
      </div>
    );
  }

  const dirty = signInMethodsDirty(saved, draft);
  const set = (kind: SignInKind, patch: Partial<KindMethods>) => setDraft({ ...draft, [kind]: { ...draft[kind], ...patch } });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await saveSignInMethods(draft);
      setSaved(next);
      setDraft(next);
      toast.success(t('customerSignIn.savedToast'));
    } catch (e) {
      setError(signInError(e));
    } finally {
      setBusy(false);
    }
  };

  const onSave = async () => {
    setBusy(true);
    setError(null);
    try {
      const count = await previewSignInMethods(draft);
      if (count > 0) {
        setAffected(count);
        setBusy(false);
        return;
      }
    } catch (e) {
      setError(signInError(e));
      setBusy(false);
      return;
    }
    setBusy(false);
    await save();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('customerSignIn.title')}
        description={t('customerSignIn.description')}
        actions={
          <Button size="sm" onClick={() => void onSave()} disabled={!dirty || busy}>
            {t('customerSignIn.save')}
          </Button>
        }
      />
      <ErrorAlert error={error} />
      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('customerSignIn.colKind')}</TableHead>
              <TableHead>{t('customerSignIn.colEnabled')}</TableHead>
              <TableHead>{t('customerSignIn.colOtp')}</TableHead>
              <TableHead>{t('customerSignIn.colPassword')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {SIGN_IN_KINDS.map((kind) => {
              const m = draft[kind];
              const name = t(`customerSignIn.kinds.${kind}`);
              return (
                <TableRow key={kind}>
                  <TableCell className="font-medium">{name}</TableCell>
                  <TableCell>
                    <Switch
                      checked={m.enabled}
                      onCheckedChange={(v) => set(kind, { enabled: v })}
                      aria-label={t('customerSignIn.enable', { kind: name })}
                    />
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={m.otp}
                      disabled={!m.enabled}
                      onCheckedChange={(v) => set(kind, { otp: v })}
                      aria-label={t('customerSignIn.otpToggle', { kind: name })}
                    />
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={m.password}
                      disabled={!m.enabled}
                      onCheckedChange={(v) => set(kind, { password: v })}
                      aria-label={t('customerSignIn.passwordToggle', { kind: name })}
                    />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
      <ConfirmDialog
        open={affected !== null}
        onOpenChange={(o) => !o && setAffected(null)}
        title={t('customerSignIn.confirmTitle')}
        description={t('customerSignIn.confirmDescription', { count: affected ?? 0 })}
        confirmLabel={t('customerSignIn.confirmAction')}
        destructive
        onConfirm={() => void save()}
      />
    </div>
  );
}
