import { useEffect, useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAgentRepos } from '@/data/agents';
import { useWorkspace } from '@/data/workspace';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { Button } from '@/components/ui/Button';

/** Where the agent works on this PC, per repository. Without a folder it keeps its own clone. */
export function CodeFolders() {
  const repos = useAgentRepos(useWorkspace()).data;
  const [folders, setFolders] = useState<Record<string, string | null>>({});
  const urls = [...new Set(repos.map((r) => r.repoUrl))].join(' ');

  useEffect(() => {
    if (!desktop || !urls) return;
    void Promise.all(urls.split(' ').map(async (url) => [url, await desktop!.codeFolder(url)] as const)).then((all) => setFolders(Object.fromEntries(all)));
  }, [urls]);

  if (!desktop || !urls) return null;
  const pick = async (url: string) => {
    try {
      const picked = await desktop!.pickCodeFolder();
      if (!picked) return;
      if (picked.repoUrl.toLowerCase() !== url.toLowerCase()) {
        await desktop!.forgetCodeFolder(picked.repoUrl);
        toast.error(`That folder is a checkout of ${picked.repoUrl.replace('https://github.com/', '')}`);
        return;
      }
      setFolders((f) => ({ ...f, [url]: picked.folder }));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <section aria-labelledby="code-folders" className="rounded-lg border border-border bg-elevated">
      <h2 id="code-folders" className="px-4 py-3 font-medium">Code folders on this PC</h2>
      <ul className="divide-y divide-border border-t border-border">
        {urls.split(' ').map((url) => (
          <li key={url} className="flex items-center gap-3 px-4 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{url.replace('https://github.com/', '')}</span>
            <Button size="sm" onClick={() => void pick(url)}><FolderOpen size={14} />{folders[url] ?? 'Use a local folder'}</Button>
            {folders[url] && (
              <Button size="icon" variant="ghost" aria-label="Stop using this folder" title="Stop using this folder"
                onClick={() => void desktop!.forgetCodeFolder(url).then(() => setFolders((f) => ({ ...f, [url]: null })), (e: unknown) => toast.error(errorMessage(e)))}><X size={14} /></Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
