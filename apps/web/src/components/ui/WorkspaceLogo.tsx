/** A workspace's logo, or its initial when it has none. Only inline image data is rendered (CSP). */
export function WorkspaceLogo({ name, logoUrl, size }: { name: string; logoUrl?: string | null; size: number }) {
  const style = { width: size, height: size, borderRadius: size / 5 };
  return logoUrl?.startsWith('data:image/') ? (
    <img src={logoUrl} alt="" style={style} className="shrink-0 object-cover" />
  ) : (
    <span aria-hidden style={{ ...style, fontSize: size * 0.5 }} className="flex shrink-0 items-center justify-center bg-accent font-bold text-accent-fg">
      {name[0]?.toUpperCase()}
    </span>
  );
}
