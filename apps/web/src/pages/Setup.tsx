/** First run in the desktop app: Local host or Cloud host, and the steps to set up your own cloud. */
import { useEffect, useState } from 'react';
import { Check, Cloud, Copy, HardDrive } from 'lucide-react';
import { toast } from 'sonner';
import {
  firebaseWebSchema, forProject, readFirebaseBlock, readTeamKey, SETUP_STEPS, teamKey,
  type Connection, type ImagekitKeys, type SetupBridge, type SetupResult, type SetupStep,
} from '@brainiac/domain';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { BrainiacLogo } from '@/components/ui/BrainiacLogo';
import { Button } from '@/components/ui/Button';
import { inputCls, Spinner } from '@/components/ui/misc';

const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success('Copied'), () => toast.error('Could not copy'));

export function TeamKey({ value }: { value: string }) {
  return (
    <div className="flex items-center gap-2">
      <input className={cn(inputCls, 'min-w-0 flex-1 font-mono text-xs')} readOnly value={value} aria-label="Team key" onFocus={(e) => e.target.select()} />
      <Button onClick={() => copy(value)}><Copy size={13} aria-hidden />Copy</Button>
    </div>
  );
}

type View = 'mode' | 'cloud' | 'create' | 'join' | 'done';

export function SetupPage({ setup, canRun, previous }: { setup: SetupBridge; canRun: boolean; previous: 'local' | 'cloud' | null }) {
  const [view, setView] = useState<View>('mode');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState('');

  const save = async (choice: Connection, then: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await setup.save(choice);
      then();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  const restart = () => void setup.restart();
  const back = (to: View) => <Button variant="ghost" onClick={() => { setError(null); setView(to); }}>Back</Button>;
  const choice = (title: string, text: string, Icon: typeof Cloud, onClick: () => void) => (
    <button type="button" disabled={busy} onClick={onClick} className="flex w-56 flex-col gap-2 rounded-lg border border-border bg-elevated p-4 text-left hover:bg-hover disabled:opacity-50">
      <Icon size={20} aria-hidden />
      <span className="font-semibold">{title}</span>
      <span className="text-sm text-fg-muted">{text}</span>
    </button>
  );

  return (
    <main className="h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-2xl flex-col items-center justify-center gap-4 p-6">
        {view === 'mode' && (
          <>
            <BrainiacLogo size={56} />
            <h1 className="text-2xl font-semibold">Where should Brainiac keep your work?</h1>
            <div className="flex flex-wrap justify-center gap-3">
              {choice('Local host', 'Everything stays on this PC. No sign-in.', HardDrive, () => void save({ mode: 'local' }, restart))}
              {choice('Cloud host', 'Work with a team through your own Firebase project.', Cloud, () => setView('cloud'))}
            </div>
            {previous && <Button variant="ghost" onClick={() => void setup.reconnect().then(restart, (e: unknown) => setError(errorMessage(e)))}>Reconnect to your previous {previous === 'local' ? 'Local host' : 'Cloud host'}</Button>}
          </>
        )}
        {view === 'cloud' && (
          <>
            <h1 className="text-2xl font-semibold">Cloud host</h1>
            <div className="flex flex-wrap justify-center gap-3">
              {choice('Create', 'Set up a new cloud for your team.', Cloud, () => setView('create'))}
              {choice('Join', 'Paste the key your team gave you.', Check, () => setView('join'))}
            </div>
            {back('mode')}
          </>
        )}
        {view === 'join' && (
          <form
            className="flex w-full max-w-md flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const firebase = readTeamKey(key);
              if (!firebase) return setError('That is not a Brainiac team key.');
              void save({ mode: 'cloud', firebase }, restart);
            }}
          >
            <h1 className="text-2xl font-semibold">Join a team</h1>
            <input className={cn(inputCls, 'font-mono text-xs')} autoFocus value={key} onChange={(e) => setKey(e.target.value)} placeholder="brainiac1.…" aria-label="Team key" />
            <p className="text-sm text-fg-muted">Then sign in with Google. Your team’s owner also has to invite that email address.</p>
            <div className="flex gap-2"><Button type="submit" variant="primary" disabled={busy || !key.trim()}>Join</Button>{back('cloud')}</div>
          </form>
        )}
        {view === 'create' && (
          <CloudSteps
            setup={setup}
            canRun={canRun}
            back={back('cloud')}
            onDone={(choice) => void save(choice, () => { setKey(teamKey(choice.firebase)); setBusy(false); setView('done'); })}
          />
        )}
        {view === 'done' && (
          <div role="dialog" aria-label="Brainiac is enabled" className="flex w-full max-w-md flex-col gap-3 rounded-lg border border-border bg-elevated p-4">
            <h1 className="text-xl font-semibold">Brainiac is enabled</h1>
            <p className="text-sm text-fg-muted">Give this key to your teammates. They choose Cloud host, then Join. Invite their Google email in Brainiac too.</p>
            <TeamKey value={key} />
            <Button variant="primary" className="self-start" onClick={restart}>Restart and sign in</Button>
          </div>
        )}
        {error && <p role="alert" className="max-w-md text-sm text-danger">{error}</p>}
      </div>
    </main>
  );
}

type CloudChoice = Extract<Connection, { mode: 'cloud' }>;

function CloudSteps({ setup, canRun, back, onDone }: { setup: SetupBridge; canRun: boolean; back: React.ReactNode; onDone: (choice: CloudChoice) => void }) {
  const [passed, setPassed] = useState<Record<string, string>>({});
  const [at, setAt] = useState(0);
  const [result, setResult] = useState<SetupResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [block, setBlock] = useState('');
  const [keys, setKeys] = useState<ImagekitKeys>({ publicKey: '', privateKey: '', urlEndpoint: '' });
  const [withImagekit, setWithImagekit] = useState(false);

  const firebase = firebaseWebSchema.safeParse(readFirebaseBlock(block)).data;
  const input = () => ({ firebase, imagekit: keys });
  const step = SETUP_STEPS[at];

  const settle = (s: SetupStep, r: SetupResult) => {
    if (!r.ok) return setResult(r);
    setPassed((p) => ({ ...p, [s.id]: r.message }));
    if (s.id === 'imagekit') setWithImagekit(true);
    setResult(null);
    setAt((n) => n + 1);
  };
  const attempt = async (s: SetupStep, action: 'check' | 'run') => {
    setBusy(true);
    setResult(null);
    try {
      settle(s, await setup[action](s.id, input()));
    } catch (e) {
      setResult({ ok: false, message: errorMessage(e) });
    }
    setBusy(false);
  };

  // A step that is already done is marked without anything being run.
  useEffect(() => {
    if (!step?.command || step.id === 'publish') return;
    let current = true;
    void setup.check(step.id, {}).then((r) => { if (current && r.ok) settle(step, r); }, () => {});
    return () => { current = false; };
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps

  const link = (s: SetupStep) => s.link && forProject(s.link, firebase?.projectId ?? '_');
  return (
    <div className="flex w-full flex-col gap-3">
      <h1 className="text-2xl font-semibold">Set up your cloud</h1>
      <ol className="space-y-2">
        {SETUP_STEPS.map((s, i) => (
          <li key={s.id} className={cn('rounded-lg border border-border bg-elevated p-3', i > at && 'opacity-50')}>
            <div className="flex items-center gap-2">
              <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-xs', passed[s.id] && 'border-accent bg-accent text-accent-fg')}>
                {passed[s.id] ? <Check size={12} aria-label="Passed" /> : i + 1}
              </span>
              <h2 className="text-sm font-semibold">{s.title}{s.optional && <span className="font-normal text-fg-muted"> (optional)</span>}</h2>
              {passed[s.id] && <span className="truncate text-xs text-fg-muted">{passed[s.id]}</span>}
            </div>
            {i === at && (
              <div className="mt-2 space-y-2 pl-7">
                <p className="text-sm text-fg-muted">{s.help}</p>
                {s.command && (
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 rounded-md border border-border px-2 py-1 text-xs break-all">{forProject(s.command, firebase?.projectId ?? '<id>')}</code>
                    <Button onClick={() => copy(forProject(s.command!, firebase?.projectId ?? '<id>'))}>Copy</Button>
                    {canRun && <Button variant="primary" disabled={busy} onClick={() => void attempt(s, 'run')}>Run</Button>}
                  </div>
                )}
                {s.id === 'values' && (
                  <textarea className={cn(inputCls, 'h-32 w-full font-mono text-xs')} value={block} onChange={(e) => setBlock(e.target.value)} aria-label="firebaseConfig" placeholder={'const firebaseConfig = {\n  apiKey: "…",\n  authDomain: "…",\n  projectId: "…",\n  appId: "…"\n};'} />
                )}
                {s.id === 'imagekit' && (['publicKey', 'privateKey', 'urlEndpoint'] as const).map((name) => (
                  <input key={name} className={cn(inputCls, 'w-full text-xs')} type={name === 'privateKey' ? 'password' : 'text'} value={keys[name]} onChange={(e) => setKeys({ ...keys, [name]: e.target.value.trim() })} aria-label={name} placeholder={name} />
                ))}
                <div className="flex flex-wrap items-center gap-2">
                  {s.link && <a className="text-sm underline" href={link(s)} target="_blank" rel="noopener noreferrer">Open page</a>}
                  <Button disabled={busy} onClick={() => void attempt(s, 'check')}>{s.id === 'project' ? 'I have done this' : 'Check'}</Button>
                  {s.optional && <Button variant="ghost" onClick={() => { setWithImagekit(false); setAt((n) => n + 1); }}>Skip</Button>}
                  {busy && <Spinner />}
                </div>
                {result && <p role="alert" className="text-sm text-danger">{result.message}</p>}
              </div>
            )}
          </li>
        ))}
      </ol>
      <div className="flex gap-2">
        <Button variant="primary" disabled={!!step || !firebase} onClick={() => firebase && onDone({ mode: 'cloud', firebase, ...(withImagekit ? { imagekit: keys } : {}) })}>Turn on Brainiac</Button>
        {back}
      </div>
    </div>
  );
}
