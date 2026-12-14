import { AlertCircle, CheckCircle2 } from "lucide-react";

export type ToastTone = "success" | "error";

export function Toast({ message, tone = "success" }: { message: string; tone?: ToastTone }) {
  if (!message) return null;
  const isError = tone === "error";
  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed left-1/2 top-4 z-[60] flex w-[90%] max-w-[420px] -translate-x-1/2 items-center gap-2.5 rounded-xl border px-4 py-3 text-[13px] font-medium text-fg shadow-pop ${
        isError ? "border-danger/50 bg-surface-2" : "border-accent/40 bg-surface-2"
      }`}
    >
      {isError ? (
        <AlertCircle className="h-4 w-4 shrink-0 text-danger" />
      ) : (
        <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" />
      )}
      <span className="min-w-0 flex-1 leading-snug">{message}</span>
    </div>
  );
}
