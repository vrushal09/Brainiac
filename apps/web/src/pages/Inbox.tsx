import { useWorkspace } from '@/data/workspace';
import { useNotifications } from '@/data/notifications';
import { Messages } from '@/components/chat/Messages';
import { Inbox as InboxIcon } from 'lucide-react';

/** Chat only: the workspace, its projects and direct messages. */
export function InboxPage() {
  const { data } = useNotifications(useWorkspace().workspace.id);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-border px-4">
        <InboxIcon size={16} /><h1 className="font-semibold">Inbox</h1>
      </header>
      <Messages notifications={data} />
    </div>
  );
}
