import { Brand_link } from "@/shared/logo_mark";
import { Tile_pattern } from "@/shared/tile_pattern";
import { Theme_toggle } from "@/shared/theme_toggle";

type bare_screen_props = { children: React.ReactNode; art_label?: React.ReactNode };

// Split screen from the diary flow: form on the left, the brand pattern on the right.
export function Bare_screen({ children, art_label }: bare_screen_props) {
  return (
    <main className="bare">
      <div className="bare_card">
        <div className="bare_brand"><Brand_link /></div>
        <div className="bare_tools"><Theme_toggle /></div>
        <div className="bare_form">{children}</div>
        <div className="pattern_panel bare_art" aria-hidden={art_label ? undefined : true}>
          <Tile_pattern />
          {art_label && <div className="bare_art_label">{art_label}</div>}
        </div>
      </div>
    </main>
  );
}
