import { BellRing, Bot, Loader2, MessageSquareText, Server } from 'lucide-react';
import { useState } from 'react';
import { MobileBottomSheet } from '@/components/MobilePrimitives';
import {
  BUILT_IN_FIREBASE,
  readCustomFirebaseConfig,
  saveCustomFirebaseConfig,
  signInWithGoogleMobile,
} from '@/lib/firebase';
import { haptic } from '@/lib/native';

export function SignInScreen({ initialError }: { initialError?: string | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hostSheet, setHostSheet] = useState(false);

  const custom = readCustomFirebaseConfig();
  const [projectId, setProjectId] = useState(custom?.projectId ?? '');
  const [apiKey, setApiKey] = useState(custom?.apiKey ?? '');
  const [authDomain, setAuthDomain] = useState(custom?.authDomain ?? '');
  const [appId, setAppId] = useState(custom?.appId ?? '');

  const handleSignIn = async () => {
    void haptic('medium');
    setBusy(true);
    setError(null);
    try {
      await signInWithGoogleMobile();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Google sign-in failed');
      setBusy(false);
    }
  };

  return (
    <main className="flex h-dvh flex-col justify-between bg-bg px-6 pt-safe pb-safe-or-3">
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <div className="relative mb-5 flex h-20 w-20 items-center justify-center rounded-[26px] bg-elevated shadow-md ring-1 ring-border">
          <img src="/favicon.svg" alt="Brainiac" className="h-11 w-11" />
          <span className="absolute -right-1 -bottom-1 flex h-6 w-6 items-center justify-center rounded-full bg-accent text-[11px] font-bold text-accent-fg shadow-xs">
            M
          </span>
        </div>

        <h1 className="text-2xl font-bold tracking-tight text-fg">Brainiac Mobile</h1>
        <p className="mt-1.5 max-w-xs text-sm leading-relaxed text-fg-muted">
          Your Work. Your Control. Directly connected to your Brainiac PC.
        </p>

        <div className="mt-7 w-full max-w-sm space-y-2.5 text-left">
          <FeatureRow
            icon={<BellRing size={17} className="text-accent-text" />}
            title="Live Push Notifications"
            body="Instant alerts when invitations arrive or tasks start & finish on your PC."
          />
          <FeatureRow
            icon={<Bot size={17} className="text-accent-text" />}
            title="Chat with Ongoing Tasks"
            body="Follow live coding-agent runs, read reports, and reply right from your phone."
          />
          <FeatureRow
            icon={<MessageSquareText size={17} className="text-accent-text" />}
            title="Workspace & Project Inbox"
            body="Stay in sync with team channels, direct messages, and invitations."
          />
        </div>
      </div>

      <div className="mx-auto w-full max-w-sm space-y-3 pb-2">
        {(error ?? initialError) && (
          <p
            role="alert"
            className="rounded-2xl border border-danger/30 bg-danger/10 px-4 py-2.5 text-center text-xs font-medium text-danger"
          >
            {error ?? initialError}
          </p>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleSignIn()}
          className="flex h-13 w-full items-center justify-center gap-3 rounded-2xl bg-accent px-5 text-base font-semibold text-accent-fg shadow-sm transition active:scale-[0.98] disabled:opacity-60"
        >
          {busy ? (
            <>
              <Loader2 size={19} className="animate-spin" />
              Signing in with Google…
            </>
          ) : (
            <>
              <GoogleMark />
              Continue with Google
            </>
          )}
        </button>

        <div className="flex items-center justify-between px-1 pt-1 text-xs text-fg-subtle">
          <span>Use the same Google account as Brainiac PC</span>
          <button
            type="button"
            onClick={() => setHostSheet(true)}
            className="inline-flex items-center gap-1 font-medium text-fg-muted underline-offset-2 hover:underline"
          >
            <Server size={12} />
            {custom ? custom.projectId : 'Cloud host'}
          </button>
        </div>
      </div>

      <MobileBottomSheet open={hostSheet} onOpenChange={setHostSheet} title="Cloud Host Settings">
        <div className="space-y-3.5 px-5 pt-2 pb-5">
          <div>
            <h2 className="text-lg font-bold">Cloud Host Project</h2>
            <p className="mt-0.5 text-xs text-fg-muted">
              Leave on the built-in Brainiac cloud ({BUILT_IN_FIREBASE.projectId}) unless your PC uses a custom Firebase project.
            </p>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-fg-muted">Project ID</span>
            <input
              value={projectId}
              onChange={(e) => {
                const v = e.target.value.trim();
                setProjectId(v);
                if (!authDomain && v) setAuthDomain(`${v}.firebaseapp.com`);
              }}
              placeholder={BUILT_IN_FIREBASE.projectId}
              className="h-11 w-full rounded-xl border border-border bg-bg-subtle px-3 text-fg outline-none focus:border-accent"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-fg-muted">Web API Key</span>
            <input
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="AIza..."
              className="h-11 w-full rounded-xl border border-border bg-bg-subtle px-3 text-fg outline-none focus:border-accent"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-fg-muted">Auth Domain</span>
            <input
              value={authDomain}
              onChange={(e) => setAuthDomain(e.target.value)}
              placeholder="my-project.firebaseapp.com"
              className="h-11 w-full rounded-xl border border-border bg-bg-subtle px-3 text-fg outline-none focus:border-accent"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-fg-muted">App ID</span>
            <input
              value={appId}
              onChange={(e) => setAppId(e.target.value)}
              placeholder="1:123456:web:abcdef"
              className="h-11 w-full rounded-xl border border-border bg-bg-subtle px-3 text-fg outline-none focus:border-accent"
            />
          </label>

          <div className="grid grid-cols-2 gap-2 pt-2">
            <button
              type="button"
              onClick={() => saveCustomFirebaseConfig(null)}
              className="h-11 rounded-xl border border-border bg-bg-subtle text-sm font-medium text-fg-muted"
            >
              Use Built-In
            </button>
            <button
              type="button"
              disabled={!projectId || !apiKey || !authDomain || !appId}
              onClick={() =>
                saveCustomFirebaseConfig({ projectId, apiKey, authDomain, appId })
              }
              className="h-11 rounded-xl bg-accent text-sm font-semibold text-accent-fg disabled:opacity-40"
            >
              Save & Reload
            </button>
          </div>
        </div>
      </MobileBottomSheet>
    </main>
  );
}

function FeatureRow({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-border bg-elevated p-3.5">
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-accent-soft">
        {icon}
      </div>
      <div>
        <p className="text-sm font-semibold text-fg">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{body}</p>
      </div>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#1f0610"
        d="M44.5 20H24v8.5h11.8C34.7 33.9 30.1 37 24 37c-7.2 0-13-5.8-13-13s5.8-13 13-13c3.1 0 5.9 1.1 8.1 2.9l6.4-6.4C34.6 4.1 29.6 2 24 2 11.8 2 2 11.8 2 24s9.8 22 22 22c11 0 21-8 21-22 0-1.3-.2-2.7-.5-4z"
      />
    </svg>
  );
}
