import { MyAgent } from '@/components/agents/AiAccounts';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ExternalLink, Link2, UserRound, X } from 'lucide-react';
import { toast } from 'sonner';
import { PROVIDER_LABEL, type MyIntegrationAccount, type PersonMatch } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { desktop, FINISH_IN_BROWSER } from '@/lib/desktop';
import { api, errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { EmptyState, Spinner } from '@/components/ui/misc';

const MATCH_LABEL: Record<PersonMatch, string> = { self: 'verified by you', admin: 'matched by an admin', email: 'same email' };

/**
 * Settings → Linked accounts (every member). Link the Linear/Plane accounts you use (any email) to your vBot
 * account, so their assignments show as yours and their comments carry your name. Linking signs you
 * in to the provider once to prove the account; vBot keeps only who you are, not that sign-in.
 */
export function LinkedAccounts() {
  const ws = useWorkspace();
  const [items, setItems] = useState<MyIntegrationAccount[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();

  const load = useCallback(() => {
    api.integrations({ action: 'myAccounts', workspaceId: ws.workspace.id })
      .then((r) => setItems(r as MyIntegrationAccount[]))
      .catch((e: unknown) => { toast.error(errorMessage(e)); setItems([]); });
  }, [ws.workspace.id]);
  useEffect(load, [load]);

  // Back from signing in to Linear/Plane.
  const finishId = params.get('oauth');
  const oauthError = params.get('oauthError');
  useEffect(() => {
    if (!finishId && !oauthError) return;
    setParams({}, { replace: true });
    if (oauthError) { toast.error(oauthError.slice(0, 200)); return; }
    const pending = toast.loading('Linking your account…');
    api.integrations({ action: 'oauthFinish', workspaceId: ws.workspace.id, finishId: finishId! })
      .then((r) => {
        const { linked, updatedIssues } = r as { linked: { provider: 'linear' | 'plane'; name: string; email: string | null }; updatedIssues: number };
        toast.success(`Linked ${PROVIDER_LABEL[linked.provider]} account ${linked.email ?? linked.name}${updatedIssues ? ` · ${updatedIssues} issue${updatedIssues === 1 ? '' : 's'} now assigned to you` : ''}`, { id: pending });
        load();
      })
      .catch((e: unknown) => toast.error(errorMessage(e), { id: pending }));
  }, [finishId, oauthError, setParams, ws.workspace.id, load]);

  const link = async (i: MyIntegrationAccount) => {
    setBusy(i.integrationId);
    try {
      const { url } = await api.integrations({ action: 'linkMeStart', workspaceId: ws.workspace.id, integrationId: i.integrationId }) as { url: string };
      if (!/^https:\/\//.test(url)) throw new Error('Unexpected sign-in address');
      window.location.assign(url);
      if (desktop) { toast.info(FINISH_IN_BROWSER); setBusy(null); }
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(null);
    }
  };
  const unlink = async (i: MyIntegrationAccount, remoteUserId: string, label: string) => {
    if (!confirm(`Unlink ${label}? Its ${PROVIDER_LABEL[i.provider]} activity will no longer show as yours.`)) return;
    setBusy(remoteUserId);
    try {
      await api.integrations({ action: 'unlinkMe', workspaceId: ws.workspace.id, integrationId: i.integrationId, remoteUserId });
      toast.success('Unlinked');
      load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
    setBusy(null);
  };

  return (
    <>
      <MyAgent />
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Linked accounts</h1>
        <p className="mt-1 text-sm text-fg-muted">
          Use a different email in Linear or Plane? Link those accounts to {ws.me.email}. Their assignments then show as yours, their comments carry your name, and assigning you here assigns that account there.
        </p>
      </div>
      {!items ? <Spinner /> : items.length === 0 ? (
        <EmptyState icon={<Link2 size={24} />} title="Nothing to link yet" body={ws.can('integrations.manage') ? 'Connect Plane in Settings → Integrations first.' : 'An admin hasn’t connected Plane to this workspace yet.'} />
      ) : (
        <div className="space-y-4">
          {items.map((i) => (
            <section key={i.integrationId} className="rounded-lg border border-border bg-elevated" aria-label={`${PROVIDER_LABEL[i.provider]} · ${i.name}`}>
              <header className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
                <p className="min-w-0 flex-1 font-medium">{PROVIDER_LABEL[i.provider]} · {i.name}</p>
                {i.canSelfLink && (
                  <Button size="sm" variant={i.accounts.length ? 'secondary' : 'primary'} disabled={busy !== null} onClick={() => void link(i)}>
                    {busy === i.integrationId ? <Spinner /> : <ExternalLink size={14} aria-hidden />}
                    {i.accounts.length ? 'Link another account' : `Link my ${PROVIDER_LABEL[i.provider]} account`}
                  </Button>
                )}
              </header>
              {i.accounts.length === 0 ? (
                <p className="px-4 py-3 text-sm text-fg-muted">
                  No {PROVIDER_LABEL[i.provider]} account is linked to you.{' '}
                  {i.canSelfLink ? `Click the button and sign in to ${PROVIDER_LABEL[i.provider]} with the account you use there (any email).` : 'Ask a workspace admin to match you under Settings → Integrations → People.'}
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {i.accounts.map((a) => (
                    <li key={a.remoteUserId} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                      <UserRound size={15} className="text-fg-subtle" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium">{a.name}</span>{a.email && <span className="text-fg-muted"> · {a.email}</span>}
                        <span className="ml-2 text-xs text-fg-subtle">{MATCH_LABEL[a.match]}</span>
                      </span>
                      {a.match !== 'email' && (
                        <Button size="icon" variant="ghost" aria-label={`Unlink ${a.email ?? a.name}`} disabled={busy !== null} onClick={() => void unlink(i, a.remoteUserId, a.email ?? a.name)}><X size={14} /></Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}
    </>
  );
}
