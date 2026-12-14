import { BadgeCheck, Check, Loader2, LogOut, Pencil } from "lucide-react";
import { PersonAvatar } from "../artwork";
import { SectionHeading } from "../deal-row";

const HOW_IT_WORKS = [
  "The buyer starts a deal and we check the seller against community scam reports.",
  "The buyer pays into a single-use account held by a licensed payment processor.",
  "The seller ships and gets a 4-digit rider delivery code for handover.",
  "The buyer confirms delivery with their release PIN, and the seller is paid.",
];

interface ProfileViewProps {
  profileName: string;
  username: string;
  phone: string | null;
  tier: string;
  hasReleasePin: boolean;
  memberSince: string;
  isEditingName: boolean;
  draftName: string;
  isSavingName: boolean;
  onDraftChange: (value: string) => void;
  onStartEdit: () => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  boughtSafelyCount: number;
  soldAndPaidCount: number;
  disputesCount: number;
  onLogout: () => void;
  loggingOut: boolean;
}

function StatCard({ value, label }: { value: number; label: string }) {
  return (
    <div className="rounded-2xl border border-edge bg-surface-2 p-4 transition hover:border-surface-3">
      <div className="text-[26px] font-extrabold leading-none tabular-nums text-fg">{value}</div>
      <div className="mt-2 text-[12px] text-fg-muted">{label}</div>
    </div>
  );
}

function displayTier(tier: string): string {
  return tier
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function ProfileView(props: ProfileViewProps) {
  const {
    profileName,
    username,
    phone,
    tier,
    hasReleasePin,
    memberSince,
    isEditingName,
    draftName,
    isSavingName,
    onDraftChange,
    onStartEdit,
    onSaveEdit,
    onCancelEdit,
    boughtSafelyCount,
    soldAndPaidCount,
    disputesCount,
    onLogout,
    loggingOut,
  } = props;

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-5 pb-28 pt-6 md:px-8 md:pb-12 md:pt-8">
      <h1 className="animate-rise text-[28px] font-bold tracking-[-0.02em] text-fg">Profile</h1>

      <div className="mt-5 flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <PersonAvatar person={profileName} size="lg" />
          {isEditingName ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onSaveEdit();
              }}
              className="flex max-w-xs flex-1 items-center gap-2"
            >
              <label htmlFor="profile-name" className="sr-only">
                Display name
              </label>
              <input
                id="profile-name"
                type="text"
                value={draftName}
                maxLength={100}
                disabled={isSavingName}
                onChange={(e) => onDraftChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") onCancelEdit();
                }}
                autoFocus
                className="w-full rounded-lg border border-accent bg-field-soft px-3 py-1.5 text-[18px] font-bold text-fg outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={isSavingName || !draftName.trim()}
                aria-label="Save display name"
                className="cursor-pointer rounded-lg bg-accent p-2 text-accent-ink transition hover:bg-accent-hover active:scale-95 disabled:cursor-wait disabled:opacity-60"
              >
                {isSavingName ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4 stroke-[2.5]" />
                )}
              </button>
            </form>
          ) : (
            <div className="min-w-0">
              <h2 className="truncate text-[22px] font-bold text-fg">{profileName}</h2>
              <p className="mt-0.5 truncate text-[13px] text-fg-muted">
                @{username}
                {phone ? ` · ${phone}` : ""}
              </p>
            </div>
          )}
        </div>

        {!isEditingName && (
          <button
            type="button"
            onClick={onStartEdit}
            aria-label="Edit display name"
            className="cursor-pointer rounded-lg p-2 text-fg transition hover:bg-surface-2 hover:text-accent active:scale-95"
          >
            <Pencil className="h-5 w-5" />
          </button>
        )}
      </div>

      <div className="mt-4 flex items-center gap-2 text-[14px] font-semibold text-accent">
        <BadgeCheck className="h-[18px] w-[18px] shrink-0" />
        <span>Building trust · {displayTier(tier)}</span>
      </div>

      <div className="mt-5 grid grid-cols-3 gap-2.5 sm:gap-4">
        <StatCard value={boughtSafelyCount} label="Bought safely" />
        <StatCard value={soldAndPaidCount} label="Sold and paid" />
        <StatCard value={disputesCount} label="Disputes" />
      </div>

      <section aria-labelledby="account-details" className="mt-6">
        <SectionHeading id="account-details">Account</SectionHeading>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 rounded-2xl border border-edge bg-surface-2 p-4 text-[13px] sm:grid-cols-2">
          <div className="flex items-center justify-between gap-3">
            <dt className="text-fg-faint">Username</dt>
            <dd className="font-semibold text-fg">@{username}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-fg-faint">WhatsApp number</dt>
            <dd className="font-semibold tabular-nums text-fg">{phone || "Not linked"}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-fg-faint">Account tier</dt>
            <dd className="font-semibold text-fg">{displayTier(tier)}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-fg-faint">Member since</dt>
            <dd className="font-semibold text-fg">{memberSince}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 sm:col-span-2">
            <dt className="text-fg-faint">Release PIN</dt>
            <dd className={`font-semibold ${hasReleasePin ? "text-accent" : "text-fg"}`}>
              {hasReleasePin ? "Personal PIN set" : "Not set — send “set pin” in WhatsApp"}
            </dd>
          </div>
        </dl>
      </section>

      <section aria-labelledby="how-it-works" className="mt-8">
        <SectionHeading id="how-it-works">How Secure Ship works</SectionHeading>
        <ol className="space-y-4">
          {HOW_IT_WORKS.map((stepText, index) => (
            <li key={stepText} className="flex items-start gap-3.5">
              <span className="w-4 shrink-0 pt-0.5 text-[14px] font-bold tabular-nums text-accent">{index + 1}</span>
              <span className="text-[14px] leading-relaxed text-fg">{stepText}</span>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="session-heading" className="mt-8 border-t border-edge pt-6">
        <h2 id="session-heading" className="text-[15px] font-bold text-fg">
          Web session
        </h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-fg-muted">
          Signing out ends every active web session on this account. Send{" "}
          <strong className="text-fg">web</strong> in WhatsApp to get a fresh login link.
        </p>
        <button
          type="button"
          onClick={onLogout}
          disabled={loggingOut}
          className="mt-4 flex items-center justify-center gap-2 rounded-xl border border-edge bg-surface-2 px-4 py-2.5 text-[14px] font-semibold text-fg transition hover:border-danger/40 hover:text-danger active:scale-[0.98] disabled:cursor-wait disabled:opacity-60"
        >
          {loggingOut ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <LogOut className="h-4 w-4" />
          )}
          {loggingOut ? "Logging out…" : "Log out of all devices"}
        </button>
      </section>
    </main>
  );
}
