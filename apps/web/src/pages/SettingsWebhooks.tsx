import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Copy, Plus, RotateCw, Trash2, Webhook as WebhookIcon } from 'lucide-react';
import { toast } from 'sonner';
import { WEBHOOK_EVENTS, publicWebhookUrl, type Webhook, type WebhookEvent } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { rest, restJson } from '@/lib/rest';
import { cn, timeAgo } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { StatusBadge } from '@/components/ui/Chips';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState, Field, inputCls } from '@/components/ui/misc';

/** Settings → Webhooks (admins). Thin client over the REST webhook API (docs/WEBHOOKS.md). */

interface Delivery {
  id: string; event: WebhookEvent; createdAt: number; completedAt: number | null; attempts: number;
  state: 'pending' | 'succeeded' | 'failed' | 'canceled'; statusCode: number | null; error: string | null;
}

const EVENT_LABEL: Record<WebhookEvent, string> = {
  'issue.created': 'Issue created', 'issue.updated': 'Issue updated', 'issue.deleted': 'Issue deleted',
  'issue.archived': 'Issue archived', 'comment.created': 'Comment added', 'project.updated': 'Project updated',
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function WebhookSettings() {
  const ws = useWorkspace();
  const base = `/workspaces/${ws.workspace.id}/webhooks`;
  const [hooks, setHooks] = useState<Webhook[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const load = useCallback(() => restJson<Webhook[]>(base).then(setHooks).catch((e) => toast.error(message(e))), [base]);
  useEffect(() => { void load(); }, [load]);

  const patch = async (hook: Webhook, body: Partial<Pick<Webhook, 'enabled'>>) => {
    setHooks((list) => list?.map((h) => (h.id === hook.id ? { ...h, ...body } : h)) ?? null); // optimistic
    try { await rest(`${base}/${hook.id}`, { method: 'PATCH', body }); } catch (e) { toast.error(message(e)); }
    await load();
  };
  const remove = async (hook: Webhook) => {
    if (!confirm(`Delete the webhook to ${hook.url}? Pending deliveries are canceled.`)) return;
    try { await rest(`${base}/${hook.id}`, { method: 'DELETE' }); await load(); toast.success('Webhook deleted'); } catch (e) { toast.error(message(e)); }
  };
  const rotate = async (hook: Webhook) => {
    if (!confirm('Rotate the signing secret? The old secret stops working on the next delivery attempt.')) return;
    try { setSecret((await restJson<{ secret: string }>(`${base}/${hook.id}/rotate-secret`, { method: 'POST' })).secret); } catch (e) { toast.error(message(e)); }
  };

  return (
    <>
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Webhooks</h1>
        <p className="mt-1 text-sm text-fg-muted">
          Send signed HTTPS requests to your services when issues, comments or projects change. Payloads can include private teams and projects.
        </p>
      </div>
      <Button variant="primary" className="mb-4" onClick={() => { setSecret(null); setCreating(true); }} disabled={(hooks?.length ?? 0) >= 25}>
        <Plus size={14} />New webhook
      </Button>
      {hooks === null ? null : hooks.length === 0 ? (
        <EmptyState icon={<WebhookIcon size={24} />} title="No webhooks" body="Add an endpoint to receive events from this workspace." />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-elevated">
          {hooks.map((hook) => <HookRow key={hook.id} hook={hook} base={base} onToggle={() => patch(hook, { enabled: !hook.enabled })} onRotate={() => rotate(hook)} onDelete={() => remove(hook)} />)}
        </ul>
      )}
      <Dialog open={creating || !!secret} onOpenChange={(o) => { if (!o) { setCreating(false); setSecret(null); } }} title={secret ? 'Copy your signing secret' : 'New webhook'}>
        {secret ? (
          <div className="space-y-3 p-4">
            <p className="text-sm text-fg-muted">This is the only time the secret is shown. Store it with your receiver and verify the <code>Brainiac-Signature</code> header.</p>
            <div className="flex gap-2"><code className="flex-1 break-all rounded-md bg-bg-subtle p-2 font-mono text-xs">{secret}</code>
              <Button size="icon" aria-label="Copy secret" onClick={() => navigator.clipboard.writeText(secret).then(() => toast.success('Copied'))}><Copy size={14} /></Button></div>
            <div className="flex justify-end"><Button variant="primary" onClick={() => { setSecret(null); setCreating(false); }}>Done</Button></div>
          </div>
        ) : (
          <CreateForm base={base} onCreated={(s) => { setSecret(s); setCreating(false); void load(); }} />
        )}
      </Dialog>
    </>
  );
}

function CreateForm({ base, onCreated }: { base: string; onCreated: (secret: string) => void }) {
  const ws = useWorkspace();
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>(['issue.created', 'issue.updated']);
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const urlOk = publicWebhookUrl(url) !== null;
  const submit = async () => {
    setBusy(true);
    try {
      const created = await restJson<{ secret: string }>(base, { method: 'POST', body: { url, events, ...(teamIds.length ? { teamIds } : {}) } });
      onCreated(created.secret);
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusy(false);
    }
  };
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Field label="Endpoint URL">
        <input required className={inputCls} value={url} onChange={(e) => setUrl(e.target.value.trim())} placeholder="https://example.com/brainiac-webhook" aria-invalid={!!url && !urlOk} />
      </Field>
      {url && !urlOk && <p className="text-xs text-danger">Use a public HTTPS URL (port 443 or 8443). Local, private and internal addresses are blocked.</p>}
      <fieldset>
        <legend className="mb-1 text-sm font-medium text-fg-muted">Events</legend>
        <div className="grid grid-cols-2 gap-1">
          {WEBHOOK_EVENTS.map((ev) => (
            <label key={ev} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="accent-[var(--brainiac-accent)]" checked={events.includes(ev)} onChange={() => setEvents((c) => toggle(c, ev))} />{EVENT_LABEL[ev]}
            </label>
          ))}
        </div>
      </fieldset>
      {!ws.singleTeam && (
      <fieldset>
        <legend className="mb-1 text-sm font-medium text-fg-muted">Projects <span className="font-normal text-fg-subtle">(none selected = all projects)</span></legend>
        <div className="grid grid-cols-2 gap-1">
          {ws.teams.map((t) => (
            <label key={t.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="accent-[var(--brainiac-accent)]" checked={teamIds.includes(t.id)} onChange={() => setTeamIds((c) => toggle(c, t.id))} />{t.name}
            </label>
          ))}
        </div>
      </fieldset>
      )}
      <div className="flex justify-end"><Button type="submit" variant="primary" disabled={!urlOk || !events.length || busy}>Create webhook</Button></div>
    </form>
  );
}

function HookRow({ hook, base, onToggle, onRotate, onDelete }: { hook: Webhook; base: string; onToggle: () => void; onRotate: () => void; onDelete: () => void }) {
  const ws = useWorkspace();
  const [open, setOpen] = useState(false);
  const [deliveries, setDeliveries] = useState<Delivery[] | null>(null);
  useEffect(() => {
    if (!open) return;
    restJson<Delivery[]>(`${base}/${hook.id}/deliveries?limit=20`).then(setDeliveries).catch((e) => toast.error(message(e)));
  }, [open, base, hook.id]);
  const teams = hook.teamIds?.map((id) => ws.teamById.get(id)?.name ?? 'Unknown project').join(', ');
  const autoDisabled = !hook.enabled && hook.consecutiveFailures >= 50;
  return (
    <li className="px-4 py-3 text-sm">
      <div className="flex items-center gap-3">
        <button aria-expanded={open} aria-label={open ? 'Hide deliveries' : 'Show deliveries'} onClick={() => setOpen(!open)} className="rounded p-0.5 text-fg-subtle hover:bg-hover">
          <ChevronRight size={14} className={cn('transition-transform', open && 'rotate-90')} />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-xs">{hook.url}</p>
          <p className="truncate text-xs text-fg-subtle">{hook.events.map((e) => EVENT_LABEL[e]).join(' · ')}{ws.singleTeam ? '' : teams ? ` — ${teams}` : ' — all projects'}</p>
        </div>
        <StatusBadge tone={hook.enabled ? 'success' : 'neutral'}>
          {hook.enabled ? 'Enabled' : autoDisabled ? 'Disabled after failures' : 'Disabled'}
        </StatusBadge>
        <label className="flex items-center gap-1.5 text-xs text-fg-muted">
          <input type="checkbox" role="switch" className="accent-[var(--brainiac-accent)]" checked={hook.enabled} onChange={onToggle} aria-label={`Enable webhook to ${hook.url}`} />
        </label>
        <Button size="icon" variant="ghost" aria-label="Rotate secret" onClick={onRotate}><RotateCw size={14} /></Button>
        <Button size="icon" variant="ghost" aria-label="Delete webhook" onClick={onDelete}><Trash2 size={14} /></Button>
      </div>
      {open && (
        <div className="mt-3 ml-7">
          {deliveries === null ? <p className="text-xs text-fg-subtle">Loading deliveries…</p> : deliveries.length === 0 ? (
            <p className="text-xs text-fg-subtle">No deliveries yet.</p>
          ) : (
            <table className="w-full text-xs">
              <caption className="sr-only">Recent deliveries</caption>
              <thead className="text-left text-fg-subtle"><tr><th className="py-1 font-normal">Event</th><th className="font-normal">Result</th><th className="font-normal">Attempts</th><th className="font-normal">When</th></tr></thead>
              <tbody>
                {deliveries.map((d) => (
                  <tr key={d.id} className="border-t border-border/60">
                    <td className="py-1">{EVENT_LABEL[d.event] ?? d.event}</td>
                    <td className={d.state === 'failed' ? 'text-danger' : d.state === 'succeeded' ? 'text-success' : 'text-fg-muted'}>
                      {d.state}{d.statusCode ? ` (HTTP ${d.statusCode})` : d.error ? ` (${d.error.replace(/_/g, ' ')})` : ''}
                    </td>
                    <td>{d.attempts}</td>
                    <td className="text-fg-muted">{timeAgo(d.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </li>
  );
}
