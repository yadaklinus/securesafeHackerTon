"use client";

import { useSyncExternalStore, useState, type FormEvent } from "react";
import { KeyRound, ShieldCheck } from "lucide-react";

const INVALID_LINK_MESSAGE = "This setup link is invalid. Request a fresh link in WhatsApp.";

function readSetupToken(): string {
  if (typeof window === "undefined") return "";
  // The bot puts the token in the URL fragment so it never reaches server
  // logs or Referer headers. Parse it on the client only.
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return params.get("token") || "";
}

function subscribeToHash(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

const subscribeToClient = () => () => {};

export default function PinSetupForm() {
  const setupToken = useSyncExternalStore(subscribeToHash, readSetupToken, () => "");
  const isClient = useSyncExternalStore(subscribeToClient, () => true, () => false);
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [status, setStatus] = useState<"ready" | "submitting" | "success" | "error">("ready");
  const [message, setMessage] = useState("");

  async function submitPin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");

    if (!setupToken) {
      setStatus("error");
      setMessage(INVALID_LINK_MESSAGE);
      return;
    }
    if (!/^\d{4}$/.test(pin) || !/^\d{4}$/.test(confirmPin)) {
      setStatus("error");
      setMessage("Enter and confirm a PIN using exactly four digits.");
      return;
    }
    if (pin !== confirmPin) {
      setStatus("error");
      setMessage("The PIN entries do not match.");
      return;
    }

    setStatus("submitting");
    try {
      const response = await fetch("/api/pin/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ token: setupToken, pin, confirmPin }),
      });
      const result = await response.json();

      if (!response.ok) {
        setStatus("error");
        setMessage(result.message || "Could not set your PIN. Request a fresh link and try again.");
        return;
      }

      window.history.replaceState(null, "", window.location.pathname);
      setPin("");
      setConfirmPin("");
      setStatus("success");
      setMessage("Your release PIN is verified and securely stored. You can close this page.");
    } catch {
      setStatus("error");
      setMessage("SecureShip could not be reached. Check your connection and try again.");
    }
  }

  const complete = status === "success";
  const submitting = status === "submitting";
  const invalidLink = isClient && !setupToken;
  const displayedMessage = message || (invalidLink ? INVALID_LINK_MESSAGE : "");
  const hasError = (status === "error" && Boolean(displayedMessage)) || invalidLink;

  const pinInputClass =
    "h-[52px] w-full rounded-md border border-[#dce5df] bg-[#fbfcfa] px-4 text-[18px] tracking-[0.25em] text-[#172321] outline-none transition placeholder:text-[#a7b3ad] focus:border-[#176b50] focus:ring-4 focus:ring-[#176b50]/10 disabled:opacity-60";

  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden bg-[#f5f7f1] px-5 pb-6 pt-8 text-[#172321]">
      {/* Soft ambient glows, tinted to the page background. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -left-32 -top-32 h-96 w-96 rounded-full bg-[#c6e3d0]/50 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-32 -right-32 h-96 w-96 rounded-full bg-[#e6d8b8]/40 blur-3xl"
      />

      <section
        aria-labelledby="pin-heading"
        className="relative w-full max-w-[438px] animate-rise rounded-2xl border border-[#172321]/10 bg-white/95 px-6 py-9 shadow-[0_24px_70px_rgba(34,55,45,0.09)] sm:px-9"
      >
        <div
          aria-hidden="true"
          className="grid h-12 w-12 place-items-center rounded-full bg-[#e6f4eb] text-[#176b50]"
        >
          {complete ? <ShieldCheck size={25} strokeWidth={1.8} /> : <KeyRound size={25} strokeWidth={1.8} />}
        </div>

        <p className="mb-2 mt-6 text-[11px] font-bold tracking-[0.12em] text-[#176b50]">SECURESHIP ESCROW</p>
        <h1 id="pin-heading" className="font-serif text-[32px] font-medium leading-[1.15]">
          {complete ? "PIN secured" : "Set your release PIN"}
        </h1>
        <p className="mb-7 mt-3 text-[14px] leading-relaxed text-[#64716e]">
          {complete
            ? "Your PIN is ready to use after you inspect an order."
            : "Choose a private 4-digit PIN. You will use it to release payment after inspecting your delivery."}
        </p>

        {!complete && (
          <form className="grid gap-2.5" onSubmit={submitPin} noValidate={false}>
            <label htmlFor="release-pin" className="mt-1 text-[13px] font-semibold text-[#34413d]">
              4-digit PIN
            </label>
            <input
              id="release-pin"
              name="release-pin"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              pattern="[0-9]{4}"
              minLength={4}
              maxLength={4}
              value={pin}
              onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 4))}
              placeholder="••••"
              required
              disabled={submitting}
              aria-invalid={hasError || undefined}
              aria-describedby={hasError ? "pin-error" : undefined}
              className={pinInputClass}
            />

            <label htmlFor="confirm-pin" className="mt-1 text-[13px] font-semibold text-[#34413d]">
              Confirm PIN
            </label>
            <input
              id="confirm-pin"
              name="confirm-pin"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              pattern="[0-9]{4}"
              minLength={4}
              maxLength={4}
              value={confirmPin}
              onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, "").slice(0, 4))}
              placeholder="••••"
              required
              disabled={submitting}
              aria-invalid={hasError || undefined}
              aria-describedby={hasError ? "pin-error" : undefined}
              className={pinInputClass}
            />

            {hasError && (
              <p id="pin-error" className="m-0 rounded bg-[#fff0ec] px-3 py-2.5 text-[13px] leading-relaxed text-[#8d3428]" role="alert">
                {displayedMessage}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting || !setupToken}
              className="mt-3 flex min-h-[50px] items-center justify-between rounded-md bg-[#176b50] px-4 text-[14px] font-semibold text-white transition hover:-translate-y-px hover:bg-[#10553f] active:translate-y-0 disabled:cursor-wait disabled:opacity-60"
            >
              {submitting ? "Securing PIN..." : "Verify and save PIN"}
              {!submitting && <span aria-hidden="true" className="text-[20px] font-normal">→</span>}
            </button>
          </form>
        )}

        {complete && (
          <p className="m-0 rounded bg-[#e6f4eb] px-3 py-2.5 text-[13px] leading-relaxed text-[#15583f]" role="status">
            {message}
          </p>
        )}
        {!complete && !displayedMessage && !invalidLink && (
          <p className="mb-0 mt-5 text-[12px] leading-relaxed text-[#64716e]">
            Never share this PIN with a seller or rider. SecureShip stores only a salted hash.
          </p>
        )}
      </section>

      <footer className="relative mt-6 text-center text-[12px] text-[#687571]">
        Private escrow protection for every delivery.
      </footer>
    </main>
  );
}
