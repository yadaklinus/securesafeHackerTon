"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock3,
  Copy,
  MapPin,
  Package,
  RefreshCw,
  ShieldCheck,
  Truck,
  Wallet,
} from "lucide-react";

const POLL_INTERVAL_MS = 8_000;

interface BoardOrder {
  id: string;
  orderTag: string;
  reference: string;
  itemTitle: string;
  buyerPhone: string;
  itemAmount: string | number;
  platformFee: string | number;
  status: string;
  autoReleaseAt: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  riderArrivedAt: string | null;
  settledAt: string | null;
  releasedAt: string | null;
  payoutStatus?: string | null;
  payoutReceiptNumber?: string | null;
  payoutCompletedAt?: string | null;
}

interface BoardData {
  vendor: {
    businessName: string | null;
    vendorCode: string;
    username: string;
    trustScore: string | number;
    waMeLink: string;
  };
  columns: {
    paidReadyToPack: BoardOrder[];
    dispatched: BoardOrder[];
    payoutPending?: BoardOrder[];
    settled: BoardOrder[];
  };
}

interface BoardResponse {
  status: string;
  message?: string;
  data?: BoardData;
}

interface DispatchNotice {
  orderTag: string;
  riderDeliveryCode: string;
  windowHours: number;
  autoReleaseAt: string | null;
}

function formatNgn(value: string | number | null | undefined): string {
  const amount = Number(value ?? 0);
  return `₦${(Number.isFinite(amount) ? amount : 0).toLocaleString("en-NG")}`;
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function messageFrom(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "Something went wrong. Please try again.";
}

export function VendorBoard({ token }: { token: string }) {
  const [board, setBoard] = useState<BoardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<DispatchNotice | null>(null);
  const [actingOn, setActingOn] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const mountedRef = useRef(true);

  const loadBoard = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!options?.silent) setRefreshing(true);
      try {
        const response = await fetch(
          `/api/backend/vendor/board/${encodeURIComponent(token)}`,
          { cache: "no-store", headers: { accept: "application/json" } },
        );
        const payload = (await response.json().catch(() => null)) as BoardResponse | null;

        if (!response.ok || payload?.status !== "OK" || !payload.data) {
          throw new Error(payload?.message || "This order board link is invalid or has expired.");
        }
        if (!mountedRef.current) return;
        setBoard(payload.data);
        setError(null);
      } catch (loadError) {
        if (!mountedRef.current) return;
        // Background polling failures keep the last good snapshot on screen.
        if (!options?.silent) setError(messageFrom(loadError));
      } finally {
        if (!mountedRef.current) return;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [token],
  );

  useEffect(() => {
    mountedRef.current = true;
    // Defer the first fetch out of the effect body so it cannot cascade a render.
    const initialLoad = window.setTimeout(() => void loadBoard(), 0);

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadBoard({ silent: true });
    }, POLL_INTERVAL_MS);

    const onVisibility = () => {
      if (document.visibilityState === "visible") void loadBoard({ silent: true });
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      mountedRef.current = false;
      window.clearTimeout(initialLoad);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loadBoard]);

  const updateOrder = useCallback(
    async (order: BoardOrder, action: "dispatch" | "arrived") => {
      setActingOn(`${action}:${order.reference}`);
      setError(null);
      try {
        const response = await fetch(
          `/api/backend/vendor/board/${encodeURIComponent(token)}/orders/${encodeURIComponent(order.reference)}/${action}`,
          { method: "POST", headers: { accept: "application/json" } },
        );
        const payload = (await response.json().catch(() => null)) as
          | {
              status?: string;
              message?: string;
              data?: {
                riderDeliveryCode?: string;
                windowHours?: number;
                deal?: { autoReleaseAt?: string | null };
              };
            }
          | null;

        if (!response.ok || payload?.status !== "OK") {
          throw new Error(payload?.message || "The order could not be updated.");
        }

        if (action === "dispatch" && payload.data?.riderDeliveryCode) {
          setNotice({
            orderTag: order.orderTag,
            riderDeliveryCode: payload.data.riderDeliveryCode,
            windowHours: Number(payload.data.windowHours || 48),
            autoReleaseAt: payload.data.deal?.autoReleaseAt ?? null,
          });
          setCopiedCode(false);
        }

        await loadBoard({ silent: true });
      } catch (updateError) {
        if (mountedRef.current) setError(messageFrom(updateError));
      } finally {
        if (mountedRef.current) setActingOn(null);
      }
    },
    [loadBoard, token],
  );

  const copyRiderCode = async () => {
    if (!notice) return;
    try {
      await navigator.clipboard.writeText(notice.riderDeliveryCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      setCopiedCode(false);
    }
  };

  if (loading) {
    return (
      <main className="mx-auto flex w-full max-w-6xl flex-1 items-center justify-center px-5 py-20">
        <div className="flex items-center gap-3 text-[14px] text-fg-muted" role="status">
          <RefreshCw className="h-4 w-4 animate-spin text-accent" />
          Loading your order board…
        </div>
      </main>
    );
  }

  if (!board) {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center px-5 py-20 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-danger/30 bg-danger/10">
          <AlertTriangle className="h-6 w-6 text-danger" />
        </span>
        <h1 className="mt-5 text-[24px] font-bold tracking-tight">Order board unavailable</h1>
        <p className="mt-2 max-w-[42ch] text-[14px] leading-relaxed text-fg-muted">
          {error || "This link is invalid or has expired."} Ask SecureShip on WhatsApp to resend
          your vendor board link.
        </p>
        <button
          type="button"
          onClick={() => void loadBoard()}
          className="mt-6 inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-[14px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.98]"
        >
          <RefreshCw className="h-4 w-4" />
          Try again
        </button>
      </main>
    );
  }

  const { vendor, columns } = board;
  const payoutPending = columns.payoutPending ?? [];
  const totalOrders =
    columns.paidReadyToPack.length +
    columns.dispatched.length +
    payoutPending.length +
    columns.settled.length;

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-16 pt-5 sm:px-6 sm:pt-8">
      <header className="rounded-2xl border border-edge bg-surface p-5 shadow-pop sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/15">
              <ShieldCheck className="h-5 w-5 text-accent" strokeWidth={2.2} />
            </span>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-accent">
                SecureShip · 1-Tap Order Board
              </p>
              <h1 className="mt-1 text-[22px] font-bold tracking-tight sm:text-[26px]">
                {vendor.businessName || vendor.vendorCode}
              </h1>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-fg-muted">
                <span>@{vendor.username}</span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-accent">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {Number(vendor.trustScore).toFixed(0)}% trust score
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <Clock3 className="h-3.5 w-3.5" />
                  Live, refreshes every {POLL_INTERVAL_MS / 1000}s
                </span>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadBoard()}
              disabled={refreshing}
              className="inline-flex items-center gap-2 rounded-xl border border-edge bg-surface-2 px-3.5 py-2.5 text-[13px] font-semibold text-fg-muted transition hover:bg-surface-3 hover:text-fg disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <a
              href={vendor.waMeLink}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-3.5 py-2.5 text-[13px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.98]"
            >
              WhatsApp
              <ArrowUpRight className="h-4 w-4" />
            </a>
          </div>
        </div>

        <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-edge-soft bg-edge-soft sm:grid-cols-4">
          <div className="bg-surface-2 p-3.5">
            <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-faint">
              <Wallet className="h-3.5 w-3.5 text-accent" />
              Paid
            </dt>
            <dd className="mt-1 text-[22px] font-bold tabular-nums">
              {columns.paidReadyToPack.length}
            </dd>
          </div>
          <div className="bg-surface-2 p-3.5">
            <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-faint">
              <Truck className="h-3.5 w-3.5 text-accent" />
              Out
            </dt>
            <dd className="mt-1 text-[22px] font-bold tabular-nums">
              {columns.dispatched.length}
            </dd>
          </div>
          <div className="bg-surface-2 p-3.5">
            <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-faint">
              <Clock3 className="h-3.5 w-3.5 text-accent" />
              Payout
            </dt>
            <dd className="mt-1 text-[22px] font-bold tabular-nums">{payoutPending.length}</dd>
          </div>
          <div className="bg-surface-2 p-3.5">
            <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-faint">
              <CheckCircle2 className="h-3.5 w-3.5 text-accent" />
              Settled
            </dt>
            <dd className="mt-1 text-[22px] font-bold tabular-nums">{columns.settled.length}</dd>
          </div>
        </dl>
      </header>

      {notice ? (
        <section
          aria-live="polite"
          className="mt-4 rounded-2xl border border-accent/35 bg-accent/10 p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="flex items-center gap-2 text-[12px] font-bold uppercase tracking-[0.12em] text-accent">
                <Truck className="h-4 w-4" />
                {notice.orderTag} dispatched
              </p>
              <h2 className="mt-1.5 text-[16px] font-bold">
                Give this rider handover code to your rider
              </h2>
              <p className="mt-1 max-w-[52ch] text-[13px] leading-relaxed text-fg-muted">
                The rider enters it on delivery. The buyer then inspects the item and releases
                payment with their private PIN.
              </p>
              {notice.autoReleaseAt ? (
                <p className="mt-2 text-[12.5px] text-fg-faint">
                  Buyer inspection window ends {formatDateTime(notice.autoReleaseAt)}.
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-xl border border-accent/35 bg-base px-4 py-2.5 font-mono text-[26px] font-bold tracking-[0.18em] text-accent">
                {notice.riderDeliveryCode}
              </span>
              <button
                type="button"
                onClick={() => void copyRiderCode()}
                className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-accent/35 bg-base text-accent transition hover:bg-accent/10"
                aria-label="Copy rider handover code"
              >
                {copiedCode ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="mt-4 flex items-start justify-between gap-3 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-[13px] text-fg"
        >
          <span className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="shrink-0 text-[12px] font-semibold text-fg-muted underline-offset-2 hover:underline"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-4">
        <section className="rounded-2xl border border-edge bg-surface p-4" aria-labelledby="paid-column">
          <div className="mb-3 flex items-center justify-between border-b border-edge-soft pb-3">
            <h2 id="paid-column" className="flex items-center gap-2 text-[13px] font-bold">
              <Wallet className="h-4 w-4 text-accent" />
              Paid — ready to pack
            </h2>
            <span className="rounded-full border border-edge bg-surface-2 px-2 py-0.5 text-[11px] font-bold tabular-nums text-fg-muted">
              {columns.paidReadyToPack.length}
            </span>
          </div>
          <div className="space-y-3">
            {columns.paidReadyToPack.length ? (
              columns.paidReadyToPack.map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  action="dispatch"
                  busy={actingOn === `dispatch:${order.reference}`}
                  onAction={() => void updateOrder(order, "dispatch")}
                />
              ))
            ) : (
              <EmptyColumn text="No paid orders waiting to be packed." />
            )}
          </div>
        </section>

        <section
          className="rounded-2xl border border-edge bg-surface p-4"
          aria-labelledby="dispatched-column"
        >
          <div className="mb-3 flex items-center justify-between border-b border-edge-soft pb-3">
            <h2 id="dispatched-column" className="flex items-center gap-2 text-[13px] font-bold">
              <Truck className="h-4 w-4 text-accent" />
              Out for delivery
            </h2>
            <span className="rounded-full border border-edge bg-surface-2 px-2 py-0.5 text-[11px] font-bold tabular-nums text-fg-muted">
              {columns.dispatched.length}
            </span>
          </div>
          <div className="space-y-3">
            {columns.dispatched.length ? (
              columns.dispatched.map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  action="arrived"
                  busy={actingOn === `arrived:${order.reference}`}
                  onAction={() => void updateOrder(order, "arrived")}
                />
              ))
            ) : (
              <EmptyColumn text="Nothing is out for delivery right now." />
            )}
          </div>
        </section>

        <section
          className="rounded-2xl border border-edge bg-surface p-4"
          aria-labelledby="payout-column"
        >
          <div className="mb-3 flex items-center justify-between border-b border-edge-soft pb-3">
            <h2 id="payout-column" className="flex items-center gap-2 text-[13px] font-bold">
              <Clock3 className="h-4 w-4 text-accent" />
              Payout processing
            </h2>
            <span className="rounded-full border border-edge bg-surface-2 px-2 py-0.5 text-[11px] font-bold tabular-nums text-fg-muted">
              {payoutPending.length}
            </span>
          </div>
          <div className="space-y-3">
            {payoutPending.length ? (
              payoutPending.map((order) => (
                <OrderCard key={order.id} order={order} action="none" busy={false} />
              ))
            ) : (
              <EmptyColumn text="Payouts waiting for bank confirmation appear here." />
            )}
          </div>
        </section>

        <section
          className="rounded-2xl border border-edge bg-surface p-4"
          aria-labelledby="settled-column"
        >
          <div className="mb-3 flex items-center justify-between border-b border-edge-soft pb-3">
            <h2 id="settled-column" className="flex items-center gap-2 text-[13px] font-bold">
              <CheckCircle2 className="h-4 w-4 text-accent" />
              Settled / released
            </h2>
            <span className="rounded-full border border-edge bg-surface-2 px-2 py-0.5 text-[11px] font-bold tabular-nums text-fg-muted">
              {columns.settled.length}
            </span>
          </div>
          <div className="space-y-3">
            {columns.settled.length ? (
              columns.settled.map((order) => (
                <OrderCard key={order.id} order={order} action="none" busy={false} />
              ))
            ) : (
              <EmptyColumn text="Released orders will appear here." />
            )}
          </div>
        </section>
      </div>

      <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-edge-soft pt-4 text-[12px] text-fg-faint">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-accent" />
          Buyer money stays with the licensed processor until PIN release.
        </span>
        <span>
          {totalOrders} order{totalOrders === 1 ? "" : "s"} on this board
        </span>
      </footer>
    </main>
  );
}

function EmptyColumn({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-edge-soft px-4 py-8 text-center text-[12.5px] text-fg-faint">
      {text}
    </div>
  );
}

function OrderCard({
  order,
  action,
  busy,
  onAction,
}: {
  order: BoardOrder;
  action: "dispatch" | "arrived" | "none";
  busy: boolean;
  onAction?: () => void;
}) {
  const deadline = order.autoReleaseAt ? formatDateTime(order.autoReleaseAt) : null;

  return (
    <article className="rounded-xl border border-edge-soft bg-surface-2 p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[13.5px] font-bold text-accent">{order.orderTag}</p>
          <h3 className="mt-0.5 text-[13.5px] font-semibold leading-snug">{order.itemTitle}</h3>
        </div>
        <span className="shrink-0 text-[14px] font-bold tabular-nums">
          {formatNgn(order.itemAmount)}
        </span>
      </div>

      <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-fg-muted">
        <span className="inline-flex items-center gap-1">
          <Package className="h-3.5 w-3.5" />
          Buyer: {order.buyerPhone}
        </span>
        {deadline && order.status !== "RELEASED" && order.status !== "RELEASE_PENDING" ? (
          <span className="inline-flex items-center gap-1 text-fg-faint">
            <Clock3 className="h-3.5 w-3.5" />
            Auto-release {deadline}
          </span>
        ) : null}
      </p>

      {action === "dispatch" ? (
        <button
          type="button"
          onClick={onAction}
          disabled={busy}
          className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 py-2.5 text-[13px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Truck className="h-4 w-4" />
          {busy ? "Updating…" : "Mark dispatched & get rider code"}
        </button>
      ) : null}

      {action === "arrived" ? (
        <button
          type="button"
          onClick={onAction}
          disabled={busy || Boolean(order.riderArrivedAt)}
          className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-edge bg-surface-3 px-3 py-2.5 text-[13px] font-semibold text-fg transition hover:bg-field disabled:cursor-not-allowed disabled:opacity-60"
        >
          {order.riderArrivedAt ? (
            <>
              <CheckCircle2 className="h-4 w-4 text-accent" />
              Rider arrival logged
            </>
          ) : (
            <>
              <MapPin className="h-4 w-4 text-accent" />
              {busy ? "Logging arrival…" : "Log rider arrived"}
            </>
          )}
        </button>
      ) : null}

      {action === "none" ? (
        <p className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-accent/25 bg-accent/10 px-2.5 py-1.5 text-[12px] font-semibold text-accent">
          <CheckCircle2 className="h-3.5 w-3.5" />
          {order.status === "RELEASED"
            ? "Released to your bank"
            : order.status === "RELEASE_PENDING"
              ? order.payoutStatus === "FAILED" || order.payoutStatus === "BLOCKED"
                ? "Payout needs attention — contact support"
                : "Payout processing — awaiting bank confirmation"
              : "Settled"}
        </p>
      ) : null}
    </article>
  );
}
