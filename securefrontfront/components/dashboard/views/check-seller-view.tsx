import { AlertCircle, Flag, Loader2, RefreshCw, ShieldCheck, X } from "lucide-react";
import type { ScamReport, SellerCheckState } from "../types";
import { MarketHandoverBanner } from "../artwork";
import { SectionHeading } from "../deal-row";

interface CheckSellerViewProps {
  query: string;
  onQueryChange: (value: string) => void;
  check: SellerCheckState;
  reports: ScamReport[];
  reportsLoading: boolean;
  reportsError: string;
  onRetryReports: () => void;
  onReportScam: () => void;
}

function digitsOf(value: string): string {
  return value.replace(/\D/g, "");
}

function ReportMeta({ report }: { report: ScamReport }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {report.isConfirmed && (
        <span className="rounded-md bg-danger/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-danger">
          Verified
        </span>
      )}
      {typeof report.reportCount === "number" && report.reportCount > 1 && (
        <span className="text-[11px] text-fg-faint">{report.reportCount} reports</span>
      )}
    </span>
  );
}

export function CheckSellerView({
  query,
  onQueryChange,
  check,
  reports,
  reportsLoading,
  reportsError,
  onRetryReports,
  onReportScam,
}: CheckSellerViewProps) {
  const hasQuery = digitsOf(query).length >= 7;
  const isChecking = hasQuery && (check.status === "checking" || check.query !== digitsOf(query));

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-5 pb-28 pt-6 md:px-8 md:pb-12 md:pt-8">
      <h1 className="animate-rise text-[28px] font-bold tracking-[-0.02em] text-fg">Check a seller</h1>

      <div className="mt-5">
        <label htmlFor="seller-phone-lookup" className="mb-2 block text-[13px] font-medium text-fg-muted">
          Seller&apos;s phone number
        </label>
        <div className="relative">
          <input
            id="seller-phone-lookup"
            type="tel"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="0809 000 1234"
            className="w-full rounded-xl border border-transparent bg-field-soft px-4 py-3.5 pr-11 text-[15px] text-fg outline-none transition placeholder:text-fg-faint/70 focus:border-accent"
          />
          {query && (
            <button
              type="button"
              onClick={() => onQueryChange("")}
              aria-label="Clear phone number"
              className="absolute right-3.5 top-1/2 flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-fg-faint transition hover:bg-surface-3 hover:text-fg"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {hasQuery && (
          <div className="mt-3" role="status" aria-live="polite">
            {isChecking ? (
              <div className="flex items-center gap-2.5 rounded-xl border border-edge bg-surface-2 p-3.5 text-[13px] font-medium text-fg-muted">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" />
                <span>Checking the SecureShip scam ledger…</span>
              </div>
            ) : check.status === "error" ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-danger/40 bg-danger/10 p-3.5 text-[13px] text-fg">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                <span>{check.error || "Could not check the scam ledger. Try again."}</span>
              </div>
            ) : check.status === "done" && check.result?.report ? (
              <div className="rounded-xl border border-danger/40 bg-danger/15 p-3.5">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                  <div className="min-w-0 flex-1 text-[13px] text-fg">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-danger">
                        {check.result.flagged
                          ? "Warning: this number is on the scam ledger"
                          : "Community reports found for this number"}
                      </span>
                      <ReportMeta report={check.result.report} />
                    </div>
                    <div className="mt-1.5 text-[14px] font-semibold tabular-nums text-fg">
                      {check.result.report.phone}
                      <span className="ml-2 text-[13px] font-normal text-fg-muted">
                        {check.result.report.name}
                      </span>
                    </div>
                    <p className="mt-1 text-[13px] leading-snug text-fg/90">
                      {check.result.report.description}
                    </p>
                    <p className="mt-2 text-[12px] text-fg-muted">
                      Do not pay outside escrow. Only release funds after you inspect the item.
                    </p>
                  </div>
                </div>
              </div>
            ) : check.status === "done" ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-accent/35 bg-accent/15 p-3.5 text-[13px] font-medium text-accent">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  No community scam reports found for {query}. That&apos;s not a guarantee — keep payment
                  inside escrow.
                </span>
              </div>
            ) : null}
          </div>
        )}
      </div>

      <div className="mt-5">
        <MarketHandoverBanner />
      </div>

      <section aria-labelledby="recent-reports-heading" className="mt-7">
        <SectionHeading id="recent-reports-heading">Recent reports</SectionHeading>
        {reportsLoading ? (
          <div className="flex items-center gap-2 py-4 text-[13px] text-fg-muted" role="status">
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            Loading recent reports…
          </div>
        ) : reportsError ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/40 bg-danger/10 p-3.5 text-[13px] text-fg">
            <span>{reportsError}</span>
            <button
              type="button"
              onClick={onRetryReports}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-edge px-3 py-1.5 text-[12px] font-semibold text-fg transition hover:bg-surface-2"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </button>
          </div>
        ) : reports.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-edge px-5 py-6 text-[14px] text-fg-faint">
            No community reports yet. Reports submitted here appear in the ledger for everyone.
          </p>
        ) : (
          <div className="divide-y divide-edge-soft border-b border-edge-soft">
            {reports.map((report) => (
              <article key={report.id} className="py-3.5">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="text-[14px] font-bold tabular-nums text-fg">{report.phone}</span>
                  <span className="text-[13px] text-fg-faint">{report.name}</span>
                  <ReportMeta report={report} />
                </div>
                <p className="mt-1 text-[14px] leading-snug text-fg/90">{report.description}</p>
              </article>
            ))}
          </div>
        )}
      </section>

      <button
        type="button"
        onClick={onReportScam}
        className="mt-4 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-edge-soft px-4 py-3.5 text-[14px] font-semibold text-fg transition hover:bg-surface-3 active:scale-[0.99]"
      >
        <Flag className="h-4 w-4" />
        <span>Report a scam</span>
      </button>
    </main>
  );
}
