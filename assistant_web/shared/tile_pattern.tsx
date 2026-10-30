import { TILE_CODE, TILE_DONE, TILE_TALK, TILE_TASKS } from "@/shared/logo_mark";

// The brand pattern: the logo tiles plus a few texture-only shapes, flat colour on black.
const TILE_RING = "M50 0a50 50 0 1 0 0 100a50 50 0 1 0 0-100zM50 30a20 20 0 1 1 0 40a20 20 0 1 1 0-40z";
const TILE_DOTS = "M0 24a24 24 0 1 0 48 0a24 24 0 1 0-48 0zM52 24a24 24 0 1 0 48 0a24 24 0 1 0-48 0zM0 76a24 24 0 1 0 48 0a24 24 0 1 0-48 0zM52 76a24 24 0 1 0 48 0a24 24 0 1 0-48 0z";
const TILE_SPARK = "M0 0H100V100H0ZM50 8Q50 50 8 50Q50 50 50 92Q50 50 92 50Q50 50 50 8Z";
const TILE_MOONS = "M0 0A50 50 0 0 1 0 100ZM50 0H100V100H50A50 50 0 0 0 50 0Z";
const TILE_STEPS = "M50 0H100V50H50ZM0 50H50V100H0Z";
const TILE_CHECK = "M0 54L24 30L40 46L76 10L100 34L40 94Z";
const TILE_PETAL = "M0 0H50A50 50 0 0 1 0 50ZM100 0V50A50 50 0 0 1 50 0ZM0 100V50A50 50 0 0 1 50 100ZM100 100H50A50 50 0 0 1 100 50Z";
const TILE_WEDGE = "M0 0L100 100H0ZM100 0V70L30 0Z";

const SHAPES = [TILE_TALK, TILE_TASKS, TILE_CODE, TILE_DONE, TILE_RING, TILE_DOTS, TILE_SPARK, TILE_MOONS, TILE_STEPS, TILE_CHECK, TILE_PETAL, TILE_WEDGE];
const COLOURS = ["pink", "violet", "orange", "mint", "sky", "yellow"];
const COLUMNS = 8;
const ROWS = 4;
const STEP = 112;
const SHAPE_ROW_SHIFT = 5;
const SHAPE_COLUMN_SHIFT = 3;
const COLOUR_ROW_SHIFT = 2;

const CELLS = Array.from({ length: ROWS * COLUMNS }, (_, index) => {
  const row = Math.floor(index / COLUMNS);
  const column = index % COLUMNS;
  return {
    key: index,
    x: column * STEP,
    y: row * STEP,
    shape: SHAPES[(row * SHAPE_ROW_SHIFT + column * SHAPE_COLUMN_SHIFT) % SHAPES.length],
    colour: COLOURS[(column + row * COLOUR_ROW_SHIFT) % COLOURS.length],
  };
});

export function Tile_pattern() {
  return (
    <svg className="tile_pattern" width="100%" height="100%" aria-hidden="true">
      <defs>
        <pattern id="brand_tiles" width={COLUMNS * STEP} height={ROWS * STEP} patternUnits="userSpaceOnUse">
          {CELLS.map((cell) => (
            <path key={cell.key} className={`tile_${cell.colour}`} d={cell.shape} fillRule="evenodd" transform={`translate(${cell.x} ${cell.y})`} />
          ))}
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#brand_tiles)" />
    </svg>
  );
}
