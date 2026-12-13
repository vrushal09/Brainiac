import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { AGENT_LABEL, projectRepo, type Device, type Issue } from '@yg/domain';
import { collection, doc, getDocs, limit, query } from '@yg/localdb/client';
import { agentCall, useAgentRepos } from '@/data/agents';
import { updateIssue } from '@/data/issues';
import { useLiveDoc } from '@/hooks/useLive';
import { useWorkspace } from '@/data/workspace';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { db } from '@/lib/local';
import { useStartTask } from '@/stores/start-task';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/misc';

/** Makes this PC able to take tasks: nothing to do when it already does. */
async function connectThisPc(workspaceId: string, uid: string) {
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
  const [busy, setBusy] = useState(false);
  const workspaceId = ws.workspace.id;
  const repo = issue.data ? projectRepo(repos.data, issue.data.teamId) : null;
  const loading = !issue.data || repos.loading;

  /** Saying no puts the task back where it was. */
  const cancel = () => {
    close();
    if (issue.data) void updateIssue(ws, issue.data, { statusId: fromStatusId }).catch((e: unknown) => toast.error(errorMessage(e)));
  };
  const setUp = () => {
    const teamId = issue.data!.teamId;
    cancel();
    void navigate(`/${workspaceId}/team/${teamId}/settings`);
  };
  const start = async () => {
    setBusy(true);
    try {
      await connectThisPc(workspaceId, ws.me.userId);
      await agentCall({ action: 'startTask', workspaceId, issueId, fromStatusId });
      toast.success('The agent is on it');
      close();
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && cancel()} title="Start agent?" className="w-[min(420px,calc(100vw-24px))]">
      <div className="space-y-4 p-4">
        {loading ? <Spinner /> : (
          <>
            <div className="space-y-1">
              <p className="line-clamp-2 text-sm">{issue.data!.title}</p>
              <p className="text-xs text-fg-subtle">
                {repo ? `${repo.repoUrl.replace('https://github.com/', '')} → ${repo.defaultBranch} · ${AGENT_LABEL[repo.agent ?? 'claude']}` : 'Set up the agent for this project first.'}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
              {repo
                ? <Button variant="primary" disabled={busy} onClick={() => void start()}>{busy ? 'Starting…' : 'Start'}</Button>
                : <Button variant="primary" onClick={setUp}>Set up</Button>}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
