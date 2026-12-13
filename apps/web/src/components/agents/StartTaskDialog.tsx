import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AGENT_KINDS, AGENT_LABEL, projectRepo, type AgentKind, type Device, type Issue } from '@yg/domain';
import { collection, doc, getDocs, limit, query } from '@yg/localdb/client';
import { agentCall, useAgentRepos } from '@/data/agents';
import { useLiveDoc } from '@/hooks/useLive';
import { useWorkspace } from '@/data/workspace';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { db } from '@/lib/local';
import { useStartTask } from '@/stores/start-task';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls, Spinner } from '@/components/ui/misc';
import { CodeSource } from './CodeSource';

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
  const issueId = useStartTask((s) => s.issueId);
  return issueId ? <Start key={issueId} issueId={issueId} /> : null;
}

function Start({ issueId }: { issueId: string }) {
  const ws = useWorkspace();
  const close = useStartTask((s) => s.close);
  const issue = useLiveDoc<Issue>(doc(db, `workspaces/${ws.workspace.id}/issues/${issueId}`), (id, d) => ({ ...(d as unknown as Issue), id }), [ws.workspace.id, issueId]);
  const repos = useAgentRepos(ws);
  const repo = issue.data ? projectRepo(repos.data, issue.data.teamId) : null;
  const [branches, setBranches] = useState<string[] | null>(null);
  const [base, setBase] = useState('');
  const [agent, setAgent] = useState<AgentKind>('claude');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const workspaceId = ws.workspace.id;

  useEffect(() => {
    setBranches(null);
    setProblem(null);
    if (!repo) return;
    let live = true;
    agentCall<{ branches: string[]; default: string }>({ action: 'repoBranches', workspaceId, repoUrl: repo.repoUrl })
      .then((r) => { if (live) { setBranches(r.branches); setBase(r.branches.includes(repo.defaultBranch) ? repo.defaultBranch : r.default); } })
      .catch((e: unknown) => { if (live) setProblem(errorMessage(e)); });
    return () => { live = false; };
  }, [repo?.repoUrl, repo?.defaultBranch, workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setBusy(true);
    try {
      await connectThisPc(workspaceId, ws.me.userId);
      await agentCall({ action: 'startTask', workspaceId, issueId, baseBranch: base, agent });
      toast.success('The agent is on it');
      close();
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && close()} title="Start the agent on this task?">
      <div className="space-y-4 p-4">
        {!issue.data || repos.loading ? <Spinner /> : (
          <>
            <p className="text-sm font-medium">{issue.data.identifier} · {issue.data.title}</p>
            <CodeSource teamId={issue.data.teamId} />
            {problem && <p role="alert" className="text-sm text-danger">{problem}</p>}
            {repo && !problem && (branches === null ? <Spinner /> : (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Merge into" hint="The agent starts from this branch, and the pull request goes back into it.">
                  <select className={inputCls} value={base} onChange={(e) => setBase(e.target.value)}>
                    {branches.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </Field>
                <Field label="Agent">
                  <select className={inputCls} value={agent} onChange={(e) => setAgent(e.target.value as AgentKind)}>
                    {AGENT_KINDS.map((k) => <option key={k} value={k}>{AGENT_LABEL[k]}</option>)}
                  </select>
                </Field>
              </div>
            ))}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={close}>Not now</Button>
              <Button variant="primary" disabled={!base || !branches || busy} onClick={() => void start()}>{busy ? 'Starting…' : 'Start agent'}</Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
