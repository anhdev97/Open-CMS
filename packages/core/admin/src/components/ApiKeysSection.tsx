import type { Permission } from '@opencloudcms/schema';
import { CopyIcon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { t } from '../i18n';
import { useFormat } from '../i18n/hooks';
import { ApiError } from '../lib/api-error';
import {
  DEFAULT_EXPIRY,
  EXPIRY_OPTIONS,
  createApiKey,
  grantablePermissions,
  keyStatus,
  listApiKeys,
  mcpConfigSnippet,
  mcpEnvLine,
  permissionsPayload,
  revokeApiKey,
  type ApiKeyView,
  type ExpiryDays,
} from '../lib/api-keys';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorAlert } from './ErrorAlert';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Checkbox } from './ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Switch } from './ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

const NAME_MAX = 100;
const NEVER = 'never';
const STATUS_VARIANT = { active: 'success', expired: 'warning', revoked: 'destructive' } as const;

function errorMessage(e: unknown): Error {
  if (e instanceof ApiError && e.code === 'rate_limited') return new Error(t('apiKeys.rateLimited'));
  return e instanceof Error ? e : new Error(String(e));
}

function CreateKeyDialog({
  own,
  onClose,
  onCreated,
}: {
  own: readonly Permission[];
  onClose: () => void;
  onCreated: (key: ApiKeyView & { token: string }) => void;
}) {
  const grantable = grantablePermissions(own);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [allPerms, setAllPerms] = useState(true);
  const [selected, setSelected] = useState<Set<Permission>>(() => new Set());
  const [allowPublish, setAllowPublish] = useState(false);
  const [allowDelete, setAllowDelete] = useState(false);
  const [expiry, setExpiry] = useState<string>(String(DEFAULT_EXPIRY));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  function toggle(p: Permission, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(p);
      else next.delete(p);
      return next;
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!allPerms && selected.size === 0) return;
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > NAME_MAX) {
      setNameError(t('apiKeys.nameInvalid', { max: NAME_MAX }));
      return;
    }
    setNameError(null);
    setError(null);
    setBusy(true);
    try {
      const created = await createApiKey({
        name: trimmed,
        permissions: permissionsPayload(allPerms, grantable.filter((p) => selected.has(p))),
        allowPublish,
        allowDelete,
        expiresInDays: expiry === NEVER ? null : (Number(expiry) as ExpiryDays),
      });
      onCreated(created);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('apiKeys.create.title')}</DialogTitle>
          <DialogDescription>{t('apiKeys.create.description')}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <ErrorAlert error={error} />
          <div className="grid gap-2">
            <Label htmlFor="api-key-name">{t('apiKeys.name')}</Label>
            <Input
              id="api-key-name"
              value={name}
              maxLength={NAME_MAX}
              autoComplete="off"
              autoFocus
              aria-invalid={nameError ? true : undefined}
              onChange={(e) => setName(e.target.value)}
            />
            {nameError && (
              <p role="alert" className="text-sm text-destructive">
                {nameError}
              </p>
            )}
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">{t('apiKeys.permissions')}</legend>
            <Label htmlFor="api-key-all" className="flex items-center gap-2 font-normal">
              <Switch id="api-key-all" checked={allPerms} onCheckedChange={setAllPerms} />
              {t('apiKeys.allMine')}
            </Label>
            {!allPerms && (
              <div className="grid gap-2 sm:grid-cols-2">
                {grantable.map((p) => (
                  <Label key={p} htmlFor={`api-key-perm-${p}`} className="flex items-center gap-2 font-normal">
                    <Checkbox
                      id={`api-key-perm-${p}`}
                      checked={selected.has(p)}
                      onCheckedChange={(v) => toggle(p, v === true)}
                    />
                    {p}
                  </Label>
                ))}
              </div>
            )}
          </fieldset>
          <Label htmlFor="api-key-publish" className="flex items-center gap-2 font-normal">
            <Switch id="api-key-publish" checked={allowPublish} onCheckedChange={setAllowPublish} />
            {t('apiKeys.allowPublish')}
          </Label>
          <Label htmlFor="api-key-delete" className="flex items-center gap-2 font-normal">
            <Switch id="api-key-delete" checked={allowDelete} onCheckedChange={setAllowDelete} />
            {t('apiKeys.allowDelete')}
          </Label>
          <div className="grid gap-2">
            <Label htmlFor="api-key-expiry">{t('apiKeys.expiry')}</Label>
            <Select value={expiry} onValueChange={setExpiry}>
              <SelectTrigger id="api-key-expiry" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPIRY_OPTIONS.map((d) => (
                  <SelectItem key={String(d)} value={d === null ? NEVER : String(d)}>
                    {d === null ? t('apiKeys.expiryNever') : t('apiKeys.expiryDays', { days: d })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy || (!allPerms && selected.size === 0)}>
              {busy ? t('apiKeys.create.submitting') : t('apiKeys.create.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TokenDialog({ token, publicUrl, onClose }: { token: string; publicUrl: string; onClose: () => void }) {
  const snippet = mcpConfigSnippet(publicUrl);
  const envLine = mcpEnvLine(token);
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('apiKeys.copied'));
    } catch {
      toast.error(t('apiKeys.copyFailed'));
    }
  }
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t('apiKeys.token.title')}</DialogTitle>
          <DialogDescription>{t('apiKeys.token.shownOnce')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor="api-key-token">{t('apiKeys.token.label')}</Label>
          <div className="flex gap-2">
            <Input id="api-key-token" readOnly value={token} className="font-mono" onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" variant="outline" onClick={() => void copy(token)}>
              <CopyIcon aria-hidden="true" />
              {t('apiKeys.copy')}
            </Button>
          </div>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="api-key-env">{t('apiKeys.token.env')}</Label>
          <pre id="api-key-env" className="overflow-auto rounded-md bg-muted p-3 text-xs">
            {envLine}
          </pre>
          <Button type="button" variant="outline" className="w-fit" onClick={() => void copy(envLine)}>
            <CopyIcon aria-hidden="true" />
            {t('apiKeys.token.copyEnv')}
          </Button>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="api-key-snippet">{t('apiKeys.token.snippet')}</Label>
          <pre id="api-key-snippet" className="max-h-48 overflow-auto rounded-md bg-muted p-3 text-xs">
            {snippet}
          </pre>
          <Button type="button" variant="outline" className="w-fit" onClick={() => void copy(snippet)}>
            <CopyIcon aria-hidden="true" />
            {t('apiKeys.token.copySnippet')}
          </Button>
        </div>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t('apiKeys.token.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ApiKeysSection({ permissions, publicUrl }: { permissions: readonly Permission[]; publicUrl: string }) {
  const { formatDateTime } = useFormat();
  const [keys, setKeys] = useState<ApiKeyView[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [creating, setCreating] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyView | null>(null);

  const load = useCallback(() => {
    listApiKeys().then(
      (rows) => {
        setKeys(rows);
        setError(null);
      },
      (e: unknown) => setError(errorMessage(e)),
    );
  }, []);
  useEffect(load, [load]);

  async function revoke(k: ApiKeyView) {
    try {
      await revokeApiKey(k.id);
      toast.success(t('apiKeys.revoked'));
    } catch (e) {
      toast.error(errorMessage(e).message);
    }
    load();
  }

  const now = new Date();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('apiKeys.title')}</CardTitle>
        <CardDescription>{t('apiKeys.description')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <ErrorAlert error={error} />
        <Button className="w-fit" onClick={() => setCreating(true)}>
          {t('apiKeys.newKey')}
        </Button>
        {keys?.length === 0 && <p className="text-sm text-muted-foreground">{t('apiKeys.empty')}</p>}
        {keys && keys.length > 0 && (
          <Table aria-label={t('apiKeys.listLabel')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('apiKeys.name')}</TableHead>
                <TableHead>{t('apiKeys.key')}</TableHead>
                <TableHead>{t('apiKeys.permissions')}</TableHead>
                <TableHead>{t('apiKeys.expires')}</TableHead>
                <TableHead>{t('apiKeys.lastUsed')}</TableHead>
                <TableHead>{t('apiKeys.status')}</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">{t('apiKeys.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.map((k) => {
                const status = keyStatus(k, now);
                return (
                  <TableRow key={k.id}>
                    <TableCell className="font-medium">{k.name}</TableCell>
                    <TableCell className="font-mono text-xs">{`occ_${k.prefix}…`}</TableCell>
                    <TableCell>
                      {k.permissions === null ? t('apiKeys.permissionsAll') : t('apiKeys.permissionsCount', { count: k.permissions.length })}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {k.expiresAt ? formatDateTime(k.expiresAt) : t('apiKeys.expiryNever')}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {k.lastUsedAt ? formatDateTime(k.lastUsedAt) : t('users.never')}
                    </TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[status]}>{t(`apiKeys.statusValue.${status}`)}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {status !== 'revoked' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t('apiKeys.revokeLabel', { name: k.name })}
                          onClick={() => setRevoking(k)}
                        >
                          {t('apiKeys.revoke')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>

      {creating && (
        <CreateKeyDialog
          own={permissions}
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            setCreating(false);
            setToken(created.token);
            load();
          }}
        />
      )}
      {token && <TokenDialog token={token} publicUrl={publicUrl} onClose={() => setToken(null)} />}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={t('apiKeys.revokeTitle', { name: revoking?.name ?? '' })}
        description={t('apiKeys.revokeDescription')}
        confirmLabel={t('apiKeys.revoke')}
        destructive
        onConfirm={() => revoking && void revoke(revoking)}
      />
    </Card>
  );
}
