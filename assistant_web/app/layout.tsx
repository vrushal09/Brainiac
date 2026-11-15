import type { Metadata } from "next";
import "@fontsource/inter-tight/400.css";
import "@fontsource/inter-tight/500.css";
import "@fontsource/inter-tight/600.css";
import "@fontsource/inter-tight/700.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Assistant",
  description: "Every task you own, across Slack, Plane and your coding sessions.",
  icons: {
    icon: [
      { url: "/favicon.ico?v=2", sizes: "any" },
      { url: "/icon-192.png?v=2", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png?v=2", sizes: "512x512", type: "image/png" },
    ],
    apple: "/icon-192.png?v=2",
  },
};

// Runs before paint so the saved theme never flashes the wrong colors.
const THEME_SCRIPT = `try{var m=localStorage.getItem('assistant_mode');
if(!m)m=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';
if(m==='dark')document.documentElement.classList.add('dark_mode')}catch(e){}`;

export default function Root_layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
