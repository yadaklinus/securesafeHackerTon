"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Loader2, ShieldCheck } from "lucide-react";

/**
 * Cookie-session guard for the dashboard. The access cookie lives for 2 hours;
 * if it has expired we try one silent refresh before sending the user to
 * /login for a fresh WhatsApp link.
 */
export function DashboardAuthGate({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function checkSession() {
      try {
        let response = await fetch("/api/backend/auth/me", {
          credentials: "include",
          cache: "no-store",
        });

        if (response.status === 401) {
          const refreshed = await fetch("/api/backend/auth/refresh", {
            method: "POST",
            credentials: "include",
            cache: "no-store",
          });

          if (refreshed.ok) {
            response = await fetch("/api/backend/auth/me", {
              credentials: "include",
              cache: "no-store",
            });
          }
        }

        if (cancelled) return;

        if (!response.ok) {
          router.replace("/login");
          return;
        }

        setReady(true);
      } catch {
        if (!cancelled) router.replace("/login");
      }
    }

    void checkSession();

    return () => {
      cancelled = true;
    };
  }, [router]);

  if (!ready) {
    return (
      <div className="flex min-h-dvh flex-1 items-center justify-center bg-base px-5 text-fg">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-accent/30 bg-accent/15 text-accent">
            <ShieldCheck className="h-6 w-6" strokeWidth={2.2} />
          </span>
          <p className="flex items-center gap-2 text-[14px] text-fg-muted" role="status">
            <Loader2 className="h-4 w-4 animate-spin" />
            Checking your session…
          </p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
