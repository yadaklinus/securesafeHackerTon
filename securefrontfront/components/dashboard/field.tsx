import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { AlertCircle, Loader2 } from "lucide-react";

export const inputClass =
  "w-full rounded-xl border border-transparent bg-field px-4 py-3.5 text-[15px] text-fg outline-none transition placeholder:text-fg-faint/70 focus:border-accent disabled:opacity-60";

export const inputDangerClass =
  "w-full rounded-xl border border-transparent bg-field px-4 py-3.5 text-[15px] text-fg outline-none transition placeholder:text-fg-faint/70 focus:border-danger disabled:opacity-60";

interface FieldProps {
  label: string;
  htmlFor: string;
  children: ReactNode;
  hint?: string;
}

export function Field({ label, htmlFor, children, hint }: FieldProps) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-2 block text-[13px] font-medium text-fg-muted">
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1.5 text-[12px] text-fg-faint">{hint}</p> : null}
    </div>
  );
}

type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "id"> & {
  id: string;
  label: string;
  danger?: boolean;
  hint?: string;
};

export function TextField({ id, label, danger, hint, className, ...props }: TextFieldProps) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <input id={id} className={`${danger ? inputDangerClass : inputClass} ${className ?? ""}`} {...props} />
    </Field>
  );
}

type TextAreaFieldProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id"> & {
  id: string;
  label: string;
  danger?: boolean;
};

export function TextAreaField({ id, label, danger, className, ...props }: TextAreaFieldProps) {
  return (
    <Field label={label} htmlFor={id}>
      <textarea
        id={id}
        className={`${danger ? inputDangerClass : inputClass} resize-none ${className ?? ""}`}
        {...props}
      />
    </Field>
  );
}

export function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-xl border border-danger/40 bg-danger/10 p-3 text-[13px] leading-snug text-fg"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
      <span>{message}</span>
    </div>
  );
}

/** Primary call-to-action. `ready=false` renders the muted, disabled variant. */
export function SubmitButton({
  ready,
  danger,
  busy,
  children,
}: {
  ready: boolean;
  danger?: boolean;
  busy?: boolean;
  children: ReactNode;
}) {
  const readyClass = danger
    ? "bg-danger text-base hover:bg-danger-hover"
    : "bg-accent text-accent-ink hover:bg-accent-hover";
  const idleClass = danger ? "bg-danger-deep text-base/85" : "bg-accent-deep text-accent-ink/80";
  const enabled = ready && !busy;
  return (
    <button
      type="submit"
      disabled={!enabled}
      className={`mt-2 flex w-full items-center justify-center gap-2 rounded-xl py-4 text-[15px] font-bold transition active:scale-[0.99] ${
        enabled ? `${readyClass} cursor-pointer` : `${idleClass} cursor-not-allowed`
      }`}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
      {children}
    </button>
  );
}
