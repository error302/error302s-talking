import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "error302 Connect — Admin",
  description: "Own your SMS gateway: projects, API keys, gateways, delivery and spend.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif", background: "#f4f6f8", color: "#102635" }}>
        {children}
      </body>
    </html>
  );
}
