import type { FormEvent } from "react";
import { calculatePlatformFee } from "@/lib/deals";
import { formatNaira } from "@/lib/format";
import { FormError, SubmitButton, TextField } from "../field";
import { Sheet } from "../sheet";

interface NewDealModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (e: FormEvent) => void;
  item: string;
  onItemChange: (value: string) => void;
  phone: string;
  onPhoneChange: (value: string) => void;
  amount: string;
  onAmountChange: (value: string) => void;
  buyerPhone: string;
  isReady: boolean;
  isSubmitting: boolean;
  error: string;
}

export function NewDealModal(props: NewDealModalProps) {
  const {
    open,
    onClose,
    onSubmit,
    item,
    onItemChange,
    phone,
    onPhoneChange,
    amount,
    onAmountChange,
    buyerPhone,
    isReady,
    isSubmitting,
    error,
  } = props;

  const itemAmount = Number(amount.replace(/[^0-9]/g, ""));
  const fee = calculatePlatformFee(itemAmount);
  const total = itemAmount > 0 ? itemAmount + fee : 0;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="New deal"
      titleId="new-deal-title"
      description="The seller confirms the price and you get a single-use account to fund the escrow."
    >
      <form onSubmit={onSubmit} className="mt-5 space-y-5">
        <TextField
          id="new-deal-item"
          label="What are you buying?"
          type="text"
          value={item}
          onChange={(e) => onItemChange(e.target.value)}
          placeholder="iPhone 13 Pro, 256GB"
          autoComplete="off"
          disabled={isSubmitting}
        />

        <TextField
          id="new-deal-phone"
          label="Seller's phone number"
          type="tel"
          value={phone}
          onChange={(e) => onPhoneChange(e.target.value)}
          placeholder="0803 112 2334"
          autoComplete="tel"
          hint="We check this number against community scam reports before the deal starts."
          disabled={isSubmitting}
        />

        <TextField
          id="new-deal-amount"
          label="Amount (₦)"
          type="number"
          inputMode="numeric"
          min={500}
          value={amount}
          onChange={(e) => onAmountChange(e.target.value)}
          placeholder="650000"
          hint="Minimum ₦500. Fee: ₦100 under ₦5,000, otherwise 2% capped at ₦2,500."
          disabled={isSubmitting}
        />

        {itemAmount > 0 && (
          <dl className="grid grid-cols-3 gap-2 rounded-2xl border border-edge bg-surface-2 p-4">
            <div>
              <dt className="text-[12px] text-fg-faint">Item</dt>
              <dd className="mt-1 text-[14px] font-bold tabular-nums text-fg">{formatNaira(itemAmount)}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-fg-faint">Escrow fee</dt>
              <dd className="mt-1 text-[14px] font-bold tabular-nums text-fg">{formatNaira(fee)}</dd>
            </div>
            <div className="text-right">
              <dt className="text-[12px] text-fg-faint">You pay</dt>
              <dd className="mt-1 text-[14px] font-bold tabular-nums text-accent">{formatNaira(total)}</dd>
            </div>
          </dl>
        )}

        {buyerPhone ? (
          <p className="rounded-xl border border-edge-soft bg-field-soft px-3.5 py-3 text-[12px] leading-relaxed text-fg-muted">
            The payment account will be issued for your WhatsApp number{" "}
            <span className="font-semibold text-fg">{buyerPhone}</span>.
          </p>
        ) : (
          <p className="rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-3 text-[12px] leading-relaxed text-fg">
            Add a WhatsApp number to your SecureShip account (send <strong>menu</strong> in WhatsApp) before
            funding an escrow deal.
          </p>
        )}

        <FormError message={error} />

        <SubmitButton ready={isReady} busy={isSubmitting}>
          {isSubmitting ? "Creating deal…" : "Start deal"}
        </SubmitButton>
      </form>
    </Sheet>
  );
}
