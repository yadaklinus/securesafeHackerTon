import Link from "next/link";
import { ArrowLeft, ShieldCheck } from "lucide-react";

export default function NotFound() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center bg-base px-5 py-24 text-center text-fg">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-accent/30 bg-accent/15">
        <ShieldCheck className="h-6 w-6 text-accent" />
      </span>
      <p className="mt-6 text-[12px] font-semibold uppercase tracking-[0.12em] text-fg-faint">404</p>
      <h1 className="mt-2 text-[32px] font-bold tracking-[-0.02em]">Page not found</h1>
      <p className="mt-3 max-w-[42ch] text-pretty text-[15px] leading-relaxed text-fg-muted">
        This page does not exist or was moved. Your deals are safe — head back to the dashboard.
      </p>
      <Link
        href="/dashboard"
        className="mt-8 flex items-center gap-2 rounded-xl bg-accent px-5 py-3 text-[14px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.98]"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to dashboard
      </Link>
    </main>
  );
}
