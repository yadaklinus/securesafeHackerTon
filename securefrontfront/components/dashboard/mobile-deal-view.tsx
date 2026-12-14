import { ChevronLeft, Paperclip } from "lucide-react";
import type { Deal } from "./types";
import { DealDetail } from "./deal-detail";

interface MobileDealViewProps {
  deal: Deal;
  busyKey: string;
  onBack: () => void;
  onDispatch: (deal: Deal) => void;
  onRelease: (deal: Deal) => void;
  onOpenDispute: (deal: Deal) => void;
  onAddEvidence: () => void;
}

/** Full-screen deal view shown on mobile when a deal row is tapped. */
export function MobileDealView({
  deal,
  busyKey,
  onBack,
  onDispatch,
  onRelease,
  onOpenDispute,
  onAddEvidence,
}: MobileDealViewProps) {
  return (
    <div className="flex min-h-dvh flex-col bg-base md:hidden">
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between bg-base/95 px-4 backdrop-blur-md">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to deals"
          className="-ml-2 flex h-10 w-10 items-center justify-center rounded-full text-fg transition hover:bg-surface-2 active:scale-95"
        >
          <ChevronLeft className="h-6 w-6 stroke-[2.2]" />
        </button>
        <span className="text-[16px] font-bold text-fg">Deal</span>
        <span className="w-8" aria-hidden="true" />
      </header>

      <div className="flex-1 px-5 pt-2">
        <DealDetail
          deal={deal}
          isMobileFullscreen
          busyKey={busyKey}
          onDispatch={onDispatch}
          onRelease={onRelease}
          onOpenDispute={onOpenDispute}
          onAddEvidence={onAddEvidence}
        />
      </div>

      {deal.canAddEvidence && (
        <div
          className="fixed inset-x-0 bottom-0 z-30 border-t border-edge-soft bg-base/95 p-4 backdrop-blur-md"
          style={{ paddingBottom: "calc(1.5rem + env(safe-area-inset-bottom))" }}
        >
          <button
            type="button"
            onClick={onAddEvidence}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-edge-soft px-4 py-3.5 text-[15px] font-semibold text-fg transition hover:bg-surface-3 active:scale-[0.99]"
          >
            <Paperclip className="h-4 w-4" />
            <span>Add evidence</span>
          </button>
        </div>
      )}
    </div>
  );
}
