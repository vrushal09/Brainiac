import { useEffect, useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { Button } from '@/components/ui/Button';

/** The folder the agent works in on this PC for one repository (desktop app). Without one it keeps its own clone. */
export function CodeFolder({ url }: { url: string }) {
  const [folder, setFolder] = useState<string | null>(null);

  useEffect(() => {
    setFolder(null);
    let live = true;
    void desktop?.codeFolder(url).then((f) => { if (live) setFolder(f); });
    return () => { live = false; };
  }, [url]);

  const pick = async () => {
    try {
      const picked = await desktop!.pickCodeFolder();
      if (!picked) return;
      if (picked.repoUrl.toLowerCase() !== url.toLowerCase()) {
        await desktop!.forgetCodeFolder(picked.repoUrl);
        toast.error(`That folder is a checkout of ${picked.repoUrl.replace('https://github.com/', '')}`);
        return;
      }
      setFolder(picked.folder);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <span className="flex min-w-0 items-center gap-1">
      <Button size="sm" className="min-w-0" title={folder ?? undefined} onClick={() => void pick()}><FolderOpen size={14} className="shrink-0" /><span className="truncate">{folder ?? 'Use a local folder'}</span></Button>
      {folder && (
        <Button size="icon" variant="ghost" aria-label="Stop using this folder" title="Stop using this folder"
          onClick={() => void desktop!.forgetCodeFolder(url).then(() => setFolder(null), (e: unknown) => toast.error(errorMessage(e)))}><X size={14} /></Button>
      )}
    </span>
  );
}
