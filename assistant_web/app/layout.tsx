import type { Metadata } from "next";
import "@fontsource/inter-tight/400.css";
import "@fontsource/inter-tight/500.css";
import "@fontsource/inter-tight/600.css";
import "@fontsource/inter-tight/700.css";
import { Devices_provider } from "@/features/devices/device_context";
import { App_shell } from "@/features/shell/app_shell";
import { Projects_provider } from "@/features/shell/projects_context";
import "./globals.css";

export const metadata: Metadata = {
  title: "Assistant",
  description: "Every task you own, across Plane and your coding projects.",
  icons: {
    icon: [
      { url: "/icon-192.png?v=4", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png?v=4", sizes: "512x512", type: "image/png" },
      { url: "/favicon.ico?v=4", sizes: "any" },
    ],
    apple: "/icon-192.png?v=4",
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
      <body>
        <Devices_provider>
          <Projects_provider>
            <App_shell>{children}</App_shell>
          </Projects_provider>
        </Devices_provider>
      </body>
    </html>
  );
}
