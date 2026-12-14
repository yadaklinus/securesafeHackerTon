import { Truck } from "lucide-react";
import type { DispatchNotice } from "../types";
import { Sheet } from "../sheet";

interface DispatchNoticeModalProps {
  notice: DispatchNotice | null;
  onClose: () => void;
}

export function DispatchNoticeModal({ notice, onClose }: DispatchNoticeModalProps) {
  return (
    <Sheet
      open={Boolean(notice)}
      onClose={onClose}
      title="Item marked as shipped"
      titleId="dispatch-notice-title"
      description={
        notice
          ? `${notice.orderTag} is now dispatched. The buyer has been notified on WhatsApp.`
          : undefined
      }
    >
      {notice && (
        <div className="mt-5 space-y-4">
          <div className="rounded-2xl border border-accent/35 bg-accent/10 p-4 text-center">
            <div className="flex items-center justify-center gap-2 text-[12px] font-semibold uppercase tracking-[0.09em] text-accent">
              <Truck className="h-4 w-4" />
              Rider delivery code
            </div>
            <div className="mt-2 font-mono text-[36px] font-extrabold tracking-[0.25em] text-fg">
              {notice.riderDeliveryCode}
            </div>
            <p className="mt-1 text-[12px] text-fg-muted">
              Give this code to the rider or courier at drop-off. Do not share it with the buyer.
            </p>
          </div>

          {notice.autoReleaseAt && (
            <p className="rounded-xl border border-edge-soft bg-field-soft px-3.5 py-3 text-[12px] leading-relaxed text-fg-muted">
              Auto-release timer: {notice.windowHours} hour{notice.windowHours === 1 ? "" : "s"}. If the buyer
              does not confirm or dispute before{" "}
              <span className="font-semibold text-fg">
                {new Date(notice.autoReleaseAt).toLocaleString("en-NG", {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </span>
              , the escrowed funds release to you automatically.
            </p>
          )}

          <button
            type="button"
            onClick={onClose}
            className="w-full cursor-pointer rounded-xl bg-accent px-4 py-3.5 text-[14px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.99]"
          >
            Got it
          </button>
        </div>
      )}
    </Sheet>
  );
}
