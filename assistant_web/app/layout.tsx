import type { Metadata } from "next";
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Assistant",
  description: "Every task you own, across Slack, Plane and your coding sessions.",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/icon-192.png",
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
