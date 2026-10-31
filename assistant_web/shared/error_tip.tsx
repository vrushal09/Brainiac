"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/shared/icons";

const GAP = 8;
const EDGE = 12;
const CLOSE_DELAY_MS = 150;
const COPIED_MS = 1500;

type position = { top: number; left: number };

// A tooltip you can move into: the text is selectable and has a Copy button, which the native title attribute cannot offer.
export function Error_tip({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [open, set_open] = useState(false);
  const [place, set_place] = useState<position | null>(null);
  const [copied, set_copied] = useState(false);

  const show = () => {
    clearTimeout(timer.current);
    set_open(true);
  };
  const hide = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      set_open(false);
      set_place(null);
    }, CLOSE_DELAY_MS);
  };

  useEffect(() => () => clearTimeout(timer.current), []);

  // Measured after the panel renders, so it can sit under the icon, or above it when there is no room below.
  useEffect(() => {
    if (!open || !anchor.current || !panel.current) return;
    const box = anchor.current.getBoundingClientRect();
    const size = panel.current.getBoundingClientRect();
    const above = box.bottom + GAP + size.height > window.innerHeight - EDGE && box.top - GAP - size.height > EDGE;
    const left = Math.min(Math.max(box.right - size.width, EDGE), window.innerWidth - size.width - EDGE);
    set_place({ top: above ? box.top - GAP - size.height : box.bottom + GAP, left });
  }, [open, text]);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => event.key === "Escape" && set_open(false);
    const dismiss = (event: Event) => {
      if (!panel.current?.contains(event.target as Node)) set_open(false); // scrolling the error text itself must not close it
    };
    window.addEventListener("keydown", close);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [open]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      set_copied(true);
      setTimeout(() => set_copied(false), COPIED_MS);
    } catch {
      // Clipboard blocked: leave the text selected so Ctrl+C still works.
      const target = panel.current?.querySelector(".tip_text");
      if (!target) return;
      const range = document.createRange();
      range.selectNodeContents(target);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    }
  };

  return (
    <span ref={anchor} className="tip_anchor" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {children}
      {open &&
        createPortal(
          <div
            ref={panel}
            className="tip_panel"
            role="tooltip"
            style={{ top: place?.top ?? 0, left: place?.left ?? 0, visibility: place ? "visible" : "hidden" }}
            onMouseEnter={show}
            onMouseLeave={hide}
          >
            <div className="tip_head">
              <span className="tip_title">{title}</span>
              <button type="button" className="tip_copy" onClick={copy} aria-label="Copy error">
                <Icon name={copied ? "check" : "copy"} />
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <div className="tip_text">{text}</div>
          </div>,
          document.body,
        )}
    </span>
  );
}
