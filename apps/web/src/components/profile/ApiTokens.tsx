import { useCallback, useEffect, useState } from 'react';
import { collection, limit, query, where } from '@yg/localdb/client';
import { Copy, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { TOKEN_SCOPES, type ApiToken, type TokenScope } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { useLiveQuery } from '@/hooks/useLive';
import { api, errorMessage } from '@/lib/api';
import { auth, db } from '@/lib/local';
import { cn, timeAgo } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls } from '@/components/ui/misc';

const Card = ({ children, className }: { children: React.ReactNode; className?: string }) => <div className={cn('rounded-lg border border-border bg-elevated', className)}>{children}</div>;

export function Tokens() {
  const ws = useWorkspace();
  const uid = auth.currentUser!.uid;
  const { data } = useLiveQuery<ApiToken>(
    query(collection(db, `workspaces/${ws.workspace.id}/apiTokens`), where('userId', '==', uid), limit(100)),
    (id, d) => ({ ...(d as unknown as ApiToken), id }),
    [ws.workspace.id, uid],
  );
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<TokenScope[]>(['read']);
  const [days, setDays] = useState<number | null>(90);
  const [secret, setSecret] = useState<string | null>(null);
  const create = async () => {
    try {
      const r = await api.createApiToken({ workspaceId: ws.workspace.id, name: name.trim(), scopes, expiresInDays: days });
      setSecret(r.token);
      setName('');
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const active = data.filter((t) => !t.revokedAt).sort((a, b) => b.createdAt - a.createdAt);
  return (
    <>
      <p className="text-sm text-fg-muted">Personal tokens for the Brainiac REST API and MCP server. Tokens act as you, limited to the chosen workspace and scopes.</p>
      {ws.can('tokens.create') && <Button variant="primary" className="mb-4" onClick={() => { setSecret(null); setOpen(true); }}><KeyRound size={14} />New token</Button>}
      <Card className="divide-y divide-border">
        {active.length === 0 && <p className="p-4 text-sm text-fg-subtle">No active tokens.</p>}
        {active.map((t) => (
          <div key={t.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <div className="min-w-0 flex-1"><p className="font-medium">{t.name}</p><p className="font-mono text-xs text-fg-subtle">{t.prefix}… · {t.scopes.join(', ')}</p></div>
            <span className="text-fg-subtle">{t.lastUsedAt ? `used ${timeAgo(t.lastUsedAt)}` : 'never used'}</span>
            <span className="text-fg-subtle">{t.expiresAt ? (t.expiresAt < Date.now() ? 'expired' : `expires ${timeAgo(t.expiresAt)}`) : 'no expiry'}</span>
            <Button size="sm" variant="ghost" onClick={() => confirm('Revoke this token? Clients using it stop working immediately.') && api.revokeApiToken({ workspaceId: ws.workspace.id, tokenId: t.id }).catch((e) => toast.error(errorMessage(e)))}>Revoke</Button>
          </div>
        ))}
      </Card>
      <Dialog open={open} onOpenChange={setOpen} title={secret ? 'Copy your token' : 'New API token'}>
        {secret ? (
          <div className="space-y-3 p-4">
            <p className="text-sm text-fg-muted">This is the only time the token is shown. Store it in a secret manager.</p>
            <div className="flex gap-2"><code className="flex-1 break-all rounded-md bg-bg-subtle p-2 font-mono text-xs">{secret}</code>
              <Button size="icon" onClick={() => navigator.clipboard.writeText(secret).then(() => toast.success('Copied'))} aria-label="Copy token"><Copy size={14} /></Button></div>
            <div className="flex justify-end"><Button variant="primary" onClick={() => { setSecret(null); setOpen(false); }}>Done</Button></div>
          </div>
        ) : (
          <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <Field label="Name"><input required maxLength={80} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Code on laptop" /></Field>
            <fieldset><legend className="mb-1 text-sm font-medium text-fg-muted">Scopes</legend>
              <div className="grid grid-cols-2 gap-1">
                {TOKEN_SCOPES.filter((s) => s !== 'admin' || ws.isAdmin).map((s) => (
                  <label key={s} className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-[var(--yg-accent)]" checked={scopes.includes(s)} onChange={(e) => setScopes((c) => (e.target.checked ? [...c, s] : c.filter((x) => x !== s)))} />{s}</label>
                ))}
              </div>
            </fieldset>
            <Field label="Expiration">
              <select className={inputCls} value={days ?? 0} onChange={(e) => setDays(Number(e.target.value) || null)}>
                <option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>1 year</option><option value={0}>No expiration</option>
              </select>
            </Field>
            <div className="flex justify-end"><Button type="submit" variant="primary" disabled={!name.trim() || !scopes.length}>Create token</Button></div>
          </form>
        )}
      </Dialog>
      <ConnectedApps />
    </>
  );
}

/** OAuth connections made from MCP clients (functions/src/oauth/server.ts). */
function ConnectedApps() {
  const ws = useWorkspace();
  type Grant = Awaited<ReturnType<typeof api.listOAuthGrants>>[number];
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const load = useCallback(() => api.listOAuthGrants({ workspaceId: ws.workspace.id }).then(setGrants, (e: unknown) => toast.error(errorMessage(e))), [ws.workspace.id]);
  useEffect(() => { void load(); }, [load]);
  const revoke = async (g: Grant) => {
    if (!confirm(`Disconnect ${g.clientName}? It loses access immediately.`)) return;
    try { await api.revokeOAuthGrant({ workspaceId: ws.workspace.id, grantId: g.id }); toast.success('Disconnected'); } catch (e) { toast.error(errorMessage(e)); }
    void load();
  };
  return (
    <section className="mt-8" aria-labelledby="connected-apps">
      <h2 id="connected-apps" className="mb-1 font-medium">Connected apps</h2>
      <p className="mb-3 text-sm text-fg-muted">MCP clients you allowed with “Connect to Brainiac”. They act as you in this workspace with the listed scopes.</p>
      {grants === null ? <p className="text-sm text-fg-muted">Loading…</p> : grants.length === 0 ? <p className="text-sm text-fg-muted">No connected apps.</p> : (
        <Card className="divide-y divide-border">
          {grants.map((g) => (
            <div key={g.id} className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{g.clientName} <span className="text-xs font-normal text-fg-subtle">{g.clientHost}</span></p>
                <p className="truncate text-xs text-fg-muted">{g.readOnly ? 'read-only · ' : ''}{g.scopes.join(', ')} · connected {timeAgo(g.createdAt)}{g.lastUsedAt ? ` · used ${timeAgo(g.lastUsedAt)}` : ''}</p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => void revoke(g)}>Disconnect</Button>
            </div>
          ))}
        </Card>
      )}
    </section>
  );
}
