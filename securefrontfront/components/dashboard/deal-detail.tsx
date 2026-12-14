"use client";

import { useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  Landmark,
  Loader2,
  Paperclip,
  ShieldAlert,
  ShieldCheck,
  Truck,
  X,
} from "lucide-react";
import { formatNaira } from "@/lib/format";
import type { Deal, TimelineStep } from "./types";
import { EvidenceArtwork, PersonAvatar, ProductArtwork } from "./artwork";
import { StatusBadge } from "./deal-row";

function Timeline({ steps }: { steps: TimelineStep[] }) {
  return (
    <div className="mt-7">
      <div className="mb-4 text-[11px] font-semibold uppercase tracking-[0.09em] text-fg-faint">Progress</div>
      <ol className="space-y-0">
        {steps.map((step, idx) => {
          const isLast = idx === steps.length - 1;
          const isDone = step.state === "done";
          const isDisputedStep = step.state === "disputed";
          return (
            <li key={step.title} className="relative flex items-start gap-3.5 pb-6 last:pb-0">
              {!isLast && (
                <span
                  aria-hidden="true"
                  className={`absolute bottom-0 left-[11px] top-6 w-[2px] ${isDone ? "bg-accent" : "bg-surface-3"}`}
                />
              )}
              {isDisputedStep ? (
                <span className="z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-danger text-base">
                  <X className="h-3.5 w-3.5 stroke-[2.8]" />
                </span>
              ) : isDone ? (
                <span className="z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink">
                  <Check className="h-3.5 w-3.5 stroke-[3]" />
                </span>
              ) : (
                <span className="z-10 h-6 w-6 shrink-0 rounded-full border-2 border-surface-3 bg-base" />
              )}
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span
                    className={`text-[15px] font-semibold leading-snug ${
                      isDone || isDisputedStep ? "text-fg" : "text-fg-faint"
                    }`}
                  >
                    {step.title}
                  </span>
                  {step.time && <span className="shrink-0 text-[12px] text-fg-faint">{step.time}</span>}
                </div>
                <p
                  className={`mt-0.5 text-[13px] leading-snug ${
                    step.subtitleEmerald ? "font-medium text-accent" : "text-fg-faint"
                  }`}
                >
                  {step.subtitle}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function FeeBreakdown({ deal }: { deal: Deal }) {
  const sellerGets = deal.amount + deal.deliveryFee;
  return (
    <div className="mt-5">
      <dl className="grid grid-cols-2 gap-3 rounded-2xl border border-edge bg-surface-2 p-4 sm:grid-cols-4">
        <div>
          <dt className="text-[12px] text-fg-faint">Item</dt>
          <dd className="mt-1 text-[15px] font-bold tabular-nums text-fg">{formatNaira(deal.amount)}</dd>
        </div>
        <div>
          <dt className="text-[12px] text-fg-faint">Delivery</dt>
          <dd className="mt-1 text-[15px] font-bold tabular-nums text-fg">{formatNaira(deal.deliveryFee)}</dd>
        </div>
        <div>
          <dt className="text-[12px] text-fg-faint">Escrow fee</dt>
          <dd className="mt-1 text-[15px] font-bold tabular-nums text-fg">{formatNaira(deal.platformFee)}</dd>
        </div>
        <div>
          <dt className="text-[12px] text-fg-faint">Buyer pays</dt>
          <dd className="mt-1 text-[15px] font-bold tabular-nums text-accent">
            {formatNaira(deal.totalAmount)}
          </dd>
        </div>
      </dl>
      <p className="mt-2 text-[12px] text-fg-faint">
        Seller receives <span className="font-semibold text-fg-muted">{formatNaira(sellerGets)}</span> after
        delivery is confirmed.
      </p>
    </div>
  );
}

function CopyButton({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-edge bg-surface-2 px-2.5 py-1 text-[11px] font-semibold text-fg-muted transition hover:border-accent/40 hover:text-fg active:scale-[0.97]"
      aria-label={`Copy ${label}`}
    >
      {copied ? <Check className="h-3 w-3 text-accent" /> : <Copy className="h-3 w-3" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function FundingPanel({ deal }: { deal: Deal }) {
  const remaining = Math.max(deal.totalAmount - deal.amountFunded, 0);

  if (deal.role === "selling") {
    return (
      <div className="mt-5 rounded-2xl border border-edge bg-surface-2 p-4 text-[13px] leading-relaxed text-fg-muted">
        Waiting for the buyer to pay into the escrow account. We&apos;ll notify you on WhatsApp as soon as
        payment is verified and it is safe to ship.
      </div>
    );
  }

  if (!deal.virtualAccountNo) {
    return (
      <div className="mt-5 rounded-2xl border border-edge bg-surface-2 p-4 text-[13px] leading-relaxed text-fg-muted">
        {deal.backendStatus === "INITIATED"
          ? "Waiting for the seller to confirm the price on WhatsApp. Once they accept, your single-use payment account appears here."
          : "Your single-use payment account is being prepared. Refresh in a moment."}
      </div>
    );
  }

  return (
    <div className="mt-5 rounded-2xl border border-accent/30 bg-accent/[0.07] p-4">
      <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-accent">
        <Landmark className="h-4 w-4" />
        Single-use payment account
      </div>

      <dl className="mt-3 space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-[12px] text-fg-faint">Bank</dt>
          <dd className="text-[14px] font-semibold text-fg">{deal.virtualBankName || "Payment partner"}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-[12px] text-fg-faint">Account number</dt>
          <dd className="flex items-center gap-2">
            <span className="font-mono text-[15px] font-bold tracking-wide text-fg">{deal.virtualAccountNo}</span>
            <CopyButton label="account number" value={deal.virtualAccountNo} />
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-[12px] text-fg-faint">{deal.amountFunded > 0 ? "Remaining to pay" : "Amount to pay"}</dt>
          <dd className="flex items-center gap-2">
            <span className="text-[15px] font-bold tabular-nums text-accent">{formatNaira(remaining)}</span>
            <CopyButton label="amount" value={String(remaining)} />
          </dd>
        </div>
        {deal.amountFunded > 0 && (
          <div className="flex items-center justify-between gap-3">
            <dt className="text-[12px] text-fg-faint">Part payment received</dt>
            <dd className="text-[13px] font-semibold tabular-nums text-fg">{formatNaira(deal.amountFunded)}</dd>
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <dt className="text-[12px] text-fg-faint">Order reference</dt>
          <dd className="font-mono text-[13px] font-semibold text-fg">{deal.orderTag}</dd>
        </div>
      </dl>

      <p className="mt-3 border-t border-accent/15 pt-3 text-[12px] leading-relaxed text-fg-muted">
        Transfer from any Nigerian bank app or USSD using {deal.orderTag} as the narration. Funds are held by
        the payment processor and released only after you confirm delivery with your PIN.
      </p>
      {deal.fundingExpiresAt && (
        <p className="mt-1.5 text-[12px] text-fg-faint">
          Account expires{" "}
          {new Date(deal.fundingExpiresAt).toLocaleString("en-NG", {
            dateStyle: "medium",
            timeStyle: "short",
          })}
          .
        </p>
      )}
    </div>
  );
}

function DisputeThread({ deal }: { deal: Deal }) {
  return (
    <div className="mt-8 border-t border-edge-soft pt-6">
      <div className="text-[11px] font-semibold uppercase tracking-[0.09em] text-fg-faint">Dispute</div>
      <p className="mt-2.5 text-[14px] leading-relaxed text-fg">{deal.disputeSummary}</p>
      <div className="mt-4 divide-y divide-edge-soft border-t border-edge-soft">
        {(deal.evidence ?? []).map((item) => (
          <div key={item.id} className="flex items-start gap-3.5 py-4">
            <EvidenceArtwork type={item.photoType} />
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-medium text-fg-faint">{item.author}</div>
              <p className="mt-1 text-[14px] leading-snug text-fg">{item.text}</p>
            </div>
          </div>
        ))}
        {(deal.evidence ?? []).length === 0 && (
          <p className="py-3 text-[13px] text-fg-faint">
            No written evidence has been added yet. Add a note describing what you received.
          </p>
        )}
      </div>
    </div>
  );
}

type PrimaryAction =
  | { kind: "release" }
  | { kind: "dispatch" }
  | { kind: "evidence" }
  | { kind: "none" };

function primaryActionFor(deal: Deal): PrimaryAction {
  if (deal.canRelease) return { kind: "release" };
  if (deal.canDispatch) return { kind: "dispatch" };
  if (deal.isDisputed && deal.canAddEvidence) return { kind: "evidence" };
  return { kind: "none" };
}

interface DealDetailProps {
  deal: Deal;
  /** Mobile renders actions in a sticky bottom bar instead of inline. */
  isMobileFullscreen?: boolean;
  busyKey: string;
  onDispatch: (deal: Deal) => void;
  onRelease: (deal: Deal) => void;
  onOpenDispute: (deal: Deal) => void;
  onAddEvidence: () => void;
}

/**
 * Deal detail used by both the mobile full-screen view and the desktop
 * sticky inspector panel. Only the placement of the evidence CTA differs.
 */
export function DealDetail({
  deal,
  isMobileFullscreen = false,
  busyKey,
  onDispatch,
  onRelease,
  onOpenDispute,
  onAddEvidence,
}: DealDetailProps) {
  const counterpartySubtitle =
    deal.role === "buying" ? `You buy from ${deal.counterparty}` : `You sell to ${deal.counterparty}`;
  const action = primaryActionFor(deal);
  const isBusy = Boolean(busyKey);
  const isDispatching = busyKey === `dispatch:${deal.id}`;
  const isReleasing = busyKey === `release:${deal.id}`;
  const isAwaitingFunding =
    deal.backendStatus === "PENDING_FUNDING" || deal.backendStatus === "PARTIALLY_FUNDED";

  const statusNote =
    deal.backendStatus === "INITIATED"
      ? deal.role === "buying"
        ? "Waiting for the seller to confirm the price on WhatsApp."
        : "Reply accept (or PRICE <amount>) to the order request in WhatsApp to confirm this sale."
      : deal.backendStatus === "SETTLED_LOCKED" && deal.role === "buying"
        ? "Funds are locked. Waiting for the seller to ship — you'll be notified on WhatsApp."
        : deal.backendStatus === "DISPATCHED" && deal.role === "selling"
          ? "In transit. Waiting for the buyer to confirm delivery with their release PIN."
          : deal.backendStatus === "RELEASED"
            ? "This deal is complete. The seller has been paid."
            : deal.backendStatus === "REFUNDED"
              ? "This deal was refunded to the buyer."
              : deal.backendStatus === "CANCELLED"
                ? "This deal was cancelled."
                : deal.backendStatus === "EXPIRED"
                  ? "This deal expired before it was funded."
                  : "";

  return (
    <div className={isMobileFullscreen ? "pb-28" : ""}>
      <ProductArtwork type={deal.thumbnail} variant="hero" />

      <div className="mt-5 flex items-start justify-between gap-3">
        <h2 className="text-[24px] font-bold leading-tight tracking-[-0.02em] text-fg">{deal.title}</h2>
        <span className="mt-1 shrink-0 font-mono text-[12px] font-semibold text-fg-faint">{deal.orderTag}</span>
      </div>

      <div className="mt-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <PersonAvatar person={deal.counterparty} size="sm" />
          <span className="truncate text-[14px] text-fg-muted">{counterpartySubtitle}</span>
        </div>
        <StatusBadge deal={deal} />
      </div>

      <FeeBreakdown deal={deal} />

      <div className="mt-4 flex items-center gap-2.5 text-[13px] text-fg">
        <ShieldCheck className="h-[18px] w-[18px] shrink-0 text-accent" />
        <span>Protected by escrow · {deal.counterpartyPhone}</span>
      </div>

      {isAwaitingFunding && <FundingPanel deal={deal} />}

      {statusNote && (
        <p className="mt-4 rounded-xl border border-edge-soft bg-field-soft px-3.5 py-3 text-[13px] leading-relaxed text-fg-muted">
          {statusNote}
        </p>
      )}

      <Timeline steps={deal.timeline} />

      {deal.isDisputed && <DisputeThread deal={deal} />}

      <div className="mt-6 space-y-2.5">
        {action.kind === "release" && (
          <button
            type="button"
            onClick={() => onRelease(deal)}
            disabled={isBusy}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3.5 text-[14px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.99] disabled:cursor-wait disabled:opacity-70"
          >
            {isReleasing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <KeyRound className="h-4 w-4" />
            )}
            <span>{isReleasing ? "Releasing funds…" : "Confirm delivery with PIN"}</span>
          </button>
        )}

        {action.kind === "dispatch" && (
          <button
            type="button"
            onClick={() => onDispatch(deal)}
            disabled={isBusy}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3.5 text-[14px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.99] disabled:cursor-wait disabled:opacity-70"
          >
            {isDispatching ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Truck className="h-4 w-4" />
            )}
            <span>{isDispatching ? "Marking shipped…" : "Mark as shipped & generate rider code"}</span>
          </button>
        )}

        {action.kind === "evidence" && !isMobileFullscreen && (
          <button
            type="button"
            onClick={onAddEvidence}
            disabled={isBusy}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-edge-soft px-4 py-3.5 text-[14px] font-semibold text-fg transition hover:bg-surface-3 active:scale-[0.99] disabled:cursor-wait disabled:opacity-70"
          >
            <Paperclip className="h-4 w-4" />
            <span>Add evidence</span>
          </button>
        )}

        {deal.canDispute && (
          <button
            type="button"
            onClick={() => onOpenDispute(deal)}
            disabled={isBusy}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-edge-soft px-4 py-3 text-[13px] font-semibold text-danger transition hover:bg-surface-3 active:scale-[0.99] disabled:cursor-wait disabled:opacity-70"
          >
            <ShieldAlert className="h-4 w-4" />
            <span>Report an issue / Open dispute</span>
          </button>
        )}
      </div>
    </div>
  );
}
