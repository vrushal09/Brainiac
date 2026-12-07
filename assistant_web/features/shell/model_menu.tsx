"use client";

import { useEffect, useRef, useState } from "react";
import { use_devices } from "@/features/devices/device_context";
import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";

type model_option = { id: string; label: string; note: string };
type model_state = { model: string; models: model_option[] };

// Which Claude model runs the chat, analyses and pull requests. Sonnet 5.5 unless you pick another here.
export function Model_menu() {
  const { device_epoch, active_device } = use_devices();
  const [state, set_state] = useState<model_state | null>(null);
  const [open, set_open] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    call_api<model_state>("/api/model").then(set_state).catch(() => set_state(null));
  }, [device_epoch, active_device?.id]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => !root.current?.contains(event.target as Node) && set_open(false);
    const escape = (event: KeyboardEvent) => event.key === "Escape" && set_open(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (!state) return null;
  const current = state.models.find((option) => option.id === state.model);

  const choose = (id: string) => {
    set_open(false);
    set_state({ ...state, model: id });
    call_api<model_state>("/api/model", "POST", { model: id }).then(set_state).catch(() => call_api<model_state>("/api/model").then(set_state).catch(() => undefined));
  };

  return (
    <div className="model_menu" ref={root}>
      <button className="usage_btn" onClick={() => set_open((value) => !value)} aria-haspopup="menu" aria-expanded={open} aria-label="Claude model" title="Claude model for chat and pull requests">
        <span>{current?.label ?? state.model}</span>
        <Icon name="chev_down" />
      </button>
      {open && (
        <div className="menu model_list" role="menu">
          {state.models.map((option) => (
            <button key={option.id} role="menuitemradio" aria-checked={option.id === state.model} className={`menu_item ${option.id === state.model ? "current" : ""}`} onClick={() => choose(option.id)}>
              <span className="model_text">
                <b>{option.label}</b>
                <span>{option.note}</span>
              </span>
              {option.id === state.model && <Icon name="check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
