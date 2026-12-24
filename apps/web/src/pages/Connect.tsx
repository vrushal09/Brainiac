import { BrainiacAgentIcon } from '@/components/ui/BrainiacAgentIcon';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { collection, getDocs, limit, query } from '@brainiac/localdb/client';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { db } from '@/lib/local';
import { cn } from '@/lib/utils';
import { useSession } from '@/stores/session';
import { Button } from '@/components/ui/Button';
import { Field, inputCls } from '@/components/ui/misc';

/** OAuth consent for remote MCP clients (functions/src/oauth/server.ts, docs/OAUTH.md). */

const SCOPE_TEXT: Record<string, string> = {
  read: 'Read issues, projects, documents and comments you can see',
  'issues:write': 'Create and edit issues',
  'comments:write': 'Add comments',
  'projects:write': 'Create and edit projects and milestones',
  'documents:write': 'Create and edit documents',
};

type Info = Awaited<ReturnType<typeof api.oauthRequestInfo>>;

export function ConnectPage() {
  const [params] = useSearchParams();
  const requestId = params.get('request') ?? '';
  const user = useSession((s) => s.user)!;
  const [info, setInfo] = useState<Info | null>(null);
  const validLink = /^[A-Za-z0-9_-]{43}$/.test(requestId);
  const [failure, setError] = useState<string | null>(null);
  const error = validLink ? failure : 'This link is incomplete. Start again from the app you are connecting.';
  const [workspaces, setWorkspaces] = useState<{ id: string; name: string }[]>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!validLink) return;
    api.oauthRequestInfo({ requestId }).then(setInfo, (e: unknown) => setError(errorMessage(e)));
    getDocs(query(collection(db, `users/${user.uid}/memberships`), limit(50))).then((s) => {
      const list = s.docs.map((d) => ({ id: d.id, name: (d.get('name') as string) ?? d.id }));
      setWorkspaces(list);
      setWorkspaceId((cur) => cur || list[0]?.id || '');
    }, () => setWorkspaces([]));
  }, [requestId, validLink, user.uid]);

  const decide = async (approve: boolean) => {
    setBusy(true);
    try {
      const { redirectTo } = await api.oauthDecide({ requestId, approve, ...(approve ? { workspaceId } : {}) });
      window.location.assign(redirectTo);
    } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };

  return (
    <main id="main" className="flex min-h-full items-center justify-center bg-bg p-6">
      <div className="w-full max-w-md rounded-xl border border-border bg-elevated p-6 shadow-pop">
        {error ? (
          <>
            <h1 className="mb-2 text-lg font-semibold">Can’t connect this app</h1>
            <p className="text-sm text-fg-muted">{error}</p>
          </>
        ) : !info ? <p className="text-sm text-fg-muted">Loading…</p> : (
          <>
            <div className="mb-4 flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-lg bg-accent-soft text-accent-text"><BrainiacAgentIcon size={20} /></span>
              <div className="min-w-0">
                <h1 className="truncate text-lg font-semibold">Connect {info.clientName}?</h1>
                <p className="truncate text-xs text-fg-muted">Identified by {info.clientHost}</p>
              </div>
            </div>
            <p className="mb-2 text-sm">It will use Brainiac through MCP as <b>{user.email ?? user.displayName}</b>{info.readOnly ? ', read-only' : ''}, and be able to:</p>
            <ul className="mb-4 space-y-1 text-sm">
              {info.scopes.map((s) => <li key={s} className="flex gap-2"><ShieldCheck size={15} className="mt-0.5 shrink-0 text-success" />{SCOPE_TEXT[s] ?? s}</li>)}
            </ul>
            <p className="mb-4 text-xs text-fg-muted">Sensitive changes made by AI agents still need your approval under Brainiac runs.</p>
            <div className={cn('mb-4 rounded-md border p-3 text-sm', info.loopback ? 'border-warning bg-warning/10' : 'border-border')}>
              <p>After you decide, you’ll be sent to <b className="break-all">{info.redirectHost}</b>.</p>
              {info.loopback && (
                <p className="mt-1 flex gap-1.5 text-xs"><AlertTriangle size={14} className="shrink-0" />
                  This is an app on this computer. Only continue if you just started the connection from it.</p>
              )}
            </div>
            {workspaces.length === 0 ? <p className="mb-4 text-sm text-fg-muted">You’re not a member of any workspace yet.</p> : (
              <Field label="Workspace">
                <select className={cn(inputCls, 'mb-4 w-full')} value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)}>
                  {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </Field>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => void decide(false)}>Deny</Button>
              <Button variant="primary" disabled={busy || !workspaceId} onClick={() => void decide(true)}>Allow</Button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
