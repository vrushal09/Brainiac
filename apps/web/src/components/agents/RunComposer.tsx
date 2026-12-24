import { useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Paperclip, Square } from 'lucide-react';
import { AGENT_EFFORTS, RUN_MODELS, type ReplyOptions } from '@brainiac/domain';
import { cn, pastedFiles } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { DictateButton } from '@/components/chat/DictateButton';

/** Claude Code commands that need no terminal. They are sent as the reply and Claude Code runs them. */
const COMMANDS = [
  { name: '/compact', hint: 'Shorten the conversation so far' },
  { name: '/review', hint: 'Review the pull request' },
  { name: '/security-review', hint: 'Check the changes for security problems' },
  { name: '/init', hint: 'Write a CLAUDE.md for this repository' },
];
const MODEL_LABEL: Record<(typeof RUN_MODELS)[number], string> = {
  'claude-opus-5-5': 'Opus 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-haiku-5-5': 'Haiku 5.5', 'claude-fable-5-2': 'Fable 5.2',
};
const CHOICES = 'brainiac.chat.options';
const selectCls = 'h-7 rounded-md bg-transparent px-1 text-xs text-fg-muted outline-none hover:bg-hover disabled:opacity-50';

function keptOptions(): ReplyOptions {
  try { return JSON.parse(localStorage.getItem(CHOICES) ?? '{}') as ReplyOptions; } catch { return {}; }
}

/**
 * The reply box. What is typed is kept per run until it is sent. `history` is what was said before, newest last,
 * for the up arrow.
 */
export function RunComposer({ runId, claude, blocker, placeholder, history, canSend, attachFull, files, onAttach, onSend, onStop }: {
  runId: string;
  claude: boolean;
  blocker: string | null;
  placeholder: string;
  history: string[];
  canSend: boolean;
  attachFull: boolean;
  files: ReactNode;
  onAttach(picked: File[]): void;
  onSend(text: string, options: ReplyOptions): Promise<boolean>;
  onStop: (() => void) | null;
}) {
  const draftKey = `brainiac.chat.draft.${runId}`;
  const [text, setText] = useState(() => localStorage.getItem(draftKey) ?? '');
  const [options, setOptions] = useState<ReplyOptions>(keptOptions);
  const [recall, setRecall] = useState<number | null>(null);
  const [picked, setPicked] = useState(0);
  const [dropping, setDropping] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  const write = (value: string) => {
    setText(value);
    setPicked(0);
    if (value) localStorage.setItem(draftKey, value);
    else localStorage.removeItem(draftKey);
  };
  const choose = (patch: ReplyOptions) => {
    const next = Object.fromEntries(Object.entries({ ...options, ...patch }).filter(([, v]) => v)) as ReplyOptions;
    setOptions(next);
    localStorage.setItem(CHOICES, JSON.stringify(next));
  };
  const commands = claude && /^\/[\w-]*$/.test(text) ? COMMANDS.filter((c) => c.name.startsWith(text) && c.name !== text) : [];
  const send = async () => {
    const value = text.trim();
    if (!value || !canSend) return;
    if (await onSend(value, claude ? options : {})) { write(''); setRecall(null); }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (commands.length) {
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (step) { e.preventDefault(); setPicked((n) => (n + step + commands.length) % commands.length); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); write(commands[picked]!.name); return; }
    }
    if (e.key === 'Tab' && e.shiftKey && claude) { e.preventDefault(); choose({ plan: !options.plan }); return; }
    // Up and down walk through earlier replies, as in Claude Code.
    if (e.key === 'ArrowUp' && history.length && (!text || recall !== null)) {
      e.preventDefault();
      const next = Math.max(0, (recall ?? history.length) - 1);
      setRecall(next);
      write(history[next]!);
      return;
    }
    if (e.key === 'ArrowDown' && recall !== null) {
      e.preventDefault();
      const next = recall + 1;
      setRecall(next < history.length ? next : null);
      write(history[next] ?? '');
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
  };

  return (
    <form className="relative px-3 pt-1 pb-3" onSubmit={(e) => { e.preventDefault(); void send(); }}
      onDragOver={(e) => { if (!blocker && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
      onDrop={(e) => { e.preventDefault(); setDropping(false); if (!blocker) onAttach([...e.dataTransfer.files]); }}>
      {commands.length > 0 && (
        <ul role="listbox" aria-label="Commands" className="absolute inset-x-3 bottom-full z-10 mx-auto max-w-3xl rounded-xl bg-elevated p-1 shadow-pop">
          {commands.map((c, i) => (
            <li key={c.name} role="option" aria-selected={i === picked}>
              <button type="button" className={cn('flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-hover', i === picked && 'bg-hover')}
                onClick={() => { write(c.name); box.current?.focus(); }}>
                <span className="font-mono">{c.name}</span><span className="truncate text-xs text-fg-subtle">{c.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className={cn('mx-auto max-w-3xl rounded-2xl border border-border bg-elevated p-2 shadow-sm focus-within:border-accent', dropping && 'border-dashed border-accent')}>
        {files}
        <textarea
          ref={box} aria-label="Reply to Brainiac" rows={2} maxLength={8000} value={text} disabled={!!blocker}
          placeholder={dropping ? 'Drop files to attach' : placeholder}
          className="max-h-60 w-full resize-none bg-transparent px-2 py-1 text-sm outline-none [field-sizing:content] placeholder:text-fg-subtle"
          onChange={(e) => { setRecall(null); write(e.target.value); }}
          onPaste={(e) => { const pasted = pastedFiles(e.clipboardData); if (pasted.length) { e.preventDefault(); onAttach(pasted); } }}
          onKeyDown={onKeyDown}
        />
        <div className="flex items-center gap-1">
          <Button type="button" size="icon" variant="ghost" aria-label="Attach files" title="Attach files" disabled={!!blocker || attachFull} onClick={() => picker.current?.click()}><Paperclip size={14} /></Button>
          <input ref={picker} type="file" multiple hidden aria-label="Attach files" onChange={(e) => { onAttach([...(e.target.files ?? [])]); e.target.value = ''; }} />
          {claude && (
            <>
              <button type="button" aria-pressed={!!options.plan} title="Plan mode: Claude reads and proposes, and changes nothing (Shift+Tab)" disabled={!!blocker}
                onClick={() => choose({ plan: !options.plan })}
                className={cn('h-7 rounded-md px-2 text-xs disabled:opacity-50', options.plan ? 'bg-accent-soft font-medium text-accent-text' : 'text-fg-muted hover:bg-hover')}>Plan</button>
              <select aria-label="Model" className={selectCls} disabled={!!blocker} value={options.model ?? ''} onChange={(e) => choose({ model: (e.target.value || undefined) as ReplyOptions['model'] })}>
                <option value="">Model</option>
                {RUN_MODELS.map((m) => <option key={m} value={m}>{MODEL_LABEL[m]}</option>)}
              </select>
              <select aria-label="Effort" className={selectCls} disabled={!!blocker} value={options.effort ?? ''} onChange={(e) => choose({ effort: (e.target.value || undefined) as ReplyOptions['effort'] })}>
                <option value="">Effort</option>
                {AGENT_EFFORTS.map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </>
          )}
          <span className="ml-auto" />
          <DictateButton target={box} disabled={!!blocker} />
          {onStop && !text.trim()
            ? <Button type="button" size="icon" variant="primary" className="rounded-full" aria-label="Stop Brainiac" title="Stop Brainiac" onClick={onStop}><Square size={11} /></Button>
            : <Button type="submit" size="icon" variant="primary" className="rounded-full" aria-label="Send" disabled={!canSend || !text.trim()}><ArrowUp size={14} /></Button>}
        </div>
      </div>
    </form>
  );
}
