import { useEffect, useMemo, useState } from 'react';
import { Command } from 'cmdk';
import { Dialog as D } from 'radix-ui';
import { useNavigate } from 'react-router';
import { collection, limit, orderBy, query, where, getDocs } from '@yg/localdb/client';
import MiniSearch from 'minisearch';
import { BookOpen, FileText, Hexagon, Inbox, Keyboard, LayoutList, Moon, Plus, Settings, Sun, Users, Laptop } from 'lucide-react';
import { parseIdentifier, type Issue } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { scopedIssueConstraints } from '@/data/issues';
import { db } from '@/lib/local';
import { useShortcut } from '@/hooks/useShortcuts';
import { useStartTour } from '@/hooks/useStartTour';
import { useSession } from '@/stores/session';
import { useUi } from '@/stores/ui';
import { StatusIcon } from '@/components/ui/icons';

/**
 * Command palette + global search. Issue search: identifier exact match, then the database
 * prefix-token query (permission-scoped), ranked client-side with MiniSearch.
 * Not full-text over descriptions — see docs/ARCHITECTURE.md#search.
 */
export function CommandPalette() {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const startTour = useStartTour();
  const { paletteOpen, setPalette, openCreate, setShortcuts } = useUi();
  const setTheme = useSession((s) => s.setTheme);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Issue[]>([]);
  const [searching, setSearching] = useState(false);
  useShortcut('mod+k', () => setPalette(!useUi.getState().paletteOpen), { global: true });
  useShortcut('/', () => setPalette(true));

  useEffect(() => {
    if (!paletteOpen) { setQ(''); setResults([]); }
  }, [paletteOpen]);

  useEffect(() => {
    const term = q.trim().toLowerCase();
    if (term.length < 2) { setResults([]); return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const token = term.split(/[^a-z0-9]+/).filter((w) => w.length >= 2).sort((a, b) => b.length - a.length)[0]?.slice(0, 10);
        if (!token) return;
        const base = collection(db, `workspaces/${ws.workspace.id}/issues`);
        const scopes = scopedIssueConstraints(ws.me, ws.teams).slice(0, 3);
        const ident = parseIdentifier(term);
        const snaps = await Promise.all(scopes.map((s) => getDocs(query(base, ...s, where('searchTokens', 'array-contains', token), orderBy('updatedAt', 'desc'), limit(50)))));
        let docs = snaps.flatMap((s) => s.docs.map((d) => ({ ...(d.data() as Issue), id: d.id })));
        if (ident) {
          const team = ws.teams.find((x) => x.key === ident.teamKey);
          if (team) {
            const exact = await getDocs(query(base, where('teamId', '==', team.id), where('teamPrivate', '==', team.private), where('identifier', '==', `${ident.teamKey}-${ident.number}`), limit(1)));
            docs = [...exact.docs.map((d) => ({ ...(d.data() as Issue), id: d.id })), ...docs];
          }
        }
        const uniq = [...new Map(docs.map((d) => [d.id, d])).values()];
        const ms = new MiniSearch<Issue>({ fields: ['title', 'identifier'], storeFields: ['id'], searchOptions: { prefix: true, fuzzy: 0.2, boost: { identifier: 3 } } });
        ms.addAll(uniq);
        const ranked = ms.search(term).map((r) => uniq.find((u) => u.id === r.id)!).filter(Boolean);
        if (!cancelled) setResults((ranked.length ? ranked : uniq).slice(0, 20));
      } catch (e) {
        console.error(e);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 150);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, ws]);

  const go = (path: string) => { setPalette(false); navigate(`/${ws.workspace.id}${path}`); };
  const run = (fn: () => void) => { setPalette(false); fn(); };
  const item = 'flex h-9 cursor-default items-center gap-2.5 rounded-md px-2.5 text-base data-[selected=true]:bg-hover';
  const group = '[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-fg-subtle';

  const teams = useMemo(() => ws.teams.slice(0, 20), [ws.teams]);

  return (
    <D.Root open={paletteOpen} onOpenChange={setPalette}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-black/25" />
        <D.Content className="fixed left-1/2 top-[14vh] z-50 w-[min(620px,calc(100vw-24px))] -translate-x-1/2 animate-in overflow-hidden rounded-xl bg-elevated shadow-pop" aria-describedby={undefined}>
          <D.Title className="sr-only">Command palette</D.Title>
          <Command loop shouldFilter={true} filter={(value, search, keywords) => {
            if (value.startsWith('issue:')) return 1; // already ranked
            const hay = `${value} ${(keywords ?? []).join(' ')}`.toLowerCase();
            return search.toLowerCase().split(/\s+/).every((w) => hay.includes(w)) ? 1 : 0;
          }}>
            <Command.Input value={q} onValueChange={setQ} autoFocus placeholder="Type a command or search issues…" className="h-12 w-full border-b border-border bg-transparent px-4 text-lg outline-none placeholder:text-fg-subtle" />
            <Command.List className="max-h-[60vh] overflow-y-auto p-1.5">
              <Command.Empty className="py-8 text-center text-sm text-fg-subtle">{searching ? 'Searching…' : 'No results'}</Command.Empty>
              {results.length > 0 && (
                <Command.Group heading="Issues" className={group}>
                  {results.map((i) => {
                    const s = ws.statusById.get(i.statusId);
                    return (
                      <Command.Item key={i.id} value={`issue:${i.id}`} onSelect={() => go(`/issue/${i.identifier}`)} className={item}>
                        {s && <StatusIcon category={s.category} color={s.color} />}
                        <span className="w-16 font-mono text-xs text-fg-subtle">{i.identifier}</span>
                        <span className="truncate">{i.title}</span>
                      </Command.Item>
                    );
                  })}
                </Command.Group>
              )}
              <Command.Group heading="Actions" className={group}>
                {ws.can('issues.create') && <Command.Item onSelect={() => run(() => openCreate())} className={item}><Plus size={15} />Create new issue<span className="kbd ml-auto">C</span></Command.Item>}
                <Command.Item onSelect={() => run(() => setShortcuts(true))} className={item}><Keyboard size={15} />Keyboard shortcuts<span className="kbd ml-auto">?</span></Command.Item>
                <Command.Item keywords={['help', 'guide', 'tutorial', 'getting started']} onSelect={() => run(startTour)} className={item}><BookOpen size={15} />Take the tour</Command.Item>
              </Command.Group>
              <Command.Group heading="Navigate" className={group}>
                <Command.Item onSelect={() => go('/inbox')} className={item}><Inbox size={15} />Inbox</Command.Item>
                <Command.Item onSelect={() => go('/projects')} className={item}><Hexagon size={15} />Projects</Command.Item>
                <Command.Item onSelect={() => go('/docs')} className={item}><FileText size={15} />Documents</Command.Item>
                {teams.map((t) => (
                  <Command.Item key={t.id} keywords={[t.key]} onSelect={() => go(`/team/${t.id}`)} className={item}><LayoutList size={15} />{ws.singleTeam ? 'Issues' : `${t.name} issues`}</Command.Item>
                ))}
                <Command.Item onSelect={() => go('/settings/members')} className={item}><Users size={15} />Members</Command.Item>
                <Command.Item onSelect={() => go('/settings')} className={item}><Settings size={15} />Settings</Command.Item>
              </Command.Group>
              <Command.Group heading="Theme" className={group}>
                <Command.Item onSelect={() => run(() => setTheme('light'))} className={item}><Sun size={15} />Light theme</Command.Item>
                <Command.Item onSelect={() => run(() => setTheme('dark'))} className={item}><Moon size={15} />Dark theme</Command.Item>
                <Command.Item onSelect={() => run(() => setTheme('system'))} className={item}><Laptop size={15} />System theme</Command.Item>
              </Command.Group>
            </Command.List>
          </Command>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
