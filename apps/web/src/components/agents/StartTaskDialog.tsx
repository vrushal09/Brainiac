import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { AGENT_KINDS, AGENT_LABEL, projectRepo, type AgentKind, type Device, type Issue } from '@yg/domain';
import { collection, doc, getDocs, limit, query } from '@yg/localdb/client';
import { agentCall, useAgentRepos, useAutoStart } from '@/data/agents';
import { updateIssue } from '@/data/issues';
import { useLiveDoc } from '@/hooks/useLive';
import { useWorkspace } from '@/data/workspace';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { db } from '@/lib/local';
import { useProviders } from '@/stores/providers';
import { useStartTask } from '@/stores/start-task';
import { User } from 'lucide-react';
import { AntigravityLogo, ClaudeLogo, OpenAiLogo } from '@/components/ui/BrandIcons';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/misc';

const AGENT_LOGO: Record<AgentKind, () => React.JSX.Element> = { claude: ClaudeLogo, codex: OpenAiLogo, antigravity: AntigravityLogo };

/** Makes this PC able to take tasks: nothing to do when it already does. */
export async function connectThisPc(workspaceId: string, uid: string) {
  const devices = (await getDocs(query(collection(db, `workspaces/${workspaceId}/devices`), limit(100)))).docs
    .map((d) => ({ ...(d.data() as Device), id: d.id }));
  const mine = devices.find((d) => d.createdBy === uid && d.adapter === 'command');
  if (mine && await desktop!.agentDevice(workspaceId) === mine.id) return;
  const made = mine
    ? await agentCall<{ deviceId: string; token: string }>({ action: 'rotateDeviceToken', workspaceId, deviceId: mine.id })
    : await agentCall<{ deviceId: string; token: string }>({ action: 'createDevice', workspaceId, device: { name: 'This PC', adapter: 'command' } });
  await desktop!.startAgent(workspaceId, made.deviceId, made.token);
}

export function StartTaskDialog() {
  const task = useStartTask((s) => s.task);
  return task ? <Start key={task.issueId} {...task} /> : null;
}

/** One question: start or not. What the agent uses is set once, in the project's settings. */
function Start({ issueId, fromStatusId }: { issueId: string; fromStatusId: string }) {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const close = useStartTask((s) => s.close);
  const issue = useLiveDoc<Issue>(doc(db, `workspaces/${ws.workspace.id}/issues/${issueId}`), (id, d) => ({ ...(d as unknown as Issue), id }), [ws.workspace.id, issueId]);
  const repos = useAgentRepos(ws);
  const pref = useAutoStart(ws);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<AgentKind | 'human' | null>(null);
  const selected = useProviders((s) => s.data?.selected ?? s.data?.priority?.[0] ?? null);
  const loadProviders = useProviders((s) => s.load);
  useEffect(() => { void loadProviders(); }, [loadProviders]);
  const workspaceId = ws.workspace.id;
  const repo = issue.data ? projectRepo(repos.data, issue.data.teamId) : null;
  const loading = !issue.data || repos.loading || pref.loading;
  const human = picked === 'human';
  const agent: AgentKind = (picked !== 'human' ? picked : null) ?? selected ?? pref.data?.priority?.[0] ?? ws.me.aiAgent ?? repo?.agent ?? 'claude';

  /** Saying no puts the task back where it was. */
  const cancel = () => {
    close();
    if (issue.data && issue.data.statusId !== fromStatusId) void updateIssue(ws, issue.data, { statusId: fromStatusId }).catch((e: unknown) => toast.error(errorMessage(e)));
  };
  const setUp = () => {
    const teamId = issue.data!.teamId;
    cancel();
    void navigate(`/${workspaceId}/team/${teamId}/settings`);
  };
  const start = async () => {
    setBusy(true);
    try {
      // The desktop app runs it on this PC; a browser hands it to any free device.
      if (desktop) {
        await connectThisPc(workspaceId, ws.me.userId);
        await agentCall({ action: 'startTask', workspaceId, issueId, fromStatusId, agent });
      } else {
        await agentCall({ action: 'startRun', workspaceId, issueId, agent });
      }
      toast.success('The agent is on it');
      close();
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open centered onOpenChange={(o) => !o && !busy && cancel()} title="Start agent?" className="w-[min(420px,calc(100vw-24px))]">
      <div className="space-y-5 px-6 pb-6 pt-3 text-center">
        {loading ? <div className="flex justify-center"><Spinner /></div> : (
          <>
            <div className="space-y-1">
              <p className="line-clamp-2 text-sm">{issue.data!.title}</p>
              <p className="break-words text-xs text-fg-subtle">
                {repo ? `${repo.repoUrl.replace('https://github.com/', '')} → ${repo.defaultBranch}` : 'Set up the agent for this project first.'}
              </p>
            </div>
            <div role="radiogroup" aria-label="Agent" className={repo ? 'grid grid-cols-4 gap-2' : 'grid grid-cols-1 gap-2'}>
                {repo && AGENT_KINDS.map((a) => {
                  const Logo = AGENT_LOGO[a];
                  return (
                    <label key={a} className="flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border border-border px-2 py-3 text-xs text-fg-muted transition-colors hover:bg-hover has-[:checked]:border-accent has-[:checked]:bg-hover has-[:checked]:text-fg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent has-[:disabled]:pointer-events-none has-[:disabled]:opacity-50 [&_svg]:size-6">
                      <input type="radio" name="agent" value={a} className="sr-only" checked={agent === a} disabled={busy} onChange={() => setPicked(a)} />
                      <Logo />
                      {AGENT_LABEL[a]}
                    </label>
                  );
                })}
              <label className="flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border border-border px-2 py-3 text-xs text-fg-muted transition-colors hover:bg-hover has-[:checked]:border-accent has-[:checked]:bg-hover has-[:checked]:text-fg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent has-[:disabled]:pointer-events-none has-[:disabled]:opacity-50 [&_svg]:size-6">
                <input type="radio" name="agent" value="human" className="sr-only" checked={human} disabled={busy} onChange={() => setPicked('human')} />
                <User />
                Human
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" size="md" className="justify-center" disabled={busy} onClick={cancel}>Cancel</Button>
              {human
                ? <Button variant="primary" size="md" className="justify-center" onClick={close}>Done</Button>
                : repo
                ? <Button variant="primary" size="md" className="justify-center" disabled={busy} onClick={() => void start()}>{busy ? 'Starting…' : 'Start'}</Button>
                : <Button variant="primary" size="md" className="justify-center" onClick={setUp}>Set up</Button>}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
