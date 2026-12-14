import { formatNaira } from "@/lib/format";
import type { Deal } from "./types";
import { ProductArtwork } from "./artwork";

export function StatusBadge({ deal }: { deal: Deal }) {
  if (deal.isDisputed) {
    return (
      <span className="mt-1 rounded-md bg-danger px-2.5 py-[3px] text-[11px] font-semibold leading-none text-white">
        Disputed
      </span>
    );
  }
  if (deal.status === "Released") {
    return (
      <span className="mt-1 rounded-md bg-accent/15 px-2.5 py-[3px] text-[11px] font-semibold leading-none text-accent">
        Released
      </span>
    );
  }
  return (
    <span className="mt-1 rounded-md bg-surface-3 px-2.5 py-[3px] text-[11px] font-medium leading-none text-fg-muted">
      {deal.status}
    </span>
  );
}

interface DealRowProps {
  deal: Deal;
  /** Secondary line (defaults to the buying/selling subtitle). */
  subtitle?: string;
  /** Green action line used in the "Waiting on you" section. */
  actionText?: string;
  inspected?: boolean;
  onSelect?: (id: string) => void;
}

export function DealRow({ deal, subtitle, actionText, inspected, onSelect }: DealRowProps) {
  const line =
    subtitle ??
    (deal.role === "buying" ? `Buying from ${deal.counterparty}` : `Selling to ${deal.counterparty}`);

  const content = (
    <>
      <ProductArtwork type={deal.thumbnail} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-semibold leading-snug text-fg">{deal.title}</div>
        {actionText ? (
          <div className="mt-0.5 truncate text-[13px] font-medium leading-snug text-accent">{actionText}</div>
        ) : (
          <div className="mt-0.5 truncate text-[13px] leading-snug text-fg-muted">{line}</div>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end">
        <span className="text-[14px] font-bold leading-snug tabular-nums text-fg">{formatNaira(deal.amount)}</span>
        <StatusBadge deal={deal} />
      </div>
    </>
  );

  const className = `flex w-full items-center justify-between gap-3 rounded-xl px-1.5 py-3.5 -mx-1.5 text-left transition hover:bg-surface active:scale-[0.995] ${
    inspected ? "lg:bg-surface-2" : ""
  }`;

  if (!onSelect) {
    return <div className="flex items-center justify-between gap-3 py-3.5">{content}</div>;
  }

  return (
    <button
      type="button"
      onClick={() => onSelect(deal.id)}
      aria-current={inspected || undefined}
      aria-label={`${deal.title}, ${line}, ${formatNaira(deal.amount)}, ${deal.isDisputed ? "Disputed" : deal.status}`}
      className={`${className} cursor-pointer`}
    >
      {content}
    </button>
  );
}

export function SectionHeading({ id, children }: { id: string; children: string }) {
  return (
    <h2
      id={id}
      className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.09em] text-fg-faint"
    >
      {children}
    </h2>
  );
}
