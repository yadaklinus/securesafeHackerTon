import type { FormEvent } from "react";
import { Camera } from "lucide-react";
import type { EvidencePhotoType } from "../types";
import { Field, FormError, SubmitButton, TextAreaField } from "../field";
import { Sheet } from "../sheet";

const PHOTO_OPTIONS: { id: EvidencePhotoType; label: string }[] = [
  { id: "crack", label: "Item / screen closeup" },
  { id: "bubblewrap", label: "Packaging photo" },
];

interface AddEvidenceModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (e: FormEvent) => void;
  photoType: EvidencePhotoType;
  onPhotoTypeChange: (value: EvidencePhotoType) => void;
  note: string;
  onNoteChange: (value: string) => void;
  isSubmitting: boolean;
  error: string;
}

export function AddEvidenceModal(props: AddEvidenceModalProps) {
  const {
    open,
    onClose,
    onSubmit,
    photoType,
    onPhotoTypeChange,
    note,
    onNoteChange,
    isSubmitting,
    error,
  } = props;
  const ready = note.trim().length >= 2;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Add evidence"
      titleId="add-evidence-title"
      description="Add a written note and mark the evidence type for SecureShip dispute mediators. Keep the original photos in your WhatsApp chat with SecureShip."
    >
      <form onSubmit={onSubmit} className="mt-5 space-y-4">
        <Field label="Evidence type" htmlFor="evidence-photos">
          <div
            id="evidence-photos"
            className="grid grid-cols-2 gap-2.5"
            role="radiogroup"
            aria-label="Evidence type"
          >
            {PHOTO_OPTIONS.map((opt) => {
              const selected = photoType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={isSubmitting}
                  onClick={() => onPhotoTypeChange(opt.id)}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-xl border p-2.5 text-left transition active:scale-[0.98] disabled:cursor-wait disabled:opacity-60 ${
                    selected
                      ? "border-accent bg-field text-fg"
                      : "border-edge bg-surface-2 text-fg-muted hover:border-surface-3"
                  }`}
                >
                  <Camera className="h-4 w-4 shrink-0 text-accent" />
                  <span className="text-[12px] font-medium">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </Field>

        <TextAreaField
          id="evidence-note"
          label="What does the evidence show?"
          rows={3}
          required
          disabled={isSubmitting}
          value={note}
          onChange={(e) => onNoteChange(e.target.value)}
          placeholder="Describe the damage or packaging as soon as you opened it..."
        />

        <FormError message={error} />

        <SubmitButton ready={ready} busy={isSubmitting}>
          {isSubmitting ? "Submitting evidence…" : "Submit evidence"}
        </SubmitButton>
      </form>
    </Sheet>
  );
}
