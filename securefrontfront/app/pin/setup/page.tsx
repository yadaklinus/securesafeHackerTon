import type { Metadata } from "next";
import PinSetupForm from "./pin-setup-form";

export const metadata: Metadata = {
  title: "Set release PIN",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function PinSetupPage() {
  return <PinSetupForm />;
}
