import { useEffect, useState } from 'react';
import { Check, Copy, Square, Volume2 } from 'lucide-react';
import { toast } from 'sonner';

/** Markdown read aloud: without the code and the signs a voice would spell out. */
const spoken = (markdown: string) => markdown.replace(/```[\s\S]*?```/g, ' code block. ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_#>`|]/g, '');

/** Under an answer: copy it, or have it read aloud. */
export function MessageActions({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const [speaking, setSpeaking] = useState<SpeechSynthesisUtterance | null>(null);
  useEffect(() => () => { if (speaking) speechSynthesis.cancel(); }, [speaking]);
  const copy = () => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => toast.error('Could not copy'));
  const read = () => {
    speechSynthesis.cancel();
    if (speaking) return setSpeaking(null);
    const utterance = new SpeechSynthesisUtterance(spoken(text));
    utterance.onend = utterance.onerror = () => setSpeaking(null);
    setSpeaking(utterance);
    // After the cleanup of the one before has run.
    setTimeout(() => speechSynthesis.speak(utterance), 0);
  };
  const cls = 'rounded-md p-1 text-fg-subtle hover:bg-hover hover:text-fg';
  return (
    <div className="mt-1 flex gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
      <button type="button" className={cls} aria-label="Copy" title="Copy" onClick={() => void copy()}>{copied ? <Check size={13} /> : <Copy size={13} />}</button>
      {'speechSynthesis' in window && (
        <button type="button" className={cls} aria-label={speaking ? 'Stop reading' : 'Read aloud'} title={speaking ? 'Stop reading' : 'Read aloud'} onClick={read}>
          {speaking ? <Square size={12} /> : <Volume2 size={13} />}
        </button>
      )}
    </div>
  );
}
