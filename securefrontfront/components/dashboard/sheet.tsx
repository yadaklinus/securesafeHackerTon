"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** e.g. "New deal" — used for aria-labelledby. */
  titleId: string;
  description?: string;
  children: ReactNode;
}

/**
 * Shared bottom-sheet (mobile) / centred dialog (desktop) used by New deal,
 * Report a scam and Add evidence. Closes on backdrop click and Escape,
 * traps initial focus on the first field, and locks body scroll while open.
 */
export function Sheet({ open, onClose, title, titleId, description, children }: SheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const firstField = panelRef.current?.querySelector<HTMLElement>(
      "input, textarea, select, button:not([data-sheet-close])",
    );
    firstField?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-xs animate-backdrop-in md:items-center md:p-4"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="scroll-slim max-h-[92dvh] w-full max-w-[440px] overflow-y-auto rounded-t-3xl border-t border-edge bg-surface p-6 pb-8 shadow-sheet animate-sheet-in md:rounded-2xl md:border md:pb-6"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          data-sheet-close
          onClick={onClose}
          aria-label={`Close ${title.toLowerCase()} sheet`}
          className="-ml-1.5 flex h-8 w-8 items-center justify-center rounded-lg text-fg transition hover:bg-surface-2 active:scale-95"
        >
          <X className="h-5 w-5 stroke-[2.2]" />
        </button>

        <h2 id={titleId} className="mt-3 text-[26px] font-bold tracking-[-0.02em] text-fg">
          {title}
        </h2>
        {description ? <p className="mt-1 text-[13px] text-fg-muted">{description}</p> : null}

        {children}
      </div>
    </div>
  );
}
