import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { DashboardAuthGate } from "./auth-gate";

export const metadata: Metadata = {
  title: "Deals",
  description:
    "Track escrow deals, check sellers against scam reports, and manage your Secure Ship profile.",
};

export default function DashboardPage() {
  return (
    <DashboardAuthGate>
      <DashboardShell />
    </DashboardAuthGate>
  );
}
