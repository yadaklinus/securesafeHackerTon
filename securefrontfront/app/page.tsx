import Link from "next/link";
import { ArrowRight, Lock, Search, ShieldCheck } from "lucide-react";
import { MarketHandoverBanner } from "@/components/dashboard/artwork";

const STEPS = [
  {
    title: "Start a deal",
    text: "Name the item, seller and price. We check the seller's phone number against scam reports first.",
  },
  {
    title: "Pay into held account",
    text: "Your money goes to a licensed payment processor, not straight to the seller.",
  },
  {
    title: "Inspect on handover",
    text: "The seller ships and hands over with a PIN. Check the item before you confirm anything.",
  },
  {
    title: "Confirm to release",
    text: "Confirm with your private release PIN. The seller is paid after delivery.",
  },
];

export default function Home() {
  return (
    <div className="flex flex-1 flex-col bg-base text-fg">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-5 py-5 md:px-8">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-accent/30 bg-accent/15">
            <ShieldCheck className="h-5 w-5 text-accent" strokeWidth={2.2} />
          </span>
          <span className="text-[16px] font-bold tracking-tight">Secure Ship</span>
        </div>
        <nav aria-label="Primary" className="flex items-center gap-2">
          <Link
            href="/login"
            className="hidden rounded-lg px-3.5 py-2 text-[14px] font-medium text-fg-muted transition hover:bg-surface-2 hover:text-fg sm:block"
          >
            Open dashboard
          </Link>
          <Link
            href="/login"
            className="flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-[14px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.98]"
          >
            Start a deal
            <ArrowRight className="h-4 w-4" />
          </Link>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-5 pb-20 md:px-8">
        <section className="grid items-center gap-10 pt-10 md:pt-16 lg:grid-cols-12">
          <div className="animate-rise lg:col-span-6">
            <p className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.12em] text-accent">
              <Lock className="h-3.5 w-3.5" />
              Protected Nigerian escrow
            </p>
            <h1 className="mt-4 max-w-[13ch] text-balance text-[44px] font-extrabold leading-[1.04] tracking-[-0.03em] md:text-[60px]">
              Inspect first. Pay only when it is right.
            </h1>
            <p className="mt-5 max-w-[52ch] text-pretty text-[17px] leading-relaxed text-fg-muted">
              Money stays with a licensed processor while you meet the seller and check the item.
              Release it with a private PIN — or open a dispute and freeze the funds.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/login"
                className="flex items-center gap-2 rounded-xl bg-accent px-5 py-3.5 text-[15px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.98]"
              >
                Open your deals
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/login"
                className="flex items-center gap-2 rounded-xl border border-edge bg-surface-2 px-5 py-3.5 text-[15px] font-semibold text-fg transition hover:bg-surface-3 active:scale-[0.98]"
              >
                <Search className="h-4 w-4 text-accent" />
                Check a seller
              </Link>
            </div>
          </div>
          <div className="animate-rise lg:col-span-6" style={{ animationDelay: "80ms" }}>
            <MarketHandoverBanner />
            <p className="mt-3 text-center text-[12px] text-fg-faint">
              Handover in person, phone number checked — the way most deals on WhatsApp and Instagram already happen.
            </p>
          </div>
        </section>

        <section aria-labelledby="how-it-works-heading" className="mt-20 md:mt-28">
          <h2 id="how-it-works-heading" className="text-[26px] font-bold tracking-[-0.02em]">
            How Secure Ship works
          </h2>
          <ol className="mt-6 grid gap-px overflow-hidden rounded-2xl border border-edge bg-edge-soft sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((step, i) => (
              <li key={step.title} className="bg-surface p-5">
                <span className="text-[13px] font-bold tabular-nums text-accent">{i + 1}</span>
                <h3 className="mt-2 text-[15px] font-bold">{step.title}</h3>
                <p className="mt-1.5 text-[13.5px] leading-relaxed text-fg-muted">{step.text}</p>
              </li>
            ))}
          </ol>
        </section>
      </main>

      <footer className="border-t border-edge-soft">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-5 text-[12.5px] text-fg-faint md:px-8">
          <span>Secure Ship — escrow held by a licensed payment processor.</span>
          <span>Fee: ₦100 under ₦5,000, otherwise 2% capped at ₦2,500. No payment outside escrow is protected.</span>
        </div>
      </footer>
    </div>
  );
}
