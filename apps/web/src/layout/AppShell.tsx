import { use, useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { Tooltip as T } from 'radix-ui';
import { Menu, PanelLeft } from 'lucide-react';
import { useUpdateShortcut } from '@/components/ui/BuildInfo';
import { useWorkspace } from '@/data/workspace';
import { useShortcut, SHORTCUTS } from '@/hooks/useShortcuts';
import { cn, modKey } from '@/lib/utils';
import { useSession } from '@/stores/session';
import { tourPending } from '@/stores/tour';
import { useUi } from '@/stores/ui';
import { useStartTour } from '@/hooks/useStartTour';
import { useAgentBadges } from '@/stores/member-agents';
import { Dialog } from '@/components/ui/Dialog';
import { CommandPalette } from './CommandPalette';
import { Sidebar } from './Sidebar';
import { CreateIssueDialog } from '@/components/issue/CreateIssueDialog';
import { StartTaskDialog } from '@/components/agents/StartTaskDialog';
import { AssignTaskDialog, TaskAssignedElsewhereDialog } from '@/components/agents/AssignTaskDialog';
import { IssuePanel } from '@/pages/IssuePage';
import { IssuePanelContext } from '@/lib/issue-panel';

export function AppShell() {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const { sidebarCollapsed, toggleSidebar } = useSession();
  const { openCreate, shortcutsOpen, setShortcuts } = useUi();
  const [mobileNav, setMobileNav] = useState(false);
  const { pathname, search } = useLocation(); // the page behind, while an issue panel is open
  const panel = use(IssuePanelContext);
  useUpdateShortcut();
  const startTour = useStartTour();
  useEffect(() => { if (tourPending()) startTour(); }, [startTour]);
  const here = pathname + search + (panel?.identifier ?? '');
  // The mobile drawer closes once a link in it takes you somewhere (state adjusted during render, not in an effect).
  const [navAt, setNavAt] = useState(here);
  if (navAt !== here) { setNavAt(here); setMobileNav(false); }
  const base = `/${ws.workspace.id}`;

  useShortcut('c', () => ws.can('issues.create') && openCreate()); // the dialog starts in the project you're in
  useAgentBadges(ws);
  useShortcut('?', () => setShortcuts(true));
  useShortcut('shift+?', () => setShortcuts(true));
  useShortcut('mod+\\', toggleSidebar, { global: true });
  useShortcut('g i', () => navigate(`${base}/inbox`));
  useShortcut('g p', () => navigate(`${base}/projects`));
  useShortcut('g v', () => navigate(`${base}/views`));
  useShortcut('g d', () => navigate(`${base}/docs`));
  useShortcut('g s', () => navigate(`${base}/settings`));

  const sidebar = <Sidebar />;

  return (
    <T.Provider>
      <div className="relative flex h-full overflow-clip">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded focus:bg-elevated focus:p-2">Skip to content</a>
        <aside className={cn('hidden shrink-0 border-r border-border md:block', sidebarCollapsed && 'md:hidden')}>{sidebar}</aside>
        {mobileNav && (
          <div className="fixed inset-0 z-40 md:hidden" onClick={() => setMobileNav(false)}>
            <div className="absolute inset-0 bg-black/30" />
            <aside className="relative h-full w-60 border-r border-border shadow-pop" onClick={(e) => e.stopPropagation()}>{sidebar}</aside>
          </div>
        )}
        <main id="main" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-clip">
          <div className="flex h-0 items-center md:hidden">
            <button onClick={() => setMobileNav(true)} className="fixed bottom-4 left-4 z-30 rounded-full bg-elevated p-3 shadow-pop" aria-label="Open navigation"><Menu size={18} /></button>
          </div>
          {sidebarCollapsed && (
            <button onClick={toggleSidebar} className="fixed bottom-4 left-4 z-30 hidden rounded-full bg-elevated p-2.5 shadow-pop md:block" aria-label={`Show sidebar (${modKey}\\)`}><PanelLeft size={16} /></button>
          )}
          {ws.workspace.pausedAt && (
            <p role="status" className="border-b border-border bg-warning/10 px-4 py-2 text-sm text-warning">This workspace is paused. Everything is read-only until the owner revives it.</p>
          )}
          <Outlet />
          {panel && <IssuePanel identifier={panel.identifier} backTo={panel.backTo} />}
        </main>
        <CommandPalette />
        <CreateIssueDialog />
        <StartTaskDialog />
        <AssignTaskDialog />
        <TaskAssignedElsewhereDialog />
        <Dialog open={shortcutsOpen} onOpenChange={setShortcuts} title="Keyboard shortcuts">
          <div className="grid max-h-[60vh] grid-cols-1 gap-6 overflow-y-auto p-4 sm:grid-cols-2">
            {SHORTCUTS.map((g) => (
              <div key={g.group}>
                <h3 className="mb-2 text-sm font-medium text-fg-muted">{g.group}</h3>
                <dl className="space-y-1.5">
                  {g.items.map(([k, label]) => (
                    <div key={k} className="flex items-center justify-between text-sm">
                      <dt>{label}</dt>
                      <dd className="flex gap-1">{k.split(' ').map((p) => <span key={p} className="kbd">{p.replace('mod', modKey).replace('shift+', '⇧')}</span>)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </Dialog>
      </div>
    </T.Provider>
  );
}
