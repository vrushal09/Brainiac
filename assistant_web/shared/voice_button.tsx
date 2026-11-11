"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/shared/icons";
import { can_dictate, start_dictation, type dictation } from "@/shared/speech";

// A mic button for any text box: press it, speak, pause. What you said is added to the end of the text.
export function Voice_button({ on_text, label = "Speak instead of typing" }: { on_text: (spoken: string) => void; label?: string }) {
  const [listening, set_listening] = useState<string | null>(null);
  const [supported, set_supported] = useState(false);
  const engine = useRef<dictation | null>(null);
  useEffect(() => {
    set_supported(can_dictate());
    return () => engine.current?.stop();
  }, []);
  if (!supported) return null;

  const toggle = () => {
    if (engine.current) {
      engine.current.stop();
      return;
    }
    engine.current = start_dictation(
      (heard) => set_listening(heard),
      (final_text) => on_text(final_text),
      () => {
        engine.current = null;
        set_listening(null);
      },
    );
    if (engine.current) set_listening("");
  };

  return (
    <span className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
      <button type="button" className={`chat_mic ${listening !== null ? "on" : ""}`} onClick={toggle} aria-pressed={listening !== null} aria-label={label} title={listening !== null ? "Stop listening" : label}>
        <Icon name="mic" />
      </button>
      {listening !== null && <span className="text_xs c_tertiary" role="status">{listening || "Listening… speak now"}</span>}
    </span>
  );
}
