"use client";

import { useRef, useState } from "react";
import { LOGO_PIXELS } from "@/config/constants";
import { Icon } from "@/shared/icons";
import { Project_avatar } from "@/shared/project_avatar";

type logo_picker_props = { name: string; logo: string | null; on_change: (logo: string | null) => void };

// Crops the picked image to a centered square and shrinks it, so the saved logo stays a few kilobytes.
function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = LOGO_PIXELS;
      canvas
        .getContext("2d")
        ?.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, LOGO_PIXELS, LOGO_PIXELS);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/png"));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("that file is not an image"));
    };
    image.src = url;
  });
}

// Avatar preview with Upload and Remove. Used when creating a project and when editing one.
export function Logo_picker({ name, logo, on_change }: logo_picker_props) {
  const input = useRef<HTMLInputElement>(null);
  const [error, set_error] = useState("");

  const pick = async (file: File | undefined) => {
    if (!file) return;
    set_error("");
    try {
      on_change(await shrink(file));
    } catch (failure) {
      set_error((failure as Error).message);
    }
  };

  return (
    <div className="logo_picker">
      <Project_avatar name={name || "?"} logo={logo} size={56} />
      <div className="stack" style={{ gap: 6 }}>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn btn_secondary btn_sm" onClick={() => input.current?.click()}>
            <Icon name="upload" />
            {logo ? "Change logo" : "Upload logo"}
          </button>
          {logo && <button type="button" className="btn btn_tertiary btn_sm" onClick={() => on_change(null)}>Remove</button>}
        </div>
        <p className="text_xs c_quaternary">PNG, JPG or WebP. Cropped to a square.</p>
        {error && <p className="text_xs" style={{ color: "var(--text_error)" }} role="alert">{error}</p>}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(event) => {
          void pick(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
    </div>
  );
}
