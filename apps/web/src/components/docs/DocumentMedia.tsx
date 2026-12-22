import { useEffect, useState } from 'react';
import { rest } from '@/lib/rest';

const ATTACHMENT = /^\/workspaces\/[\w-]+\/issues\/[\w-]+\/attachments\/[\w-]+\/content$/;

/** A picture or video in a document. Uploaded files load with the person's sign-in; web addresses stay links. */
export function DocumentMedia({ src, alt }: { src?: string; alt?: string }) {
  const ours = !!src && ATTACHMENT.test(src);
  const [file, setFile] = useState<{ url: string; video: boolean } | 'missing' | null>(null);
  useEffect(() => {
    if (!ours) return;
    let gone = false;
    let url = '';
    rest(src).then((r) => r.blob()).then((blob) => {
      if (gone) return;
      url = URL.createObjectURL(blob);
      setFile({ url, video: blob.type.startsWith('video/') });
    }, () => { if (!gone) setFile('missing'); });
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [src, ours]);
  if (!ours) {
    if (!src) return null;
    if (/^https?:/i.test(src)) return <a href={src} target="_blank" rel="noreferrer noopener">{alt || 'image'}</a>;
    // A path in the repository that was never uploaded: a link to it would only open an empty page of the app.
    return <span className="text-fg-subtle">{alt || 'File'} was not uploaded with this document ({src})</span>;
  }
  if (file === 'missing') return <span className="text-fg-subtle">{alt || 'File'} is not available</span>;
  if (!file) return <span className="block h-40 animate-pulse rounded-md bg-hover" aria-label={`Loading ${alt || 'file'}`} />;
  return file.video
    ? <video src={file.url} controls preload="metadata" aria-label={alt} className="max-h-[70vh] max-w-full rounded-md" />
    : <img src={file.url} alt={alt ?? ''} className="max-w-full rounded-md" />;
}
