"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Loader2, LogOut, RefreshCw, ShieldCheck } from "lucide-react";
import { api, ApiError, type ApiUser } from "@/lib/api";
import {
  adaptCheckResult,
  adaptDeal,
  adaptScamReport,
  heldTotal as computeHeldTotal,
  splitDeals,
} from "@/lib/deal-adapter";
import { digitsOnly, formatNaira } from "@/lib/format";
import type {
  Deal,
  DealsFilter,
  DispatchNotice,
  EvidencePhotoType,
  ScamReport,
  SellerCheckState,
  TabId,
} from "./types";
import { DesktopSidebar, MobileChrome } from "./chrome";
import { MobileDealView } from "./mobile-deal-view";
import { Toast, type ToastTone } from "./toast";
import { DealsView } from "./views/deals-view";
import { CheckSellerView } from "./views/check-seller-view";
import { ProfileView } from "./views/profile-view";
import { NewDealModal } from "./modals/new-deal-modal";
import { ReportScamModal } from "./modals/report-scam-modal";
import { AddEvidenceModal } from "./modals/add-evidence-modal";
import { ReleasePinModal } from "./modals/release-pin-modal";
import { DisputeModal } from "./modals/dispute-modal";
import { DispatchNoticeModal } from "./modals/dispatch-notice-modal";

const IDLE_CHECK: SellerCheckState = { status: "idle", query: "", error: "", result: null };

function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Dashboard shell: fetches the signed-in account and escrow deals from the
 * SecureShip API, then hands each mutation to the matching endpoint. Money
 * actions (release) still require the buyer's release PIN; funding is
 * webhook-driven and rendered as a transfer instruction, never faked.
 */
export function DashboardShell() {
  const router = useRouter();

  const [user, setUser] = useState<ApiUser | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");

  const [activeTab, setActiveTab] = useState<TabId>("Deals");
  const [dealsFilter, setDealsFilter] = useState<DealsFilter>("All");
  const [deals, setDeals] = useState<Deal[]>([]);
  const [finishedDeals, setFinishedDeals] = useState<Deal[]>([]);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Mobile opens a full-screen deal; desktop shows it in the sticky inspector.
  const [mobileOpenDealId, setMobileOpenDealId] = useState<string | null>(null);
  const [desktopSelectedDealId, setDesktopSelectedDealId] = useState<string | null>(null);
  const [dealActionKey, setDealActionKey] = useState("");

  const [isNewDealOpen, setIsNewDealOpen] = useState(false);
  const [isReportScamOpen, setIsReportScamOpen] = useState(false);
  const [isAddEvidenceOpen, setIsAddEvidenceOpen] = useState(false);

  const [newDealItem, setNewDealItem] = useState("");
  const [newDealPhone, setNewDealPhone] = useState("");
  const [newDealAmount, setNewDealAmount] = useState("");
  const [isCreatingDeal, setIsCreatingDeal] = useState(false);
  const [newDealError, setNewDealError] = useState("");

  const [sellerSearchPhone, setSellerSearchPhone] = useState("");
  const [sellerCheck, setSellerCheck] = useState<SellerCheckState>(IDLE_CHECK);
  const [checkNonce, setCheckNonce] = useState(0);
  const [recentReports, setRecentReports] = useState<ScamReport[]>([]);
  const [reportsLoading, setReportsLoading] = useState(true);
  const [reportsError, setReportsError] = useState("");
  const [reportsReloadKey, setReportsReloadKey] = useState(0);

  const [reportPhone, setReportPhone] = useState("");
  const [reportAlias, setReportAlias] = useState("");
  const [reportReason, setReportReason] = useState("");
  const [isReporting, setIsReporting] = useState(false);
  const [reportError, setReportError] = useState("");

  const [evidenceNote, setEvidenceNote] = useState("");
  const [evidencePhotoType, setEvidencePhotoType] = useState<EvidencePhotoType>("crack");
  const [isPostingEvidence, setIsPostingEvidence] = useState(false);
  const [evidenceError, setEvidenceError] = useState("");

  const [isEditingName, setIsEditingName] = useState(false);
  const [draftProfileName, setDraftProfileName] = useState("");
  const [isSavingName, setIsSavingName] = useState(false);

  const [releaseTarget, setReleaseTarget] = useState<Deal | null>(null);
  const [releasePin, setReleasePin] = useState("");
  const [releaseError, setReleaseError] = useState("");
  const [isReleasing, setIsReleasing] = useState(false);

  const [disputeTarget, setDisputeTarget] = useState<Deal | null>(null);
  const [disputeReason, setDisputeReason] = useState("");
  const [disputeError, setDisputeError] = useState("");
  const [isOpeningDispute, setIsOpeningDispute] = useState(false);

  const [dispatchNotice, setDispatchNotice] = useState<DispatchNotice | null>(null);

  const [toast, setToast] = useState<{ message: string; tone: ToastTone }>({
    message: "",
    tone: "success",
  });
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerToast = useCallback((message: string, tone: ToastTone = "success") => {
    setToast({ message, tone });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast({ message: "", tone }), tone === "error" ? 4200 : 3200);
  }, []);
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  const applyDeals = useCallback((all: Deal[]) => {
    const { active, finished } = splitDeals(all);
    setDeals(active);
    setFinishedDeals(finished);
    setDesktopSelectedDealId((previous) => {
      if (previous && all.some((deal) => deal.id === previous)) return previous;
      return active[0]?.id ?? finished[0]?.id ?? null;
    });
  }, []);

  const fetchDashboard = useCallback(async (): Promise<{ account: ApiUser; adapted: Deal[] }> => {
    const [meResponse, escrowResponse] = await Promise.all([api.me(), api.listEscrows(100)]);
    const currentUser = meResponse.data;
    return {
      account: currentUser,
      adapted: escrowResponse.data.map((deal) => adaptDeal(deal, currentUser)),
    };
  }, []);

  const loadDeals = useCallback(
    async (mode: "initial" | "refresh") => {
      if (mode === "initial") setIsInitialLoading(true);
      else setIsRefreshing(true);
      setLoadError("");

      try {
        const { account, adapted } = await fetchDashboard();
        setUser(account);
        applyDeals(adapted);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          router.replace("/login");
          return;
        }
        const message = error instanceof Error ? error.message : "Could not load your dashboard.";
        setLoadError(message);
      } finally {
        setIsInitialLoading(false);
        setIsRefreshing(false);
      }
    },
    [applyDeals, fetchDashboard, router],
  );

  useEffect(() => {
    let cancelled = false;

    async function loadInitial() {
      try {
        const { account, adapted } = await fetchDashboard();
        if (cancelled) return;
        setUser(account);
        applyDeals(adapted);
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          router.replace("/login");
          return;
        }
        setLoadError(error instanceof Error ? error.message : "Could not load your dashboard.");
      } finally {
        if (!cancelled) setIsInitialLoading(false);
      }
    }

    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, [applyDeals, fetchDashboard, router]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function loadReports() {
      try {
        const response = await api.recentReports(controller.signal);
        if (cancelled) return;
        setRecentReports(response.data.map(adaptScamReport));
        setReportsError("");
      } catch (error) {
        if (cancelled || controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) return;
        setReportsError(error instanceof Error ? error.message : "Could not load recent reports.");
      } finally {
        if (!cancelled) setReportsLoading(false);
      }
    }

    void loadReports();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [reportsReloadKey]);

  // Debounced seller phone lookup against the backend Crowd Scammer Ledger.
  useEffect(() => {
    const value = digitsOnly(sellerSearchPhone);
    const controller = new AbortController();

    if (value.length < 7) {
      const idleTimer = setTimeout(() => setSellerCheck(IDLE_CHECK), 0);
      return () => {
        clearTimeout(idleTimer);
        controller.abort();
      };
    }

    const timer = setTimeout(async () => {
      setSellerCheck({ status: "checking", query: value, error: "", result: null });
      try {
        const response = await api.checkIndicator(value, controller.signal);
        if (controller.signal.aborted) return;
        setSellerCheck({
          status: "done",
          query: value,
          error: "",
          result: adaptCheckResult(response.data),
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        setSellerCheck({
          status: "error",
          query: value,
          error: error instanceof Error ? error.message : "Could not check the scam ledger.",
          result: null,
        });
      }
    }, 450);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [sellerSearchPhone, checkNonce]);

  const accountPhone = user?.phone || user?.whatsappId || "";
  const profileName = user?.fullName?.trim() || user?.username || "Your account";
  let memberSince = "";
  if (user?.createdAt) {
    const created = new Date(user.createdAt);
    if (!Number.isNaN(created.getTime())) {
      memberSince = new Intl.DateTimeFormat("en-NG", { month: "short", year: "numeric" }).format(created);
    }
  }

  const allDeals = useMemo(() => [...deals, ...finishedDeals], [deals, finishedDeals]);
  const heldTotal = useMemo(() => computeHeldTotal(deals), [deals]);
  const waitingOnYouDeals = useMemo(() => deals.filter((deal) => Boolean(deal.waitingActionText)), [deals]);

  const filteredActiveDeals = useMemo(() => {
    if (dealsFilter === "Buying") return deals.filter((deal) => deal.role === "buying");
    if (dealsFilter === "Selling") return deals.filter((deal) => deal.role === "selling");
    return deals;
  }, [deals, dealsFilter]);

  const mobileActiveDeal = useMemo(
    () => allDeals.find((deal) => deal.id === mobileOpenDealId) ?? null,
    [allDeals, mobileOpenDealId],
  );

  const desktopActiveDeal = useMemo(
    () =>
      allDeals.find((deal) => deal.id === desktopSelectedDealId) ??
      deals[0] ??
      finishedDeals[0] ??
      null,
    [allDeals, deals, finishedDeals, desktopSelectedDealId],
  );

  const boughtSafelyCount = useMemo(
    () => finishedDeals.filter((deal) => deal.role === "buying" && deal.backendStatus === "RELEASED").length,
    [finishedDeals],
  );
  const soldAndPaidCount = useMemo(
    () => finishedDeals.filter((deal) => deal.role === "selling" && deal.backendStatus === "RELEASED").length,
    [finishedDeals],
  );
  const disputesCount = useMemo(
    () => allDeals.filter((deal) => Boolean(deal.disputeStatus)).length,
    [allDeals],
  );

  const handleSelectDeal = useCallback((dealId: string) => {
    setDesktopSelectedDealId(dealId);
    if (window.innerWidth < 768) setMobileOpenDealId(dealId);
  }, []);

  const handleNavigate = useCallback((tab: TabId) => {
    setActiveTab(tab);
    setMobileOpenDealId(null);
  }, []);

  const handleOpenAddEvidence = useCallback(() => {
    setEvidenceError("");
    setIsAddEvidenceOpen(true);
  }, []);

  const amountNumber = Number(newDealAmount.replace(/[^0-9]/g, ""));
  const isNewDealReady =
    newDealItem.trim().length >= 2 &&
    digitsOnly(newDealPhone).length >= 10 &&
    amountNumber >= 500 &&
    Boolean(accountPhone);

  const handleStartNewDeal = async (e: FormEvent) => {
    e.preventDefault();
    if (!isNewDealReady || isCreatingDeal || !accountPhone) return;

    setNewDealError("");
    setIsCreatingDeal(true);
    try {
      const response = await api.createEscrow(
        {
          buyerPhone: accountPhone,
          sellerPhone: digitsOnly(newDealPhone),
          itemTitle: newDealItem.trim(),
          itemAmount: amountNumber,
        },
        newIdempotencyKey(),
      );
      const created = response.data;

      setNewDealItem("");
      setNewDealPhone("");
      setNewDealAmount("");
      setIsNewDealOpen(false);
      setActiveTab("Deals");
      setDesktopSelectedDealId(created.reference);
      await loadDeals("refresh");
      setDesktopSelectedDealId(created.reference);

      const message = created.virtualAccountNo
        ? `${created.orderTag} created — pay ${formatNaira(Number(created.totalAmount))} into ${created.virtualBankName || "your payment account"} ${created.virtualAccountNo}`
        : response.message || `${created.orderTag} created`;
      triggerToast(message);
    } catch (error) {
      setNewDealError(error instanceof Error ? error.message : "Could not create the deal.");
    } finally {
      setIsCreatingDeal(false);
    }
  };

  const handleDispatchDeal = useCallback(
    async (deal: Deal) => {
      if (dealActionKey) return;
      setDealActionKey(`dispatch:${deal.id}`);
      try {
        const response = await api.dispatchEscrow(deal.reference);
        const dispatched = response.data;
        setDispatchNotice({
          orderTag: dispatched.deal.orderTag,
          riderDeliveryCode: dispatched.riderDeliveryCode,
          windowHours: dispatched.windowHours,
          autoReleaseAt: dispatched.deal.autoReleaseAt,
        });
        await loadDeals("refresh");
        triggerToast(`${dispatched.deal.orderTag} marked as shipped`);
      } catch (error) {
        triggerToast(error instanceof Error ? error.message : "Could not mark the deal as shipped.", "error");
      } finally {
        setDealActionKey("");
      }
    },
    [dealActionKey, loadDeals, triggerToast],
  );

  const handleReleaseClick = useCallback((deal: Deal) => {
    setReleaseTarget(deal);
    setReleasePin("");
    setReleaseError("");
  }, []);

  const handleReleaseSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!releaseTarget || releasePin.length !== 4 || isReleasing) return;

    setIsReleasing(true);
    setReleaseError("");
    const reference = releaseTarget.reference;
    try {
      const response = await api.releaseEscrow(reference, releasePin);
      setReleaseTarget(null);
      setReleasePin("");
      if (mobileOpenDealId === reference) setMobileOpenDealId(null);
      await loadDeals("refresh");
      const payoutStatus = response.data.payout?.status;
      triggerToast(
        payoutStatus === "SUCCESS"
          ? `Funds released to seller — receipt ${response.data.receiptNumber}`
          : `Release approved — the bank is confirming the payout (receipt ${response.data.receiptNumber})`,
      );
    } catch (error) {
      setReleaseError(error instanceof Error ? error.message : "Could not release the funds.");
    } finally {
      setIsReleasing(false);
    }
  };

  const handleOpenDisputeClick = useCallback((deal: Deal) => {
    setDisputeTarget(deal);
    setDisputeReason("");
    setDisputeError("");
  }, []);

  const handleDisputeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!disputeTarget || disputeReason.trim().length < 5 || isOpeningDispute) return;
    if (!accountPhone) {
      setDisputeError("Add a WhatsApp number to your account before opening a dispute.");
      return;
    }

    setIsOpeningDispute(true);
    setDisputeError("");
    try {
      const response = await api.raiseDispute({
        dealReference: disputeTarget.reference,
        raisedByPhone: accountPhone,
        reason: disputeReason.trim(),
      });
      setDisputeTarget(null);
      setDisputeReason("");
      setDisputeError("");
      await loadDeals("refresh");
      triggerToast(response.message || "Dispute opened — funds frozen for review");
    } catch (error) {
      setDisputeError(error instanceof Error ? error.message : "Could not open the dispute.");
    } finally {
      setIsOpeningDispute(false);
    }
  };

  const handlePostEvidence = async (e: FormEvent) => {
    e.preventDefault();
    const targetDeal = mobileActiveDeal ?? desktopActiveDeal;
    if (!targetDeal || evidenceNote.trim().length < 2 || isPostingEvidence) return;

    setIsPostingEvidence(true);
    setEvidenceError("");
    try {
      const response = await api.submitDisputeEvidence(targetDeal.reference, {
        note: evidenceNote.trim(),
        mediaType: evidencePhotoType,
      });
      setEvidenceNote("");
      setIsAddEvidenceOpen(false);
      await loadDeals("refresh");
      triggerToast(response.message || "Evidence added to dispute file");
    } catch (error) {
      setEvidenceError(error instanceof Error ? error.message : "Could not submit evidence.");
    } finally {
      setIsPostingEvidence(false);
    }
  };

  const isReportReady = digitsOnly(reportPhone).length >= 7 && reportReason.trim().length >= 5;

  const handleSendScamReport = async (e: FormEvent) => {
    e.preventDefault();
    if (!isReportReady || isReporting) return;

    setIsReporting(true);
    setReportError("");
    try {
      const response = await api.reportScammer({
        value: digitsOnly(reportPhone),
        reason: reportReason.trim(),
        reportedName: reportAlias.trim() || undefined,
      });
      setReportPhone("");
      setReportAlias("");
      setReportReason("");
      setIsReportScamOpen(false);
      setReportsLoading(true);
      setReportsReloadKey((key) => key + 1);
      setCheckNonce((nonce) => nonce + 1);
      triggerToast(response.message || "Scam report submitted to community registry");
    } catch (error) {
      setReportError(error instanceof Error ? error.message : "Could not submit the report.");
    } finally {
      setIsReporting(false);
    }
  };

  const handleSaveProfileName = async () => {
    const nextName = draftProfileName.trim();
    if (nextName.length < 2 || isSavingName) return;

    setIsSavingName(true);
    try {
      await api.updateProfile(nextName);
      setUser((current) => (current ? { ...current, fullName: nextName } : current));
      setIsEditingName(false);
      triggerToast("Display name updated");
    } catch (error) {
      triggerToast(error instanceof Error ? error.message : "Could not update display name.", "error");
    } finally {
      setIsSavingName(false);
    }
  };

  const handleLogout = useCallback(async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);

    try {
      await fetch("/api/backend/auth/logout", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      });
    } catch {
      // The session may already be gone; still return to the login screen.
    } finally {
      router.replace("/login");
    }
  }, [isLoggingOut, router]);

  if (isInitialLoading && !user) {
    return (
      <div className="flex min-h-dvh flex-1 items-center justify-center bg-base px-5 text-fg">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-accent/30 bg-accent/15 text-accent">
            <ShieldCheck className="h-6 w-6" strokeWidth={2.2} />
          </span>
          <p className="flex items-center gap-2 text-[14px] text-fg-muted" role="status">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading your deals…
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-dvh flex-1 items-center justify-center bg-base px-5 text-fg">
        <div className="w-full max-w-sm rounded-2xl border border-edge bg-surface p-6 text-center">
          <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-danger/30 bg-danger/10 text-danger">
            <AlertCircle className="h-6 w-6" />
          </span>
          <h1 className="mt-4 text-[18px] font-bold text-fg">Couldn&apos;t load your dashboard</h1>
          <p className="mt-1.5 text-[13px] leading-relaxed text-fg-muted">
            {loadError || "Check your connection and try again."}
          </p>
          <button
            type="button"
            onClick={() => void loadDeals("initial")}
            className="mt-5 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-[14px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.99]"
          >
            <RefreshCw className="h-4 w-4" />
            Try again
          </button>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="mt-2 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-edge bg-surface-2 px-4 py-2.5 text-[13px] font-semibold text-fg-muted transition hover:text-fg"
          >
            <LogOut className="h-4 w-4" />
            Back to login
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh w-full flex-col bg-base text-fg antialiased selection:bg-accent/30 selection:text-accent md:flex-row">
      <Toast message={toast.message} tone={toast.tone} />

      <DesktopSidebar
        activeTab={activeTab}
        dealCount={deals.length}
        profileName={profileName}
        onNavigate={handleNavigate}
        onNewDeal={() => {
          setNewDealError("");
          setIsNewDealOpen(true);
        }}
      />

      <div className="flex min-h-dvh w-full flex-1 flex-col md:pl-[250px]">
        {mobileActiveDeal ? (
          <MobileDealView
            deal={mobileActiveDeal}
            busyKey={dealActionKey}
            onBack={() => setMobileOpenDealId(null)}
            onDispatch={handleDispatchDeal}
            onRelease={handleReleaseClick}
            onOpenDispute={handleOpenDisputeClick}
            onAddEvidence={handleOpenAddEvidence}
          />
        ) : (
          <>
            {activeTab === "Deals" && (
              <DealsView
                deals={deals}
                finishedDeals={finishedDeals}
                waitingOnYouDeals={waitingOnYouDeals}
                filteredDeals={filteredActiveDeals}
                filter={dealsFilter}
                onFilterChange={setDealsFilter}
                onClearFilter={() => setDealsFilter("All")}
                heldTotal={heldTotal}
                isRefreshing={isRefreshing}
                onRefresh={() => void loadDeals("refresh")}
                loadError={loadError}
                activeDeal={desktopActiveDeal}
                busyKey={dealActionKey}
                onSelectDeal={handleSelectDeal}
                onDispatch={handleDispatchDeal}
                onRelease={handleReleaseClick}
                onOpenDispute={handleOpenDisputeClick}
                onAddEvidence={handleOpenAddEvidence}
                onNewDeal={() => {
                  setNewDealError("");
                  setIsNewDealOpen(true);
                }}
              />
            )}

            {activeTab === "Check" && (
              <CheckSellerView
                query={sellerSearchPhone}
                onQueryChange={setSellerSearchPhone}
                check={sellerCheck}
                reports={recentReports}
                reportsLoading={reportsLoading}
                reportsError={reportsError}
                onRetryReports={() => {
                  setReportsLoading(true);
                  setReportsError("");
                  setReportsReloadKey((key) => key + 1);
                }}
                onReportScam={() => {
                  setReportError("");
                  setIsReportScamOpen(true);
                }}
              />
            )}

            {activeTab === "Profile" && (
              <ProfileView
                profileName={profileName}
                username={user.username}
                phone={accountPhone || null}
                tier={user.tier}
                hasReleasePin={user.hasReleasePin}
                memberSince={memberSince}
                isEditingName={isEditingName}
                draftName={draftProfileName}
                isSavingName={isSavingName}
                onDraftChange={setDraftProfileName}
                onStartEdit={() => {
                  setDraftProfileName(profileName);
                  setIsEditingName(true);
                }}
                onSaveEdit={() => void handleSaveProfileName()}
                onCancelEdit={() => setIsEditingName(false)}
                boughtSafelyCount={boughtSafelyCount}
                soldAndPaidCount={soldAndPaidCount}
                disputesCount={disputesCount}
                onLogout={() => void handleLogout()}
                loggingOut={isLoggingOut}
              />
            )}

            <MobileChrome
              activeTab={activeTab}
              onNavigate={handleNavigate}
              onNewDeal={() => {
                setNewDealError("");
                setIsNewDealOpen(true);
              }}
            />
          </>
        )}
      </div>

      <NewDealModal
        open={isNewDealOpen}
        onClose={() => {
          if (!isCreatingDeal) setIsNewDealOpen(false);
        }}
        onSubmit={handleStartNewDeal}
        item={newDealItem}
        onItemChange={setNewDealItem}
        phone={newDealPhone}
        onPhoneChange={setNewDealPhone}
        amount={newDealAmount}
        onAmountChange={setNewDealAmount}
        buyerPhone={accountPhone}
        isReady={isNewDealReady}
        isSubmitting={isCreatingDeal}
        error={newDealError}
      />

      <ReportScamModal
        open={isReportScamOpen}
        onClose={() => {
          if (!isReporting) setIsReportScamOpen(false);
        }}
        onSubmit={handleSendScamReport}
        phone={reportPhone}
        onPhoneChange={setReportPhone}
        alias={reportAlias}
        onAliasChange={setReportAlias}
        reason={reportReason}
        onReasonChange={setReportReason}
        isReady={isReportReady}
        isSubmitting={isReporting}
        error={reportError}
      />

      <AddEvidenceModal
        open={isAddEvidenceOpen}
        onClose={() => {
          if (!isPostingEvidence) setIsAddEvidenceOpen(false);
        }}
        onSubmit={handlePostEvidence}
        photoType={evidencePhotoType}
        onPhotoTypeChange={setEvidencePhotoType}
        note={evidenceNote}
        onNoteChange={setEvidenceNote}
        isSubmitting={isPostingEvidence}
        error={evidenceError}
      />

      <ReleasePinModal
        open={Boolean(releaseTarget)}
        onClose={() => {
          if (!isReleasing) {
            setReleaseTarget(null);
            setReleaseError("");
          }
        }}
        onSubmit={handleReleaseSubmit}
        pin={releasePin}
        onPinChange={(value) => {
          setReleasePin(value);
          setReleaseError("");
        }}
        dealTitle={releaseTarget?.title ?? ""}
        orderTag={releaseTarget?.orderTag ?? ""}
        sellerPayout={releaseTarget ? releaseTarget.amount + releaseTarget.deliveryFee : 0}
        error={releaseError}
        isSubmitting={isReleasing}
      />

      <DisputeModal
        open={Boolean(disputeTarget)}
        onClose={() => {
          if (!isOpeningDispute) {
            setDisputeTarget(null);
            setDisputeError("");
          }
        }}
        onSubmit={handleDisputeSubmit}
        dealTitle={disputeTarget?.title ?? ""}
        orderTag={disputeTarget?.orderTag ?? ""}
        reason={disputeReason}
        onReasonChange={(value) => {
          setDisputeReason(value);
          setDisputeError("");
        }}
        error={disputeError}
        isSubmitting={isOpeningDispute}
      />

      <DispatchNoticeModal notice={dispatchNotice} onClose={() => setDispatchNotice(null)} />
    </div>
  );
}
