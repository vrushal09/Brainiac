"use client";

import { store_set } from "@/shared/api_client";
import { Icon } from "@/shared/icons";

const DARK_CLASS = "dark_mode";
const MODE_KEY = "assistant_mode";

const flip_mode = () => {
  const is_dark = document.documentElement.classList.toggle(DARK_CLASS);
  store_set(MODE_KEY, is_dark ? "dark" : "light");
};

export function Theme_toggle() {
  return (
    <button className="icon_btn" onClick={flip_mode} aria-label="Toggle dark mode">
      <Icon name="moon" class_name="moon" />
      <Icon name="sun" class_name="sun" />
    </button>
  );
}
