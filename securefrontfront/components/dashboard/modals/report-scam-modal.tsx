import type { FormEvent } from "react";
import { FormError, SubmitButton, TextAreaField, TextField } from "../field";
import { Sheet } from "../sheet";

interface ReportScamModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (e: FormEvent) => void;
  phone: string;
  onPhoneChange: (value: string) => void;
  alias: string;
  onAliasChange: (value: string) => void;
  reason: string;
  onReasonChange: (value: string) => void;
  isReady: boolean;
  isSubmitting: boolean;
  error: string;
}

export function ReportScamModal(props: ReportScamModalProps) {
  const {
    open,
    onClose,
    onSubmit,
    phone,
    onPhoneChange,
    alias,
    onAliasChange,
    reason,
    onReasonChange,
    isReady,
    isSubmitting,
    error,
  } = props;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Report a scam"
      titleId="report-scam-title"
      description="Reports go into the Crowd Scammer Ledger and help other buyers check the same number."
    >
      <form onSubmit={onSubmit} className="mt-5 space-y-5">
        <TextField
          id="report-phone"
          label="Phone number"
          danger
          type="tel"
          value={phone}
          onChange={(e) => onPhoneChange(e.target.value)}
          placeholder="0809 000 1234"
          autoComplete="tel"
          disabled={isSubmitting}
        />

        <TextField
          id="report-alias"
          label="Name or page they use (optional)"
          danger
          type="text"
          value={alias}
          onChange={(e) => onAliasChange(e.target.value)}
          placeholder="Gadget Plug NG"
          autoComplete="off"
          disabled={isSubmitting}
        />

        <TextAreaField
          id="report-reason"
          label="What happened"
          danger
          rows={3}
          value={reason}
          onChange={(e) => onReasonChange(e.target.value)}
          placeholder="Took payment and blocked me"
          disabled={isSubmitting}
        />

        <FormError message={error} />

        <SubmitButton ready={isReady} busy={isSubmitting} danger>
          {isSubmitting ? "Sending report…" : "Send report"}
        </SubmitButton>
      </form>
    </Sheet>
  );
}
