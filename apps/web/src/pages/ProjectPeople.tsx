import { useState } from 'react';
import { useParams } from 'react-router';
import { Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { canAccessChat, canAssignRole, ROLE_LABEL, teamChatId, type Member, type Role } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { api, errorMessage } from '@/lib/api';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls } from '@/components/ui/misc';

const ROLES: Role[] = ['owner', 'admin', 'member', 'guest', 'viewer'];

/** Who can see the project. A public project is open to every workspace member; adding is for guests, viewers and private projects. */
export function ProjectPeoplePage() {
  const ws = useWorkspace();
  const { teamId = '' } = useParams();
  const project = ws.teamById.get(teamId);
  const [editing, setEditing] = useState<Member | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  if (!project) return null;
  const active = ws.members.filter((m) => !m.deactivated);
  const people = active.filter((m) => canAccessChat(teamChatId(project.id), m, project));
  const admin = (m: Member) => m.role === 'owner' || m.role === 'admin';
  // Removing someone only means something when their access comes from being on this project.
  const removable = (m: Member) => ws.can('teams.manage') && !admin(m) && !!m.teamIds?.includes(project.id) && (project.private || m.role !== 'member');
  const editable = (m: Member) => ws.can('members.manage') && m.userId !== ws.me.userId && canAssignRole(ws.me.role, m.role, m.role);
  const setPerson = async (m: Member, member: boolean) => {
    setPending(m.userId);
    try {
      await api.setTeamMember({ workspaceId: ws.workspace.id, teamId: project.id, userId: m.userId, member });
      toast.success(member ? `Added ${m.displayName}` : `Removed ${m.displayName}`);
    } catch (e) { toast.error(errorMessage(e)); } finally { setPending(null); }
  };
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <h1 className="font-semibold">People</h1><span className="text-sm text-fg-subtle">{people.length}</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <div className="max-w-2xl space-y-3">
          <ul className="divide-y divide-border rounded-lg border border-border" aria-label="Project people">
            {people.map((m) => (
              <li key={m.userId} className="flex items-center gap-3 px-4 py-2.5">
                <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} size={28} />
                <div className="min-w-0 flex-1"><p className="truncate font-medium">{m.displayName}{m.userId === ws.me.userId && <span className="text-fg-subtle"> (you)</span>}</p><p className="truncate text-sm text-fg-muted">{m.email}</p></div>
                <span className="text-sm text-fg-muted">{ROLE_LABEL[m.role]}</span>
                {editable(m) && <Button size="sm" variant="ghost" aria-label={`Edit ${m.displayName}`} title="Edit" onClick={() => setEditing(m)}><Pencil size={14} /></Button>}
                {removable(m) && (
                  <Button size="sm" variant="ghost" aria-label={`Remove ${m.displayName}`} title="Remove from project" disabled={pending === m.userId}
                    onClick={() => confirm(`Remove ${m.displayName} from ${project.name}?`) && void setPerson(m, false)}><Trash2 size={14} /></Button>
                )}
              </li>
            ))}
          </ul>
          {!project.private && <p className="text-xs text-fg-subtle">This project is public, so every workspace member can see it. Only guests and viewers who were added can be removed here.</p>}
        </div>
      </div>
      {editing && <EditPerson member={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function EditPerson({ member, onClose }: { member: Member; onClose: () => void }) {
  const ws = useWorkspace();
  const [role, setRole] = useState<Role>(member.role);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.updateMember({ workspaceId: ws.workspace.id, userId: member.userId, role });
      toast.success('Role updated');
      onClose();
    } catch (e) { toast.error(errorMessage(e)); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Edit ${member.displayName}`}>
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Role" hint="A role applies to the whole workspace, not only this project.">
          <select className={inputCls} value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.filter((r) => r === member.role || canAssignRole(ws.me.role, member.role, r)).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </Field>
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || role === member.role}>Save</Button></div>
      </form>
    </Dialog>
  );
}
