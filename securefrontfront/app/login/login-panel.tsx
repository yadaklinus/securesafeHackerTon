"use client";

import { useRouter } from "next/navigation";
import { useSyncExternalStore, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  MessageCircle,
  ShieldCheck,
  Smartphone,
} from "lucide-react";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,64}$/;
const LOST_LINK_MESSAGE = "This login link is invalid, expired, or has already been used.";

type Phase = "resolving" | "confirm" | "submitting" | "phone" | "sent" | "expired";

const inputClass =
  "h-[52px] w-full rounded-md border border-[#dce5df] bg-[#fbfcfa] px-4 text-[16px] text-[#172321] outline-none transition placeholder:text-[#a7b3ad] focus:border-[#176b50] focus:ring-4 focus:ring-[#176b50]/10 disabled:opacity-60";

const primaryButtonClass =
  "flex min-h-[50px] w-full items-center justify-center gap-2.5 rounded-md bg-[#176b50] px-4 text-[14px] font-semibold text-white transition hover:-translate-y-px hover:bg-[#10553f] active:translate-y-0 disabled:cursor-wait disabled:opacity-60";

function readLoginToken(): string {
  if (typeof window === "undefined") return "";
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const token = params.get("token") || "";
  return TOKEN_PATTERN.test(token) ? token : "";
}

function subscribeToHash(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

const subscribeToClient = () => () => {};

function ErrorBox({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p
      id={id}
      role="alert"
      className="m-0 rounded bg-[#fff0ec] px-3 py-2.5 text-[13px] leading-relaxed text-[#8d3428]"
    >
      {children}
    </p>
  );
}

function NoticeBox({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="m-0 rounded bg-[#e6f4eb] px-3 py-2.5 text-[13px] leading-relaxed text-[#15583f]"
    >
      {children}
    </p>
  );
}

function PhoneRequestForm({
  phone,
  onPhoneChange,
  onSubmit,
  requesting,
  error,
}: {
  phone: string;
  onPhoneChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  requesting: boolean;
  error: string;
}) {
  return (
    <form className="grid gap-2.5" onSubmit={onSubmit} noValidate>
      <label htmlFor="whatsapp-phone" className="mt-1 text-[13px] font-semibold text-[#34413d]">
        WhatsApp phone number
      </label>
      <input
        id="whatsapp-phone"
        name="phone"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        value={phone}
        onChange={(event) => onPhoneChange(event.target.value)}
        placeholder="0803 123 4567"
        required
        disabled={requesting}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={error ? "phone-error" : undefined}
        className={inputClass}
      />

      {error && <ErrorBox id="phone-error">{error}</ErrorBox>}

      <button type="submit" disabled={requesting} className={`${primaryButtonClass} mt-2`}>
        {requesting ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            Sending link…
          </>
        ) : (
          <>
            <Smartphone className="h-4 w-4" />
            Send link in WhatsApp
            <ArrowRight className="h-4 w-4" />
          </>
        )}
      </button>

      <p className="m-0 mt-2 text-[12px] leading-relaxed text-[#64716e]">
        The link works once, expires after 10 minutes, and only opens the account that owns this
        number.
      </p>
    </form>
  );
}

export default function LoginPanel() {
  const router = useRouter();
  const isClient = useSyncExternalStore(subscribeToClient, () => true, () => false);
  const hashToken = useSyncExternalStore(subscribeToHash, readLoginToken, () => "");

  const [dismissedToken, setDismissedToken] = useState("");
  const [linkError, setLinkError] = useState("");
  const [expiredMessage, setExpiredMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState("");
  const [requesting, setRequesting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);

  const token = hashToken && hashToken !== dismissedToken ? hashToken : "";

  const phase: Phase = !isClient
    ? "resolving"
    : submitting
      ? "submitting"
      : token
        ? "confirm"
        : expiredMessage
          ? "expired"
          : sent
            ? "sent"
            : "phone";

  async function consumeLink() {
    if (!token || submitting) return;

    setLinkError("");
    setSubmitting(true);

    try {
      const response = await fetch("/api/backend/auth/magic/consume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify({ token }),
      });
      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        window.history.replaceState(null, "", "/login");
        setDismissedToken(token);
        setExpiredMessage(result.message || LOST_LINK_MESSAGE);
        setSubmitting(false);
        return;
      }

      window.history.replaceState(null, "", "/login");
      router.replace("/dashboard");
    } catch {
      setLinkError("SecureShip could not be reached. Check your connection and try again.");
      setSubmitting(false);
    }
  }

  function discardLink() {
    window.history.replaceState(null, "", "/login");
    setDismissedToken(token);
    setLinkError("");
    setExpiredMessage("");
    setNotice("Link discarded. You can request a fresh one below.");
  }

  async function requestLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) {
      setPhoneError("Enter a valid WhatsApp number, e.g. 0803 123 4567.");
      return;
    }

    setRequesting(true);
    setPhoneError("");

    try {
      const response = await fetch("/api/backend/auth/magic/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify({ phone }),
      });
      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        setPhoneError(result.message || "Could not request a link. Try again shortly.");
        return;
      }

      setNotice("");
      setExpiredMessage("");
      setSent(true);
    } catch {
      setPhoneError("SecureShip could not be reached. Check your connection and try again.");
    } finally {
      setRequesting(false);
    }
  }

  const isResolving = phase === "resolving";
  const isConfirming = phase === "confirm" || phase === "submitting";
  const needsPhone = phase === "phone" || phase === "expired";
  const isSent = phase === "sent";

  let heading = "Sign in from WhatsApp";
  let description = "There is no password to remember. Ask the SecureShip bot for a private link.";
  let Icon = MessageCircle;

  if (isResolving) {
    heading = "Opening SecureShip";
    description = "Checking your private login link…";
    Icon = Loader2;
  } else if (isConfirming) {
    heading = "Finish signing in";
    description = "Only continue if you asked for this link in WhatsApp on this device.";
    Icon = ShieldCheck;
  } else if (isSent) {
    heading = "Check WhatsApp";
    description =
      "If that number has a SecureShip account, a one-time link is on its way. Open it on this device within 10 minutes.";
    Icon = CheckCircle2;
  } else if (phase === "expired") {
    heading = "Link not usable";
    description = "Request a fresh link and open it right away.";
    Icon = AlertTriangle;
  }

  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden bg-[#f5f7f1] px-5 pb-6 pt-8 text-[#172321]">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -left-32 -top-32 h-96 w-96 rounded-full bg-[#c6e3d0]/50 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-32 -right-32 h-96 w-96 rounded-full bg-[#e6d8b8]/40 blur-3xl"
      />

      <section
        aria-labelledby="login-heading"
        className="relative w-full max-w-[438px] animate-rise rounded-2xl border border-[#172321]/10 bg-white/95 px-6 py-9 shadow-[0_24px_70px_rgba(34,55,45,0.09)] sm:px-9"
      >
        <div
          aria-hidden="true"
          className={`grid h-12 w-12 place-items-center rounded-full ${
            phase === "expired" ? "bg-[#fff0ec] text-[#8d3428]" : "bg-[#e6f4eb] text-[#176b50]"
          }`}
        >
          <Icon size={25} strokeWidth={1.8} className={isResolving ? "animate-spin" : undefined} />
        </div>

        <p className="mb-2 mt-6 text-[11px] font-bold tracking-[0.12em] text-[#176b50]">
          SECURESHIP
        </p>
        <h1 id="login-heading" className="font-serif text-[32px] font-medium leading-[1.15]">
          {heading}
        </h1>
        <p className="mb-7 mt-3 text-[14px] leading-relaxed text-[#64716e]">{description}</p>

        {isResolving && (
          <div className="flex items-center gap-2 text-[14px] text-[#64716e]" role="status">
            <Loader2 className="h-4 w-4 animate-spin text-[#176b50]" />
            Verifying your link…
          </div>
        )}

        {isConfirming && (
          <div className="grid gap-3">
            {linkError && <ErrorBox>{linkError}</ErrorBox>}

            <button
              type="button"
              onClick={consumeLink}
              disabled={phase === "submitting"}
              className={primaryButtonClass}
            >
              {phase === "submitting" ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Signing you in…
                </>
              ) : (
                <>
                  Continue to dashboard
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>

            <button
              type="button"
              onClick={discardLink}
              disabled={phase === "submitting"}
              className="cursor-pointer text-[13px] font-semibold text-[#64716e] underline decoration-[#c9d5ce] underline-offset-4 transition hover:text-[#176b50] disabled:opacity-60"
            >
              This wasn&apos;t me
            </button>

            <p className="m-0 mt-1 text-[12px] leading-relaxed text-[#64716e]">
              SecureShip will never ask for your Release PIN or password on this page.
            </p>
          </div>
        )}

        {needsPhone && (
          <div className="grid gap-5">
            {phase === "expired" && expiredMessage && <ErrorBox>{expiredMessage}</ErrorBox>}
            {notice && <NoticeBox>{notice}</NoticeBox>}

            <div className="rounded-xl border border-[#dce5df] bg-[#fbfcfa] p-4">
              <p className="m-0 text-[13px] font-semibold text-[#34413d]">Fastest way</p>
              <ol className="m-0 mt-2 grid gap-1.5 pl-0 text-[13px] leading-relaxed text-[#64716e]">
                <li>1. Open WhatsApp and message the SecureShip bot.</li>
                <li>
                  2. Send <strong className="text-[#34413d]">web</strong>.
                </li>
                <li>3. Tap the private link it replies with.</li>
              </ol>
            </div>

            <div className="flex items-center gap-3 text-[11px] font-bold uppercase tracking-[0.12em] text-[#8a958f]">
              <span className="h-px flex-1 bg-[#dce5df]" />
              or request here
              <span className="h-px flex-1 bg-[#dce5df]" />
            </div>

            <PhoneRequestForm
              phone={phone}
              onPhoneChange={setPhone}
              onSubmit={requestLink}
              requesting={requesting}
              error={phoneError}
            />
          </div>
        )}

        {isSent && (
          <div className="grid gap-3">
            <NoticeBox>
              If that number has a SecureShip account, the login link is on its way in WhatsApp.
            </NoticeBox>
            <button
              type="button"
              onClick={() => {
                setSent(false);
                setNotice("");
                setPhoneError("");
              }}
              className="cursor-pointer text-[13px] font-semibold text-[#64716e] underline decoration-[#c9d5ce] underline-offset-4 transition hover:text-[#176b50]"
            >
              Use a different number
            </button>
          </div>
        )}
      </section>

      <footer className="relative mt-6 text-center text-[12px] text-[#687571]">
        Private escrow protection for every delivery.
      </footer>
    </main>
  );
}
