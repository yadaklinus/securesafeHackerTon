import type { Metadata } from "next";
import LoginPanel from "./login-panel";

export const metadata: Metadata = {
  title: "Log in",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function LoginPage() {
  return <LoginPanel />;
}
