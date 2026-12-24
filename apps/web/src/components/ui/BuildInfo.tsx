import { useEffect, useState } from 'react';
import { ArrowDownToLine } from 'lucide-react';
import { toast } from 'sonner';
import type { DesktopUpdate } from '@brainiac/domain';
import { useShortcut } from '@/hooks/useShortcuts';
import { desktop } from '@/lib/desktop';

const BUILD = import.meta.env.VITE_BUILD_NUMBER || 'local';

/** Ctrl+U: look for a newer desktop app now, instead of at the next five-minute check. */
export function useUpdateShortcut() {
  useShortcut('mod+u', () => {
    // An installed app older than this page cannot be asked.
    if (!desktop?.checkUpdate) return;
    const id = toast.loading('Checking for updates…');
    void desktop.checkUpdate().then((r) => {
      if (r.state === 'unavailable') toast.error(r.reason, { id });
      else if (r.state === 'current') toast.success(`You have the latest (${r.version})`, { id });
      else if (r.state === 'downloading') toast.info(`Downloading ${r.version}…`, { id });
      else toast.success(`${r.version} is ready`, { id, action: { label: 'Restart', onClick: () => void desktop?.installUpdate() } });
    });
  }, { enabled: !!desktop });
}

/** The build in use and, in the desktop app, a button when a newer one is out. */
export function BuildInfo() {
  const [update, setUpdate] = useState<DesktopUpdate | null>(null);
  useEffect(() => {
    // An installed app older than this page has no update bridge.
    if (!desktop?.update) return;
    void desktop.update().then(setUpdate);
    return desktop.onUpdate(setUpdate);
  }, []);
  const action = update && (update.ready ? 'Restart to update' : 'Download update');
  return (
    <div className="flex h-5 items-center gap-1.5 px-4 text-xs text-fg-subtle">
      <span>Build {BUILD}</span>
      {update && (
        <button type="button" onClick={() => void desktop?.installUpdate()} title={`${action} (${update.version})`} aria-label={`${action} (${update.version})`}
          className="rounded p-0.5 text-accent-text hover:bg-hover">
          <ArrowDownToLine size={13} />
        </button>
      )}
    </div>
  );
}
