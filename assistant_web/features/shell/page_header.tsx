"use client";

import Link from "next/link";
import { Icon } from "@/shared/icons";
import { use_menu } from "./app_shell";

type page_header_props = {
  title: string;
  back?: { href: string; label: string };
  leading?: React.ReactNode; // logo or avatar, left of the title
  crumb?: string; // the section you are in, after the title
  meta?: React.ReactNode; // quiet extra text, like a folder path
  actions?: React.ReactNode;
};

// Clean minimal top row matching the sidebar brand height: title, section crumb, meta, and optional page action.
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
      {actions && <div className="page_actions">{actions}</div>}
    </header>
  );
}
