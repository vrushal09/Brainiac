import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { collection, limit, query } from '@yg/localdb/client';
import { ArrowLeftRight, ChevronRight, KeyRound, Link2, RefreshCw, Unlink, Unplug, Users } from 'lucide-react';
import { toast } from 'sonner';
import {
  apiKeyHelpUrl, MIGRATION_COUNTERS, MIGRATION_PHASE_LABEL, MIGRATION_PHASES, PLANE_CLOUD_API, PROVIDER_LABEL, suggestTeamKey, teamKeySchema,
  type Integration, type IntegrationLink, type IntegrationPerson, type IntegrationProvider, type LinkScope,
} from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { desktop, FINISH_IN_BROWSER } from '@/lib/desktop';
import { RepositorySettings } from './SettingsRepositories';
import { AiAccounts } from '@/components/agents/AiAccounts';
import { useLiveQuery } from '@/hooks/useLive';
import { api, errorMessage } from '@/lib/api';
import { db } from '@/lib/local';
import { cn, timeAgo } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls, Spinner } from '@/components/ui/misc';
import { LinearLogo, PlaneLogo } from '@/components/ui/BrandIcons';

/**
 * Settings → Integrations (admins). Mirrors Linear teams and Plane projects into vBot teams with two-way sync
 * of issues and comments (docs/INTEGRATIONS.md). Status is read live from the database; actions use the
 * `integrations` callable, which validates keys with the provider and stores them encrypted server-side.
 */
export function IntegrationSettings() {
  const ws = useWorkspace();
  const list = useLiveQuery<Integration>(
    query(collection(db, `workspaces/${ws.workspace.id}/integrations`), limit(10)),
    (id, d) => ({ ...(d as unknown as Integration), id }),
    [ws.workspace.id],
  );
  const [connect, setConnect] = useState<IntegrationProvider | null>(null);
  const [options, setOptions] = useState<OAuthOptions | null>(null);
  const [opening, setOpening] = useState<IntegrationProvider | null>(null);
  /** The connection just made: its team / project picker opens by itself. */
  const [fresh, setFresh] = useState<string | null>(null);
  /** The provider whose connections are open in the popup. */
  const [listing, setListing] = useState<IntegrationProvider | null>(null);
  const [params, setParams] = useSearchParams();
  const sorted = useMemo(() => [...list.data].sort((a, b) => a.createdAt - b.createdAt), [list.data]);

  useEffect(() => {
    api.integrations({ action: 'oauthOptions', workspaceId: ws.workspace.id })
      .then((o) => setOptions(o as OAuthOptions)).catch(() => setOptions(NO_OAUTH));
  }, [ws.workspace.id]);

  // Back from Linear/Plane's consent page: finish the connection as the signed-in user.
  const finishId = params.get('oauth');
  const oauthError = params.get('oauthError');
  useEffect(() => {
    if (!finishId && !oauthError) return;
    setParams({}, { replace: true });
    if (oauthError) { toast.error(oauthError.slice(0, 200)); return; }
    const pending = toast.loading('Finishing the connection…');
    api.integrations({ action: 'oauthFinish', workspaceId: ws.workspace.id, finishId: finishId! })
      .then((r) => {
        const i = r as Integration;
        toast.success(`Connected to ${i.name}. Now link a ${i.provider === 'linear' ? 'team' : 'project'}.`, { id: pending });
        setListing(i.provider);
        if (!Object.keys(i.links ?? {}).length) setFresh(i.id);
      })
      .catch((e: unknown) => toast.error(errorMessage(e), { id: pending }));
  }, [finishId, oauthError, setParams, ws.workspace.id]);

  // One click goes straight to the provider; without a registered app on this server it asks for an API key.
  const start = async (provider: IntegrationProvider) => {
    if (!options?.[provider]) { setConnect(provider); return; }
    setOpening(provider);
    try {
      await startOAuth(ws.workspace.id, provider);
      if (desktop) setOpening(null);
    } catch (e) {
      toast.error(errorMessage(e));
      setOpening(null);
    }
  };
  const pickDone = useCallback(() => setFresh(null), []);

  return (
    <>
      <h1 className="mb-6 text-xl font-semibold">Integrations</h1>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-elevated px-4 py-3">
        <h2 className="mr-auto font-medium">Task integration</h2>
        {PROVIDERS.map((provider) => {
          const mine = sorted.filter((i) => i.provider === provider);
          // Linear is switched off for new connections; an existing one can still be managed.
          if (provider === 'linear' && !mine.length) return null;
          const Logo = provider === 'plane' ? PlaneLogo : LinearLogo;
          if (!mine.length) {
            return <Button key={provider} disabled={!options || list.loading || opening !== null} onClick={() => void start(provider)}>{opening === provider ? <Spinner /> : <Logo />}Connect to {PROVIDER_LABEL[provider]}</Button>;
          }
          const linked = mine.reduce((n, i) => n + Object.keys(i.links ?? {}).length, 0);
          const healthy = mine.every((i) => i.status === 'active');
          return (
            <Button key={provider} aria-label={`${PROVIDER_LABEL[provider]} connected`} onClick={() => setListing(provider)}>
              <Logo />Connected
              <span className={cn('rounded-full px-1.5 text-xs', healthy ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger')}>{healthy ? linked : '!'}</span>
              <ChevronRight size={14} aria-hidden />
            </Button>
          );
        })}
      </div>
      <Dialog open={listing !== null && sorted.some((i) => i.provider === listing)} onOpenChange={(o) => !o && setListing(null)} title={listing ? PROVIDER_LABEL[listing] : ''} className="w-[min(760px,calc(100vw-24px))]">
        {listing && (
          <div className="space-y-4 p-4">
            {sorted.filter((i) => i.provider === listing).map((i) => <IntegrationCard key={i.id} integration={i} options={options ?? NO_OAUTH} pick={fresh === i.id} onPicked={pickDone} />)}
            <div className="flex justify-end">
              <Button size="sm" disabled={!options || opening !== null} onClick={() => void start(listing)}>{opening === listing ? <Spinner /> : null}Connect another {PROVIDER_LABEL[listing]} workspace</Button>
            </div>
          </div>
        )}
      </Dialog>
      {ws.can('agents.manage') && <RepositorySettings github={options ? options.github ?? null : undefined} />}
      {(ws.can('agents.manage') || desktop) && <AiAccounts />}
      <Dialog open={connect !== null} onOpenChange={(o) => !o && setConnect(null)} title={connect ? `Connect ${PROVIDER_LABEL[connect]}` : ''}>
        {connect && <ConnectForm provider={connect} onDone={() => setConnect(null)} />}
      </Dialog>
    </>
  );
}

/** `github` = where to choose repositories for vBot's GitHub App; null = one-click Git isn't set up. */
interface OAuthOptions { linear: boolean; plane: boolean; github: string | null }
const NO_OAUTH: OAuthOptions = { linear: false, plane: false, github: null };
const PROVIDERS: IntegrationProvider[] = ['plane', 'linear'];

/** Sends the browser to the provider's consent page; it comes back to this page with `?oauth=…`. */
async function startOAuth(workspaceId: string, provider: IntegrationProvider, extra: { integrationId?: string } = {}) {
  const { url } = await api.integrations({ action: 'oauthStart', workspaceId, provider, ...extra } as Parameters<typeof api.integrations>[0]) as { url: string };
  if (!/^https:\/\//.test(url)) throw new Error('Unexpected sign-in address');
  window.location.assign(url); // the desktop app opens this in the system browser
  if (desktop) toast.info(FINISH_IN_BROWSER);
}

function ConnectForm({ provider, onDone }: { provider: IntegrationProvider; onDone: () => void }) {
  const ws = useWorkspace();
  const [apiKey, setApiKey] = useState('');
  const [slug, setSlug] = useState('');
  const [selfHosted, setSelfHosted] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const cleanSlug = slugFrom(slug);
  const submit = async () => {
    setBusy(true);
    try {
      const i = await api.integrations({
        action: 'connect', workspaceId: ws.workspace.id, provider, apiKey: apiKey.trim(),
        ...(provider === 'plane' ? { workspaceSlug: cleanSlug, baseUrl: selfHosted ? baseUrl.trim() : PLANE_CLOUD_API } : {}),
      } as Parameters<typeof api.integrations>[0]) as Integration;
      toast.success(`Connected to ${i.name}. Now link a ${provider === 'linear' ? 'team' : 'project'}.`);
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    }
    setBusy(false);
  };
  return (
    <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <KeySteps provider={provider} />
      <Field label="API key">
        <input required type="password" autoComplete="off" className={inputCls} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={provider === 'linear' ? 'lin_api_…' : 'plane_api_…'} />
      </Field>
      {provider === 'plane' && (
        <>
          <Field label="Plane workspace" hint="Your workspace URL or slug, e.g. app.plane.so/acme → acme">
            <input required className={inputCls} value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="acme" />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-[var(--yg-accent)]" checked={selfHosted} onChange={(e) => setSelfHosted(e.target.checked)} />Self-hosted Plane
          </label>
          {selfHosted && (
            <Field label="Plane URL" hint="Public https:// address of your instance. Private and internal addresses are blocked.">
              <input required className={inputCls} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://plane.example.com" />
            </Field>
          )}
        </>
      )}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={busy || apiKey.trim().length < 8 || (provider === 'plane' && !cleanSlug)}>{busy ? 'Checking…' : 'Connect'}</Button>
      </div>
    </form>
  );
}

/** Accepts a pasted Plane URL (https://app.plane.so/acme/projects/…) or a bare slug. */
function slugFrom(v: string): string {
  const t = v.trim();
  const m = /^(?:https?:\/\/)?[^/]*plane[^/]*\/([A-Za-z0-9_-]+)/i.exec(t);
  return (m?.[1] ?? t).replace(/[^A-Za-z0-9_-]/g, '');
}

function KeySteps({ provider }: { provider: IntegrationProvider }) {
  const help = apiKeyHelpUrl(provider);
  return (
    <div className="rounded-md bg-hover p-3 text-sm">
      <p className="mb-1 font-medium">Where to get the key</p>
      {provider === 'linear' ? (
        <ol className="list-decimal space-y-0.5 pl-5 text-fg-muted">
          <li>Open <a className="text-accent-text underline" href={help!} target="_blank" rel="noopener noreferrer">Linear → Settings → Security &amp; access</a>.</li>
          <li>Under <b>Personal API keys</b>, click <b>New API key</b>, name it “vBot”, and create it.</li>
          <li>Copy the key (starts with <code>lin_api_</code>) and paste it below.</li>
        </ol>
      ) : (
        <ol className="list-decimal space-y-0.5 pl-5 text-fg-muted">
          <li>In Plane, open your avatar menu → <b>Profile settings</b> → <b>Personal Access Tokens</b>.</li>
          <li>Click <b>Add personal access token</b>, name it “vBot”, and create it.</li>
          <li>Copy the token and paste it below with your workspace (from your Plane URL).</li>
        </ol>
      )}
      <p className="mt-2 text-xs text-fg-subtle">The key is checked with {PROVIDER_LABEL[provider]}, stored encrypted, and never shown again. vBot&apos;s changes appear in {PROVIDER_LABEL[provider]} as the key&apos;s owner.</p>
    </div>
  );
}

function IntegrationCard({ integration: i, options, pick, onPicked }: { integration: Integration; options: OAuthOptions; pick: boolean; onPicked: () => void }) {
  const ws = useWorkspace();
  const [linking, setLinking] = useState(false);
  const [rekey, setRekey] = useState(false);
  const [people, setPeople] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const links = Object.values(i.links ?? {}).sort((a, b) => a.createdAt - b.createdAt);
  const noun = i.provider === 'linear' ? 'team' : 'project';
  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try { await fn(); if (ok) toast.success(ok); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const base = { workspaceId: ws.workspace.id, integrationId: i.id };
  const oauth = i.auth === 'oauth';
  const canReconnect = options[i.provider] && (i.provider === 'linear' || i.baseUrl === PLANE_CLOUD_API);
  const reconnect = () => run('reconnect', () => startOAuth(ws.workspace.id, i.provider, { integrationId: i.id }));
  return (
    <section className="rounded-lg border border-border bg-elevated" aria-label={`${PROVIDER_LABEL[i.provider]} integration`}>
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{PROVIDER_LABEL[i.provider]} · {i.name}</p>
          <p className="text-xs text-fg-subtle">
            {oauth ? `Connected by ${i.account?.name || 'vBot'} · signs in automatically` : `API key of ${i.account?.name || 'unknown user'}`}{i.baseUrl && i.baseUrl !== PLANE_CLOUD_API ? ` · ${i.baseUrl}` : ''}
          </p>
        </div>
        <span className={cn('rounded-full px-2 py-0.5 text-xs', i.status === 'active' ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger')}>
          {i.status === 'active' ? 'Active' : 'Needs attention'}
        </span>
        <Button size="sm" onClick={() => setLinking(true)} disabled={i.status !== 'active'}><Link2 size={14} />Link {noun}</Button>
        <Button size="sm" variant="ghost" onClick={() => setPeople(true)} disabled={i.status !== 'active'}><Users size={14} />People</Button>
        <Button size="sm" variant="ghost" aria-label="Sync now" disabled={busy !== null || !links.length || i.status !== 'active'}
          onClick={() => run('all', () => api.integrations({ action: 'sync', ...base }), 'Synced')}>
          {busy === 'all' ? <Spinner /> : <RefreshCw size={14} />}
        </Button>
        {canReconnect && (oauth || i.status !== 'active') && <Button size="sm" variant={i.status !== 'active' ? 'primary' : 'ghost'} disabled={busy !== null} onClick={reconnect}>Reconnect</Button>}
        {!oauth && <Button size="icon" variant="ghost" aria-label="Update API key" onClick={() => setRekey(true)}><KeyRound size={14} /></Button>}
        <Button size="icon" variant="ghost" aria-label="Disconnect" title="Disconnect" onClick={() => {
          if (!confirm(`Disconnect ${PROVIDER_LABEL[i.provider]}? Sync stops and vBot's stored access is deleted. Linked vBot projects and their issues stay in this workspace.`)) return;
          void run('disconnect', () => api.integrations({ action: 'disconnect', ...base }), 'Disconnected');
        }}><Unplug size={14} /></Button>
      </header>
      {i.status !== 'active' && i.lastError && <p className="border-b border-border px-4 py-2 text-sm text-danger">{i.lastError.replace(/[.\s]+$/, '')}. {canReconnect ? 'Reconnect' : 'Update the API key'} to resume syncing.</p>}
      {links.length === 0 ? (
        <p className="px-4 py-4 text-sm text-fg-muted">No {noun}s linked yet. Link one to import its issues into a new vBot team.</p>
      ) : (
        <ul className="divide-y divide-border">
          {links.map((l) => <LinkRow key={l.id} link={l} integration={i} busy={busy === l.id} onSync={() => run(l.id, () => api.integrations({ action: 'sync', ...base, linkId: l.id }), 'Synced')}
            onUnlink={() => {
              if (!confirm(`Stop syncing ${l.remoteName}? The vBot project and its issues stay; changes no longer flow between the two.`)) return;
              void run(l.id, () => api.integrations({ action: 'unlink', ...base, linkId: l.id }), 'Unlinked');
            }} />)}
        </ul>
      )}
      {links.length > 0 && <MigrationPanel integration={i} busy={busy === 'migrate'} onStart={() => {
        if (!confirm(`Import everything from ${PROVIDER_LABEL[i.provider]} into the linked projects? This copies archived issues, all comments, relations, links, attachments and embedded images, ${i.provider === 'linear' ? 'project milestones and updates, and documents' : 'modules and pages'}. It runs in the background and two-way sync keeps running. Safe to run again.`)) return;
        void run('migrate', () => api.integrations({ action: 'migrate', ...base }), 'Import started — it continues in the background');
      }} />}
      <Dialog open={linking || pick} onOpenChange={(o) => { setLinking(o); if (!o) onPicked(); }} title={`Link a ${PROVIDER_LABEL[i.provider]} ${noun}`}>
        {(linking || pick) && <LinkForm integration={i} onDone={() => { setLinking(false); onPicked(); }} />}
      </Dialog>
      <Dialog open={people} onOpenChange={setPeople} title={`${PROVIDER_LABEL[i.provider]} people`}>
        {people && <PeoplePanel integration={i} />}
      </Dialog>
      <Dialog open={rekey} onOpenChange={setRekey} title="Update API key">
        {rekey && <RekeyForm integration={i} onDone={() => setRekey(false)} />}
      </Dialog>
    </section>
  );
}

function MigrationPanel({ integration: i, busy, onStart }: { integration: Integration; busy: boolean; onStart: () => void }) {
  const m = i.migration;
  const running = m?.state === 'running';
  const counts = m ? MIGRATION_COUNTERS.filter((k) => m.counts?.[k]).map((k) => `${m.counts[k]} ${k}`).join(' · ') : '';
  return (
    <div className="border-t border-border px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">Import everything</p>
          <p className="text-xs text-fg-subtle">
            {!m ? 'Copy the full history into vBot: archived issues, every comment, relations, links, files and images, milestones, project updates, modules and documents.'
              : running ? `Running: ${MIGRATION_PHASE_LABEL[m.phase]}… (started ${timeAgo(m.startedAt)})`
                : m.state === 'done' ? `Finished ${m.finishedAt ? timeAgo(m.finishedAt) : ''}` : `Stopped: ${m.lastError ?? 'unknown error'}`}
          </p>
        </div>
        <Button size="sm" variant={m ? 'ghost' : 'primary'} disabled={busy || running || i.status !== 'active'} onClick={onStart}>
          {busy || running ? <Spinner /> : <ArrowLeftRight size={14} />}{m ? 'Run again' : 'Import everything'}
        </Button>
      </div>
      {m && (
        <div className="mt-2 space-y-1">
          <ol className="flex flex-wrap gap-1 text-xs">
            {MIGRATION_PHASES.filter((p) => p !== 'done').map((p) => {
              const idx = MIGRATION_PHASES.indexOf(p);
              const cur = MIGRATION_PHASES.indexOf(m.phase);
              return <li key={p} className={cn('rounded px-1.5 py-0.5', idx < cur || m.state === 'done' ? 'bg-success/10 text-success' : idx === cur && running ? 'bg-accent-soft text-fg' : 'bg-hover text-fg-subtle')}>{MIGRATION_PHASE_LABEL[p]}</li>;
            })}
          </ol>
          {counts && <p className="text-xs text-fg-muted">Copied: {counts}</p>}
          {m.lastError && running && <p className="text-xs text-danger">Last error (will retry): {m.lastError}</p>}
          {m.skippedTotal > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-fg-muted">{m.skippedTotal} item{m.skippedTotal > 1 ? 's' : ''} not copied</summary>
              <ul className="mt-1 max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-fg-subtle">
                {m.skipped.map((x, n) => <li key={n}><span className="text-fg-muted">{x.what}</span>: {x.reason}</li>)}
                {m.skippedTotal > m.skipped.length && <li>…and {m.skippedTotal - m.skipped.length} more</li>}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

function LinkRow({ link: l, integration: i, busy, onSync, onUnlink }: { link: IntegrationLink; integration: Integration; busy: boolean; onSync: () => void; onUnlink: () => void }) {
  const ws = useWorkspace();
  const team = ws.teamById.get(l.teamId);
  const live = l.webhook === 'active';
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
      <div className="min-w-0 flex-1">
        <p className="truncate">
          <span className="font-medium">{l.remoteName}</span> <span className="text-fg-subtle">({l.remoteKey})</span>
          <ArrowLeftRight size={12} className="mx-2 inline text-fg-subtle" aria-label="syncs with" />
          <span className="font-medium">{team ? `${team.name} (${team.key})` : 'vBot project'}</span>
          {l.scope === 'mine' && <span className="ml-2 rounded bg-surface-2 px-1.5 py-0.5 text-xs text-fg-muted">Only {l.ownerUid === ws.me.userId ? 'my' : `${ws.memberById.get(l.ownerUid ?? '')?.displayName ?? 'one person'}'s`} issues</span>}
        </p>
        <p className="text-xs text-fg-subtle">
          {l.importing ? 'Importing issues…' : l.lastSyncAt ? `Synced ${timeAgo(l.lastSyncAt)}` : 'Not synced yet'}
          {' · '}{l.pulled} in · {l.pushed} out
          {' · '}{live ? 'Live updates' : `Checks ${PROVIDER_LABEL[i.provider]} every 5 minutes`}
        </p>
        {l.lastError && <p className="text-xs text-danger">{l.lastError}</p>}
      </div>
      <Button size="icon" variant="ghost" aria-label={`Sync ${l.remoteName} now`} disabled={busy || i.status !== 'active'} onClick={onSync}>{busy ? <Spinner /> : <RefreshCw size={14} />}</Button>
      <Button size="icon" variant="ghost" aria-label={`Unlink ${l.remoteName}`} disabled={busy} onClick={onUnlink}><Unlink size={14} /></Button>
    </li>
  );
}

interface RemoteTeam { id: string; key: string; name: string; linkedTeamId: string | null }

function LinkForm({ integration: i, onDone }: { integration: Integration; onDone: () => void }) {
  const ws = useWorkspace();
  const [teams, setTeams] = useState<RemoteTeam[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteId, setRemoteId] = useState('');
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [priv, setPriv] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  // Personal workspaces default to "only my issues"; organizations to the whole team (everyone's tickets).
  const [scope, setScope] = useState<LinkScope>(ws.workspace.kind === 'personal' ? 'mine' : 'team');
  const noun = i.provider === 'linear' ? 'team' : 'project';
  useEffect(() => {
    api.integrations({ action: 'listRemoteTeams', workspaceId: ws.workspace.id, integrationId: i.id })
      .then((r) => setTeams(r as RemoteTeam[])).catch((e: unknown) => setError(errorMessage(e)));
  }, [ws.workspace.id, i.id]);
  const pick = (id: string) => {
    setRemoteId(id);
    const t = teams?.find((x) => x.id === id);
    if (t) {
      setKey(suggestTeamKey(t.key, ws.teams.map((x) => x.key), i.provider));
      setName(t.name);
    }
  };
  // Keys taken when the form was submitted. While linking, the new team shows up in ws.teams (live listener) with this
  // very key; judging the key against that list flagged the team's own key as "used by another team".
  const [frozenKeys, setFrozenKeys] = useState<string[] | null>(null);
  const takenKeys = frozenKeys ?? ws.teams.map((t) => t.key);
  const keyOk = teamKeySchema.safeParse(key).success && !takenKeys.includes(key);
  const submit = async () => {
    setFrozenKeys(ws.teams.map((t) => t.key));
    setBusy(true);
    try {
      if (mode === 'new') {
        await api.integrations({ action: 'createRemoteTeam', workspaceId: ws.workspace.id, integrationId: i.id, name: name.trim(), teamKey: key, private: priv, scope });
        toast.success(`Created in ${PROVIDER_LABEL[i.provider]} and linked`);
        onDone();
        return;
      }
      const r = await api.integrations({ action: 'link', workspaceId: ws.workspace.id, integrationId: i.id, remoteId, teamKey: key, teamName: name.trim(), private: priv, scope }) as { importing: boolean };
      toast.success(r.importing ? 'Linked. Importing the rest of the issues in the background…' : 'Linked and imported');
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
      setFrozenKeys(null);
    } finally {
      setBusy(false);
    }
  };
  const linkAll = async () => {
    setBusy(true);
    try {
      const r = await api.integrations({ action: 'linkAll', workspaceId: ws.workspace.id, integrationId: i.id, scope }) as { linked: { remote: string; error?: string }[]; remaining: number };
      const failed = r.linked.filter((l) => l.error);
      const ok = r.linked.length - failed.length;
      if (ok) toast.success(`Linked ${ok} ${noun}${ok === 1 ? '' : 's'}. Their issues import in the background over the next few minutes.`);
      if (failed.length) toast.error(`Couldn't link ${failed.map((f) => `${f.remote} (${f.error})`).join(', ')}`);
      if (r.remaining) toast.info(`${r.remaining} more left — click Link all again.`);
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const newOk = mode === 'new' && name.trim() && keyOk;
  if (error) return <p className="p-4 text-sm text-danger">{error}</p>;
  if (!teams) return <div className="p-4"><Spinner /></div>;
  const available = teams.filter((t) => !t.linkedTeamId);
  const scopePicker = (
    <fieldset className="space-y-1.5">
      <legend className="mb-1 text-xs font-medium text-fg-muted">Which issues?</legend>
      {([
        ['team', `Everyone's issues in the ${noun}`, `Organization level: the whole ${noun} is mirrored and every member works on it from vBot, in both directions.`],
        ['mine', 'Only issues assigned to me', `Personal level: just your ${PROVIDER_LABEL[i.provider]} tickets, synced both ways with vBot.`],
      ] as const).map(([v, label, hint]) => (
        <label key={v} className="flex cursor-pointer gap-2 rounded-md border border-border p-2 text-sm has-[:checked]:border-accent">
          <input type="radio" name="scope" className="mt-0.5 accent-[var(--yg-accent)]" checked={scope === v} onChange={() => setScope(v)} />
          <span><span className="font-medium">{label}</span><span className="block text-xs text-fg-muted">{hint}</span></span>
        </label>
      ))}
    </fieldset>
  );
  if (mode === 'new') {
    return (
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <p className="text-sm text-fg-muted">Creates a new {noun} in {PROVIDER_LABEL[i.provider]} ({i.name}) and a vBot team synced with it.</p>
        {scopePicker}
        <div className="grid grid-cols-[1fr_8rem] gap-2">
          <Field label="Name"><input autoFocus required className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
          <Field label="Key"><input required className={inputCls} value={key} onChange={(e) => setKey(e.target.value.toUpperCase())} maxLength={6} aria-invalid={!keyOk} /></Field>
        </div>
        {key && !keyOk && <p className="text-xs text-danger">Use 2–6 uppercase letters or digits not used by another project.</p>}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-[var(--yg-accent)]" checked={priv} onChange={(e) => setPriv(e.target.checked)} />Private in vBot (only its members and admins see these issues)
        </label>
        <div className="flex justify-between">
          <Button type="button" variant="ghost" onClick={() => { setMode('existing'); setName(''); setKey(''); }}>Back</Button>
          <Button type="submit" variant="primary" disabled={!newOk || busy}>{busy ? 'Creating…' : `Create ${noun}`}</Button>
        </div>
      </form>
    );
  }
  return (
    <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      {scopePicker}
      {available.length > 1 && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
          <p className="text-sm">Bring in all {available.length} {noun}s at once?</p>
          <Button type="button" size="sm" disabled={busy} onClick={() => void linkAll()}>{busy ? 'Linking…' : 'Link all'}</Button>
        </div>
      )}
      <Field label={`${PROVIDER_LABEL[i.provider]} ${noun}`}>
        <select required className={inputCls} value={remoteId} onChange={(e) => pick(e.target.value)}>
          <option value="" disabled>Choose a {noun}…</option>
          {available.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.key})</option>)}
        </select>
      </Field>
      {available.length === 0 && <p className="text-xs text-fg-muted">Every {noun} is already linked.</p>}
      <p className="text-xs text-fg-muted">
        Or <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={() => { setMode('new'); setRemoteId(''); setName(''); setKey(''); }}>create a new {noun} in {PROVIDER_LABEL[i.provider]}</button>.
      </p>
      {remoteId && (
        <>
          <div className="grid grid-cols-[1fr_8rem] gap-2">
            <Field label="vBot project name"><input required className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
            <Field label="Project key"><input required className={inputCls} value={key} onChange={(e) => setKey(e.target.value.toUpperCase())} maxLength={6} aria-invalid={!keyOk} /></Field>
          </div>
          {!keyOk && <p className="text-xs text-danger">Use 2–6 uppercase letters or digits not used by another project.</p>}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-[var(--yg-accent)]" checked={priv} onChange={(e) => setPriv(e.target.checked)} />Private team (only its members and admins see these issues)
          </label>
          <p className="text-xs text-fg-subtle">
            vBot creates the team with the {noun}&apos;s workflow states and labels, imports its issues{scope === 'mine' ? ' assigned to you' : ''} (except archived ones) with their comments, and keeps them in sync. People are matched by email; others appear by name on comments.
          </p>
        </>
      )}
      <div className="flex items-center justify-end gap-3">
        {busy && <p role="status" className="text-xs text-fg-muted">Creating the project and importing its issues — this can take a minute.</p>}
        <Button type="submit" variant="primary" disabled={!remoteId || !keyOk || !name.trim() || busy}>{busy ? <><Spinner className="h-3 w-3 border-accent-fg/40 border-t-accent-fg" />Linking…</> : `Link ${noun}`}</Button>
      </div>
    </form>
  );
}

/**
 * Who each Linear/Plane person is in vBot. Same-email matches are automatic; admins match the rest (people who
 * use another email there). Members can also link themselves under Settings → Linked accounts.
 */
function PeoplePanel({ integration: i }: { integration: Integration }) {
  const ws = useWorkspace();
  const [people, setPeople] = useState<IntegrationPerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const load = useCallback(() => {
    api.integrations({ action: 'listPeople', workspaceId: ws.workspace.id, integrationId: i.id })
      .then((r) => setPeople(r as IntegrationPerson[])).catch((e: unknown) => setError(errorMessage(e)));
  }, [ws.workspace.id, i.id]);
  useEffect(load, [load]);
  const members = useMemo(() => [...ws.members].sort((a, b) => a.displayName.localeCompare(b.displayName)), [ws.members]);
  const save = async (p: IntegrationPerson, uid: string | null) => {
    setBusy(p.remoteUserId);
    try {
      const r = await api.integrations({ action: 'setPerson', workspaceId: ws.workspace.id, integrationId: i.id, remoteUserId: p.remoteUserId, uid }) as { updatedIssues: number };
      toast.success(uid ? `Matched${r.updatedIssues ? ` · ${r.updatedIssues} issue${r.updatedIssues === 1 ? '' : 's'} reassigned` : ''}` : 'Match removed');
      load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
    setBusy(null);
  };
  if (error) return <p className="p-4 text-sm text-danger">{error}</p>;
  if (!people) return <div className="p-4"><Spinner /></div>;
  const q = filter.trim().toLowerCase();
  const shown = people.filter((p) => !q || p.name.toLowerCase().includes(q) || p.email?.includes(q));
  const unmatched = people.filter((p) => !p.uid).length;
  return (
    <div className="space-y-3 p-4">
      <p className="text-sm text-fg-muted">
        People with the same email are matched automatically. Match anyone who uses a different email in {PROVIDER_LABEL[i.provider]}, or let them link themselves under <b>Settings → Linked accounts</b>.
        {unmatched > 0 && <> <b>{unmatched}</b> not matched.</>}
      </p>
      {people.length > 8 && <input className={inputCls} placeholder="Filter people" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter people" />}
      <ul className="max-h-[50vh] divide-y divide-border overflow-y-auto rounded-md border border-border">
        {shown.map((p) => (
          <li key={p.remoteUserId} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{p.name}</p>
              <p className="truncate text-xs text-fg-subtle">{p.email ?? 'no email shared'}{p.match && ` · ${p.match === 'email' ? 'same email' : p.match === 'self' ? 'verified by them' : 'matched by admin'}`}</p>
            </div>
            <select
              className={cn(inputCls, 'w-48')} aria-label={`vBot member for ${p.name}`} disabled={busy !== null}
              value={p.uid ?? ''} onChange={(e) => void save(p, e.target.value || null)}
            >
              <option value="">Not matched</option>
              {members.map((m) => <option key={m.userId} value={m.userId}>{m.displayName} ({m.email})</option>)}
            </select>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RekeyForm({ integration: i, onDone }: { integration: Integration; onDone: () => void }) {
  const ws = useWorkspace();
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form className="space-y-3 p-4" onSubmit={(e) => {
      e.preventDefault();
      setBusy(true);
      api.integrations({ action: 'updateKey', workspaceId: ws.workspace.id, integrationId: i.id, apiKey: apiKey.trim() })
        .then(() => { toast.success('API key updated; syncing resumes'); onDone(); })
        .catch((err) => toast.error(errorMessage(err)))
        .finally(() => setBusy(false));
    }}>
      <Field label={`New ${PROVIDER_LABEL[i.provider]} API key`}>
        <input required type="password" autoComplete="off" className={inputCls} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
      </Field>
      <div className="flex justify-end"><Button type="submit" variant="primary" disabled={busy || apiKey.trim().length < 8}>{busy ? 'Checking…' : 'Update key'}</Button></div>
    </form>
  );
}
