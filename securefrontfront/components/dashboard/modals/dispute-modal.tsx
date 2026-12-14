import type { FormEvent } from "react";
import { FormError, SubmitButton, TextAreaField } from "../field";
import { Sheet } from "../sheet";

interface DisputeModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (e: FormEvent) => void;
  dealTitle: string;
  orderTag: string;
  reason: string;
  onReasonChange: (value: string) => void;
  error: string;
  isSubmitting: boolean;
}

export function DisputeModal(props: DisputeModalProps) {
  const {
    open,
    onClose,
    onSubmit,
    dealTitle,
    orderTag,
    reason,
    onReasonChange,
    error,
    isSubmitting,
  } = props;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Report an issue"
      titleId="dispute-title"
      description={`Opening a dispute on ${dealTitle} (${orderTag}) freezes the escrowed funds while SecureShip reviews both sides. You can add evidence after opening it.`}
    >
      <form onSubmit={onSubmit} className="mt-5 space-y-5">
        <TextAreaField
          id="dispute-reason"
          label="What went wrong?"
          danger
          rows={4}
          required
          disabled={isSubmitting}
          value={reason}
          onChange={(e) => onReasonChange(e.target.value)}
          placeholder="The screen is cracked and it wasn't in the photos..."
        />

        <FormError message={error} />

        <SubmitButton ready={reason.trim().length >= 5} busy={isSubmitting} danger>
          {isSubmitting ? "Opening dispute…" : "Open dispute — freeze funds"}
        </SubmitButton>
      </form>
    </Sheet>
  );
}
