import { CheckIcon, CopyIcon, SearchIcon, UsersRoundIcon } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import { ErrorAlert } from '../components/ErrorAlert';
import { PageHeader } from '../components/PageHeader';
import { StatusBadge } from '../components/StatusBadge';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent } from '../components/ui/card';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../components/ui/sheet';
import { Skeleton } from '../components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { t } from '../i18n';
import { ApiError } from '../lib/api-error';
import { can } from '../lib/can';
import {
  customerActions,
  customersHref,
  getCustomer,
  lastPage,
  listCustomers,
  PAGE_SIZE,
  parseCustomersQuery,
  sortIdentifiers,
  updateCustomer,
  type AdminCustomer,
  type CustomersPage,
} from '../lib/customers';
import { Link, useAdminNavigate } from '../lib/nav';
import { useAuth } from '../auth/AuthContext';

const asError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

function Identifiers({ customer }: { customer: AdminCustomer }) {
  const ids = sortIdentifiers(customer.identifiers);
  if (ids.length === 0) return <span className="text-muted-foreground">{t('customers.noIdentifiers')}</span>;
  return (
    <ul className="space-y-0.5">
      {ids.map((i) => (
        <li key={i.id} className="flex items-center gap-1.5">
          <span>{i.value}</span>
          {i.verified && (
            <>
              <CheckIcon className="size-3.5 text-success" aria-hidden="true" />
              <span className="sr-only">{t('customers.verified')}</span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Pages to show as numbers: first, last and a window around the current one; `null` is a gap. */
function pageNumbers(page: number, pages: number): (number | null)[] {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  const out: (number | null)[] = [];
  let prev = 0;
  for (const n of [...keep].sort((a, b) => a - b)) {
    if (n - prev > 1) out.push(null);
    out.push(n);
    prev = n;
  }
  return out;
}

function CustomerSheet({
  id,
  permissions,
  onClose,
  onChanged,
}: {
  id: string | null;
  permissions: readonly string[];
  onClose: () => void;
  onChanged: (c: AdminCustomer) => void;
}) {
  const [customer, setCustomer] = useState<AdminCustomer | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);

  useEffect(() => {
    setCustomer(null);
    setNotFound(false);
    setError(null);
    if (!id) return;
    let live = true;
    getCustomer(id).then(
      (c) => {
        if (!live) return;
        setCustomer(c);
        setName(c.name ?? '');
      },
      (e: unknown) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setNotFound(true);
        else setError(asError(e));
      },
    );
    return () => {
      live = false;
    };
  }, [id]);

  async function patch(p: { name?: string | null; status?: 'active' | 'disabled' }, success: string) {
    if (!customer) return;
    setBusy(true);
    try {
      const next = await updateCustomer(customer.id, p);
      setCustomer(next);
      setName(next.name ?? '');
      onChanged(next);
      toast.success(success);
    } catch (e) {
      toast.error(asError(e).message);
    } finally {
      setBusy(false);
    }
  }

  const actions = customer ? customerActions(customer, permissions) : null;
  const trimmed = name.trim();
  const nameDirty = customer !== null && trimmed !== (customer.name ?? '');

  return (
    <>
      <Sheet open={id !== null} onOpenChange={(open) => !open && onClose()}>
        <SheetContent side="right" className="overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{t('customers.detailTitle')}</SheetTitle>
            <SheetDescription>{notFound ? t('customers.notFound') : t('customers.detailDescription')}</SheetDescription>
          </SheetHeader>
          <div className="grid gap-5 px-4 pb-4">
            <ErrorAlert error={error} />
            {!customer && !notFound && !error && (
              <div className="space-y-2" aria-hidden="true">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
              </div>
            )}
            {customer && actions && (
              <>
                <div className="grid gap-1">
                  <span className="text-sm font-medium">{t('customers.id')}</span>
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate text-xs">{customer.id}</code>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('customers.copyId')}
                      onClick={() => void navigator.clipboard.writeText(customer.id).then(() => toast.success(t('customers.copied')))}
                    >
                      <CopyIcon aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                {actions.canEdit ? (
                  <form
                    className="grid gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void patch({ name: trimmed === '' ? null : trimmed }, t('customers.saved'));
                    }}
                  >
                    <Label htmlFor="customer-name">{t('customers.nameLabel')}</Label>
                    <div className="flex gap-2">
                      <Input id="customer-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
                      <Button type="submit" disabled={busy || !nameDirty}>
                        {busy ? t('customers.saving') : t('customers.save')}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div className="grid gap-1">
                    <span className="text-sm font-medium">{t('customers.name')}</span>
                    <span>{customer.name ?? t('customers.noName')}</span>
                  </div>
                )}

                <div className="grid gap-1">
                  <span className="text-sm font-medium">{t('customers.identifiers')}</span>
                  <ul className="space-y-1">
                    {sortIdentifiers(customer.identifiers).map((i) => (
                      <li key={i.id} className="flex items-center gap-2">
                        <span>{i.value}</span>
                        <Badge variant={i.verified ? 'success' : 'secondary'}>
                          {i.verified ? t('customers.verified') : t('customers.unverified')}
                        </Badge>
                      </li>
                    ))}
                    {customer.identifiers.length === 0 && (
                      <li className="text-muted-foreground">{t('customers.noIdentifiers')}</li>
                    )}
                  </ul>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-1">
                    <span className="text-sm font-medium">{t('customers.status')}</span>
                    <div>
                      <StatusBadge status={customer.status} />
                    </div>
                  </div>
                  <div className="grid gap-1">
                    <span className="text-sm font-medium">{t('customers.password')}</span>
                    <span>{customer.hasPassword ? t('customers.yes') : t('customers.no')}</span>
                  </div>
                </div>

                {actions.canDisable && (
                  <Button variant="destructive" disabled={busy} onClick={() => setConfirmDisable(true)}>
                    {t('customers.disable')}
                  </Button>
                )}
                {actions.canEnable && (
                  <Button variant="outline" disabled={busy} onClick={() => void patch({ status: 'active' }, t('customers.enabled'))}>
                    {t('customers.enable')}
                  </Button>
                )}
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={confirmDisable}
        onOpenChange={setConfirmDisable}
        title={t('customers.disableTitle')}
        description={t('customers.disableDescription')}
        confirmLabel={t('customers.disableConfirm')}
        destructive
        onConfirm={() => void patch({ status: 'disabled' }, t('customers.disabled'))}
      />
    </>
  );
}

export function Customers() {
  const { user } = useAuth();
  const navigate = useAdminNavigate();
  const { q, page, id } = parseCustomersQuery(new URLSearchParams(useSearchParams().toString()));
  const [text, setText] = useState(q);
  // The list together with the (q, page) it was fetched for; ignored while it does not match the URL.
  const [loaded, setLoaded] = useState<{ key: string; page: CustomersPage } | null>(null);
  const key = `${q}\u0000${page}`;
  const result = loaded?.key === key ? loaded.page : null;
  const [error, setError] = useState<Error | null>(null);

  const go = useCallback(
    (to: Parameters<typeof customersHref>[0], replace = false) => navigate(customersHref(to), { replace, skipGuard: true }),
    [navigate],
  );

  // Back/forward and links change `q`; keep the box in step, but never overwrite what this component wrote itself.
  const written = useRef(q);
  useEffect(() => {
    if (q !== written.current) {
      written.current = q;
      setText(q);
    }
  }, [q]);

  // Typing writes `q` to the URL after 300 ms and returns to the first page.
  useEffect(() => {
    const next = text.trim();
    if (next === q) return;
    const timer = setTimeout(() => {
      written.current = next;
      go({ q: next, id }, true);
    }, 300);
    return () => clearTimeout(timer);
  }, [text, q, id, go]);

  useEffect(() => {
    let live = true;
    setError(null);
    listCustomers({ q, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }).then(
      (r) => live && setLoaded({ key, page: r }),
      (e: unknown) => live && setError(asError(e)),
    );
    return () => {
      live = false;
    };
  }, [q, page, key]);

  const replaceRow = (c: AdminCustomer) =>
    setLoaded((l) => (l ? { ...l, page: { ...l.page, data: l.page.data.map((row) => (row.id === c.id ? c : row)) } } : l));

  const total = result?.meta.total ?? 0;
  const pages = lastPage(total);
  // A stale or hand-typed page past the end moves to the last page.
  useEffect(() => {
    if (result && result.meta.total > 0 && page > pages) go({ q, page: pages, id }, true);
  }, [result, page, pages, q, id, go]);
  const open = (customerId: string) => go({ q, page, id: customerId });

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('customers.title')}
        description={result ? t('customers.description', { count: result.meta.total }) : undefined}
      />

      <div className="relative max-w-sm">
        <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" aria-hidden="true" />
        <Input
          type="search"
          className="pl-8"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('customers.searchPlaceholder')}
          aria-label={t('customers.searchLabel')}
          autoComplete="off"
        />
      </div>

      <ErrorAlert error={error} />

      {result === null && !error && (
        <div className="space-y-2" aria-hidden="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      )}

      {result && result.meta.total === 0 && q === '' && (
        <EmptyState
          icon={UsersRoundIcon}
          title={t('customers.emptyTitle')}
          description={t('customers.emptyDescription')}
          action={
            can(user.permissions, 'settings.customer-auth') ? (
              <Button asChild variant="outline">
                <Link to="/settings/customer-sign-in">{t('customers.emptyAction')}</Link>
              </Button>
            ) : undefined
          }
        />
      )}

      {result && result.meta.total === 0 && q !== '' && (
        <EmptyState icon={SearchIcon} title={t('customers.noMatch')} description={t('customers.noMatchDescription')} />
      )}

      {result && result.data.length > 0 && (
        <>
          <Card className="py-0">
            <CardContent className="px-0">
              <Table aria-label={t('customers.listLabel')}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('customers.name')}</TableHead>
                    <TableHead>{t('customers.identifiers')}</TableHead>
                    <TableHead>{t('customers.status')}</TableHead>
                    <TableHead>{t('customers.password')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {result.data.map((c) => (
                    <TableRow key={c.id} className="cursor-pointer" onClick={() => open(c.id)}>
                      <TableCell className="font-medium">
                        <Link
                          to={customersHref({ q, page, id: c.id })}
                          className="underline-offset-4 hover:underline"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {c.name ?? t('customers.noName')}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Identifiers customer={c} />
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={c.status} />
                      </TableCell>
                      <TableCell className="text-muted-foreground">{c.hasPassword ? t('customers.yes') : t('customers.no')}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {pages > 1 && (
            <nav className="flex flex-wrap items-center justify-between gap-2" aria-label={t('customers.pagination')}>
              <span className="text-sm text-muted-foreground">{t('customers.pageOf', { page, pages })}</span>
              <div className="flex items-center gap-1">
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => go({ q, page: page - 1 })}>
                  {t('customers.previous')}
                </Button>
                {pageNumbers(page, pages).map((n, i) =>
                  n === null ? (
                    <span key={`gap-${i}`} className="px-1 text-muted-foreground" aria-hidden="true">
                      …
                    </span>
                  ) : (
                    <Button
                      key={n}
                      variant={n === page ? 'default' : 'outline'}
                      size="sm"
                      aria-current={n === page ? 'page' : undefined}
                      onClick={() => go({ q, page: n })}
                    >
                      {n}
                    </Button>
                  ),
                )}
                <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => go({ q, page: page + 1 })}>
                  {t('customers.next')}
                </Button>
              </div>
            </nav>
          )}
        </>
      )}

      <CustomerSheet id={id} permissions={user.permissions} onClose={() => go({ q, page })} onChanged={replaceRow} />
    </div>
  );
}
