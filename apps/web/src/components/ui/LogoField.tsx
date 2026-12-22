import { useRef } from 'react';
import { toast } from 'sonner';
import { errorMessage } from '@/lib/api';
import { toLogoDataUrl } from '@/lib/logo';
import { Button } from './Button';
import { ProjectIcon } from './ProjectIcon';

/** Choose or remove a project's logo. */
export function LogoField({ project, onChange, disabled }: {
  project: { icon: string | null; color: string }; onChange: (icon: string | null) => void; disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const choose = async (file: File | undefined) => {
    if (!file) return;
    try { onChange(await toLogoDataUrl(file)); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <div className="flex items-center gap-3">
      <span className="flex h-10 w-10 items-center justify-center rounded-md border border-border"><ProjectIcon project={project} size={28} /></span>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label="Project logo"
        onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
      <Button size="sm" disabled={disabled} onClick={() => input.current?.click()}>{project.icon ? 'Change logo' : 'Upload logo'}</Button>
      {project.icon && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange(null)}>Remove</Button>}
    </div>
  );
}
