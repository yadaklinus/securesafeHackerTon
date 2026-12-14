import type { FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { formatNaira } from "@/lib/format";
import { Field, FormError, SubmitButton } from "../field";
import { Sheet } from "../sheet";

interface ReleasePinModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (e: FormEvent) => void;
  pin: string;
  onPinChange: (value: string) => void;
  dealTitle: string;
  orderTag: string;
  sellerPayout: number;
  error: string;
  isSubmitting: boolean;
}

export function ReleasePinModal(props: ReleasePinModalProps) {
  const {
    open,
    onClose,
    onSubmit,
    pin,
    onPinChange,
    dealTitle,
    orderTag,
    sellerPayout,
    error,
    isSubmitting,
  } = props;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Release payment"
      titleId="release-pin-title"
      description={`Confirm you inspected ${dealTitle} (${orderTag}) before releasing ${formatNaira(
        sellerPayout,
      )} to the seller.`}
    >
      <form onSubmit={onSubmit} className="mt-5 space-y-5">
        <div className="flex items-start gap-2.5 rounded-xl border border-accent/30 bg-accent/10 p-3.5 text-[13px] leading-snug text-fg">
          <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
          <span>
            Enter the 4-digit release PIN sent to your WhatsApp (or your personal release PIN). Never share it
            with the seller before delivery.
          </span>
        </div>

        <Field label="Release PIN" htmlFor="release-pin-input" hint="Releasing is final and cannot be undone.">
          <input
            id="release-pin-input"
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{4}"
            maxLength={4}
            value={pin}
            disabled={isSubmitting}
            onChange={(e) => onPinChange(e.target.value.replace(/\D/g, "").slice(0, 4))}
            placeholder="••••"
            className="w-full rounded-xl border border-transparent bg-field px-4 py-3.5 text-center text-[24px] font-bold tracking-[0.45em] tabular-nums text-fg outline-none transition placeholder:text-fg-faint/50 focus:border-accent disabled:opacity-60"
          />
        </Field>

        <FormError message={error} />

        <SubmitButton ready={pin.length === 4} busy={isSubmitting}>
          {isSubmitting ? "Releasing funds…" : `Release ${formatNaira(sellerPayout)}`}
        </SubmitButton>
      </form>
    </Sheet>
  );
}
