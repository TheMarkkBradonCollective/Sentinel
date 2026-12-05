import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./platforms.css";
import "./shelf.css";
import "./infrastructure.css";
import "./application.css";
import RegisterServiceWorker from "@/components/RegisterServiceWorker";
export const metadata: Metadata = {
  title: "Sentinel — See Everything. Build Anything.",
  description: "Your GitHub development command center. Monitor projects, builds, issues, and security from one place.",
  applicationName: "Sentinel",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Sentinel", statusBarStyle: "black-translucent" }
};
export const viewport: Viewport = { themeColor: "#090d16", colorScheme: "dark" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}<RegisterServiceWorker /></body></html>;
}