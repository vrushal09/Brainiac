"use client";

import Link from "next/link";
import { Icon } from "@/shared/icons";
import { Usage_menu } from "@/features/usage/usage_menu";
import { Theme_toggle } from "@/shared/theme_toggle";
import { use_menu } from "./app_shell";
import { Claude_status } from "./claude_status";
import { Model_menu } from "./model_menu";

type page_header_props = {
  title: string;
  back?: { href: string; label: string };
  leading?: React.ReactNode; // logo or avatar, left of the title
  crumb?: string; // the section you are in, after the title
  meta?: React.ReactNode; // quiet extra text, like a folder path
  actions?: React.ReactNode;
};

// One fixed-height row at the top of every page, as tall as the sidebar brand row so the two hairlines line up:
// [back] [logo] title / section   meta ........ actions, theme.
export function Page_header({ title, back, leading, crumb, meta, actions }: page_header_props) {
  const menu = use_menu();
  return (
    <header className="page_header">
      <div className="header_left">
        {menu.available && <button className="icon_btn menu_toggle" onClick={menu.open} aria-label="Open menu"><Icon name="menu" /></button>}
        {back && <Link className="icon_btn back_btn" href={back.href} aria-label={back.label} title={back.label}><Icon name="arrow_left" /></Link>}
        {leading}
        <h1 className="page_title">{title}</h1>
        {crumb && <span className="page_crumb"><span aria-hidden="true">/</span>{crumb}</span>}
        {meta && <span className="page_meta">{meta}</span>}
      </div>
      <div className="page_actions">
        {actions}
        <Claude_status />
        <Model_menu />
        <Usage_menu />
        <Theme_toggle />
      </div>
    </header>
  );
}
