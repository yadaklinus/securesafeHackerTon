import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "SecureShip — Protected Nigerian Escrow",
    template: "%s | SecureShip",
  },
  description:
    "Buy and sell with money held safely by a licensed processor. Check sellers for scam reports, confirm delivery with a PIN, and only then release payment.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-dvh flex-col bg-base text-fg">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[70] focus:rounded-lg focus:bg-accent focus:px-4 focus:py-2 focus:text-[14px] focus:font-bold focus:text-accent-ink"
        >
          Skip to content
        </a>
        <div id="main-content" className="flex min-h-dvh flex-col">
          {children}
        </div>
      </body>
    </html>
  );
}
