"use client";

import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

// Claude and the task sources write Markdown. This shows it rendered (headings, lists, code, tables, links) instead of as raw symbols.
export function Markdown_text({ text, class_name = "" }: { text: string; class_name?: string }) {
  return (
    <div className={`chat_md ${class_name}`}>
      <Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> }}>
        {text}
      </Markdown>
    </div>
  );
}
