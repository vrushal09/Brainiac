type project_avatar_props = { name: string; logo?: string | null; size?: number };

// The project's logo: its uploaded image, or its first letter on a flat neutral tile until one is uploaded.
export function Project_avatar({ name, logo, size = 32 }: project_avatar_props) {
  if (logo) return <img className="project_avatar project_logo" src={logo} alt="" width={size} height={size} style={{ width: size, height: size }} />;
  const letter = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <span className="project_avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }} aria-hidden="true">
      {letter}
    </span>
  );
}
