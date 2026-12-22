import { useEffect, useState } from 'react';
import { desktop } from '@/lib/desktop';
import { signInWithGoogle, type LocalUser } from '@/lib/local';
import { BrainiacLogo } from '@/components/ui/BrainiacLogo';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/misc';

export function SignInPage({ problem, onSignedIn }: { problem: string | null; onSignedIn: (u: LocalUser) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  // Chosen on the first-run screen, so it can be chosen again, for example after a wrong key.
  const [chosen, setChosen] = useState(false);
  useEffect(() => { void desktop?.setup?.status().then((s) => setChosen(s.canDisconnect), () => {}); }, []);
  const startOver = () => void desktop!.setup.disconnect().then(() => desktop!.setup.restart());
  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await signInWithGoogle(setLink));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign-in failed');
      setBusy(false);
    }
  };
  return (
    <main className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
      <BrainiacLogo size={56} />
      <h1 className="text-2xl font-semibold">Brainiac</h1>
      <p className="text-sm text-fg-muted">Your Work. Your Control.</p>
      <Button variant="primary" disabled={busy} onClick={() => void signIn()}>{busy ? <Spinner /> : null}Continue with Google</Button>
      {busy && link && <p className="text-sm text-fg-muted">Finish signing in in your browser. <a className="underline" href={link} target="_blank" rel="noopener noreferrer">Open the page again</a></p>}
      <p className="max-w-sm text-xs text-fg-subtle">Signing in keeps your projects in Brainiac’s cloud, including those already on this PC, so you can share them.</p>
      {(error ?? problem) && <p role="alert" className="max-w-sm text-sm text-danger">{error ?? problem}</p>}
      {chosen && <Button variant="ghost" onClick={startOver}>Change setup</Button>}
    </main>
  );
}
