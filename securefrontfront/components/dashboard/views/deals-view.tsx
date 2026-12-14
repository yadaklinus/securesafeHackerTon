import { AlertCircle, Lock, PackageSearch, Plus, RefreshCw } from "lucide-react";
import { formatNaira } from "@/lib/format";
import type { Deal, DealsFilter } from "../types";
import { DealDetail } from "../deal-detail";
import { DealRow, SectionHeading } from "../deal-row";

const FILTERS: DealsFilter[] = ["All", "Buying", "Selling"];

interface DealsViewProps {
  deals: Deal[];
  finishedDeals: Deal[];
  waitingOnYouDeals: Deal[];
  filteredDeals: Deal[];
  filter: DealsFilter;
  onFilterChange: (filter: DealsFilter) => void;
  heldTotal: number;
  isRefreshing: boolean;
  onRefresh: () => void;
  loadError: string;
  activeDeal: Deal | null;
  busyKey: string;
  onSelectDeal: (id: string) => void;
  onDispatch: (deal: Deal) => void;
  onRelease: (deal: Deal) => void;
  onOpenDispute: (deal: Deal) => void;
  onAddEvidence: () => void;
  onNewDeal: () => void;
  onClearFilter: () => void;
}

export function DealsView(props: DealsViewProps) {
  const {
    deals,
    finishedDeals,
    waitingOnYouDeals,
    filteredDeals,
    filter,
    onFilterChange,
    heldTotal,
    isRefreshing,
    onRefresh,
    loadError,
    activeDeal,
    busyKey,
    onSelectDeal,
    onDispatch,
    onRelease,
    onOpenDispute,
    onAddEvidence,
    onNewDeal,
    onClearFilter,
  } = props;

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-5 pb-28 pt-6 md:px-8 md:pb-12 md:pt-8">
      <header className="mb-7 animate-rise">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[28px] font-bold leading-tight tracking-[-0.02em] text-fg">Deals</h1>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            aria-label="Refresh deals"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border border-edge bg-surface-2 text-fg-muted transition hover:text-fg active:scale-95 disabled:cursor-wait disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`} />
          </button>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <Lock className="h-6 w-6 shrink-0 text-accent stroke-[2.2]" aria-hidden="true" />
          <div className="text-[36px] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-fg">
            {formatNaira(heldTotal)}
          </div>
        </div>
        <p className="mt-1.5 pl-9 text-[13px] text-fg-muted">
          held safely across {deals.length} active {deals.length === 1 ? "deal" : "deals"}
        </p>
      </header>

      {loadError && (
        <div
          role="alert"
          className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/40 bg-danger/10 p-3.5 text-[13px] text-fg"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-danger" />
            {loadError}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            className="cursor-pointer rounded-lg border border-edge px-3 py-1.5 text-[12px] font-semibold text-fg transition hover:bg-surface-2"
          >
            Try again
          </button>
        </div>
      )}

      {/* Desktop: left feed + sticky right inspector. Mobile: feed only. */}
      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
        <div className="lg:col-span-7">
          {waitingOnYouDeals.length > 0 && (
            <section aria-labelledby="waiting-section" className="mb-6">
              <SectionHeading id="waiting-section">Waiting on you</SectionHeading>
              <div className="divide-y divide-edge-soft border-b border-edge-soft">
                {waitingOnYouDeals.map((deal) => (
                  <DealRow
                    key={`wait-${deal.id}`}
                    deal={deal}
                    actionText={deal.waitingActionText ?? undefined}
                    inspected={activeDeal?.id === deal.id}
                    onSelect={onSelectDeal}
                  />
                ))}
              </div>
            </section>
          )}

          <div className="my-5">
            <div
              role="tablist"
              aria-label="Filter deals"
              className="grid w-full grid-cols-3 gap-1 rounded-xl bg-field-soft p-1"
            >
              {FILTERS.map((tab) => {
                const selected = filter === tab;
                return (
                  <button
                    key={tab}
                    role="tab"
                    type="button"
                    aria-selected={selected}
                    onClick={() => onFilterChange(tab)}
                    className={`cursor-pointer rounded-[9px] py-2.5 text-[13px] transition active:scale-[0.98] ${
                      selected
                        ? "bg-accent font-bold text-accent-ink"
                        : "font-medium text-fg-muted hover:text-fg"
                    }`}
                  >
                    {tab}
                  </button>
                );
              })}
            </div>
          </div>

          <section aria-labelledby="active-section" className="mt-6">
            <SectionHeading id="active-section">Active</SectionHeading>
            {filteredDeals.length === 0 ? (
              <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-edge px-5 py-8">
                <PackageSearch className="h-6 w-6 text-fg-faint" aria-hidden="true" />
                <p className="text-[14px] leading-snug text-fg-muted">
                  No {filter === "All" ? "" : `${filter.toLowerCase()} `}deals here yet.
                  {filter !== "All" ? " Try another filter," : ""} or start a new escrow deal.
                </p>
                <div className="flex gap-2">
                  {filter !== "All" && (
                    <button
                      type="button"
                      onClick={onClearFilter}
                      className="cursor-pointer rounded-lg border border-edge px-3.5 py-2 text-[13px] font-semibold text-fg transition hover:bg-surface-2 active:scale-[0.98]"
                    >
                      Show all deals
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onNewDeal}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-[13px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.98]"
                  >
                    <Plus className="h-4 w-4 stroke-[2.5]" />
                    New deal
                  </button>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-edge-soft border-b border-edge-soft">
                {filteredDeals.map((deal) => (
                  <DealRow
                    key={deal.id}
                    deal={deal}
                    inspected={activeDeal?.id === deal.id}
                    onSelect={onSelectDeal}
                  />
                ))}
              </div>
            )}
          </section>

          <section aria-labelledby="finished-section" className="mt-6">
            <SectionHeading id="finished-section">Finished</SectionHeading>
            {finishedDeals.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-edge px-5 py-6 text-[14px] text-fg-faint">
                Finished deals show here once a seller is paid, refunded, or a deal closes.
              </p>
            ) : (
              <div className="divide-y divide-edge-soft">
                {finishedDeals.map((deal) => (
                  <DealRow
                    key={deal.id}
                    deal={deal}
                    inspected={activeDeal?.id === deal.id}
                    onSelect={onSelectDeal}
                    subtitle={
                      deal.role === "buying"
                        ? `Bought from ${deal.counterparty}`
                        : `Sold to ${deal.counterparty}`
                    }
                  />
                ))}
              </div>
            )}
          </section>
        </div>

        <aside
          aria-label="Deal inspector"
          className="scroll-slim sticky top-8 hidden max-h-[calc(100dvh-4rem)] overflow-y-auto rounded-2xl border border-edge bg-surface p-6 shadow-[0_16px_48px_rgba(0,0,0,0.35)] lg:col-span-5 lg:block"
        >
          <div className="mb-4 flex items-center justify-between">
            <span className="text-[16px] font-bold text-fg">Deal</span>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-fg-faint">Inspector</span>
          </div>
          {activeDeal ? (
            <DealDetail
              deal={activeDeal}
              busyKey={busyKey}
              onDispatch={onDispatch}
              onRelease={onRelease}
              onOpenDispute={onOpenDispute}
              onAddEvidence={onAddEvidence}
            />
          ) : (
            <p className="py-8 text-[14px] text-fg-faint">Select a deal to inspect it here.</p>
          )}
        </aside>
      </div>
    </main>
  );
}
