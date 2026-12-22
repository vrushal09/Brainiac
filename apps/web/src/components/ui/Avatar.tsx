import { useState } from 'react';
import { useMemberAgents } from '@/stores/member-agents';
import { cn, hue, initials } from '@/lib/utils';
import { BrainiacLogo } from './BrainiacLogo';
import { BrainiacLogo } from './BrainiacLogo';
import { AntigravityLogo, ClaudeLogo, OpenAiLogo } from './BrandIcons';

export function Avatar({ name, photoURL, id, size = 18, className, brainiac }: { brainiac?: boolean; name: string; photoURL?: string | null; id: string; size?: number; className?: string }) {
  const agent = useMemberAgents((s) => s.byId.get(id));
  const style = { width: size, height: size, fontSize: Math.max(8, size * 0.42) };
  const [broken, setBroken] = useState<string | null>(null); // a blocked or dead picture falls back to initials
  // Brainiac's own agent and automations have no member picture: they show the Brainiac logo.
  if (brainiac) return <span role="img" aria-label="Brainiac" title="Brainiac" className="inline-flex shrink-0"><BrainiacLogo size={size} className={className} /></span>;
  const face = photoURL && broken !== photoURL ? (
    <img src={photoURL} onError={() => setBroken(photoURL)} alt="" referrerPolicy="no-referrer" style={style} className={cn('shrink-0 rounded-full object-cover', className)} />
  ) : (
    <span
      aria-hidden
      style={{ ...style, background: `oklch(0.5 0.11 ${hue(id)})` /* uniform lightness: ≥4.5:1 with white for every hue */ }}
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white', className)}
    >
      {initials(name)}
    </span>
  );
  if (!agent) return face;
  // The AI's logo, as big as the picture, peeks out from behind it.
  const offset = Math.round(size * 0.6);
  const label = agent === 'claude' ? 'Uses Claude' : agent === 'codex' ? 'Uses Codex' : 'Uses Antigravity';
  return (
    <span className="relative inline-flex shrink-0" style={{ paddingRight: offset }} title={`${name} · ${label}`}>
      <span role="img" aria-label={label} style={{ width: size, height: size }}
        className={cn('absolute top-0 right-0 flex items-center justify-end rounded-full pr-[5%] text-white [&>svg]:h-[55%] [&>svg]:w-[55%] [&>svg]:fill-white', agent === 'claude' ? 'bg-[#D97757]' : agent === 'codex' ? 'bg-black' : 'bg-[#3367D6]')}>
        {agent === 'claude' ? <ClaudeLogo /> : agent === 'codex' ? <OpenAiLogo /> : <AntigravityLogo />}
      </span>
      <span className="relative inline-flex rounded-full shadow-[0_0_0_1.5px_var(--yg-bg)]">{face}</span>
    </span>
  );
}
