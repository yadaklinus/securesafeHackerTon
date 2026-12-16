import type {
  ApiDisputeEvidence,
  ApiEscrowDeal,
  ApiScamCheck,
  ApiScamReport,
  ApiUser,
  EscrowStatus,
} from "./api";
import type {
  Deal,
  DealRole,
  DealStatus,
  EvidencePhotoType,
  ScamReport,
  TimelineStep,
} from "@/components/dashboard/types";
import { thumbnailForTitle } from "./deals";

function toNumber(value: string | number | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatTimestamp(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

/** Compare Nigerian numbers stored as `0803…` and `234803…`. */
export function samePhone(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  const left = a.replace(/\D/g, "");
  const right = b.replace(/\D/g, "");
  if (!left || !right) return false;
  const tail = (value: string) => (value.length > 10 ? value.slice(-10) : value);
  return tail(left) === tail(right);
}

export function resolveDealRole(deal: ApiEscrowDeal, user: ApiUser): DealRole {
  if (deal.buyerId && deal.buyerId === user.id) return "buying";
  if (deal.sellerId && deal.sellerId === user.id) return "selling";

  const accountPhones = [user.phone, user.whatsappId].filter(Boolean) as string[];
  for (const phone of accountPhones) {
    if (samePhone(phone, deal.buyerPhone)) return "buying";
    if (samePhone(phone, deal.sellerPhone)) return "selling";
  }
  return "buying";
}

function mapStatus(status: EscrowStatus): DealStatus {
  switch (status) {
    case "INITIATED":
      return "Awaiting confirmation";
    case "VENDOR_CONFIRMED":
    case "PENDING_FUNDING":
    case "PARTIALLY_FUNDED":
      return "Awaiting payment";
    case "SETTLED_LOCKED":
      return "Paid, held";
    case "DISPATCHED":
      return "Shipped";
    case "RELEASE_PENDING":
      return "Releasing";
    case "DISPUTED":
      return "Disputed";
    case "RELEASED":
      return "Released";
    case "REFUND_PENDING":
      return "Refund processing";
    case "REFUNDED":
      return "Refunded";
    case "EXPIRED":
      return "Expired";
    case "CANCELLED":
      return "Cancelled";
    default:
      return "Awaiting payment";
  }
}

function awaitingAction(deal: ApiEscrowDeal, role: DealRole): string | null {
  switch (deal.status) {
    case "INITIATED":
      return role === "selling" ? "Confirm the price on WhatsApp" : null;
    case "PENDING_FUNDING":
    case "PARTIALLY_FUNDED":
      return role === "buying" ? "Pay into the held account" : null;
    case "SETTLED_LOCKED":
      return role === "selling" ? "Ship the item" : null;
    case "DISPATCHED":
      return role === "buying" ? "Confirm when it arrives" : null;
    case "DISPUTED":
      return "Add dispute evidence";
    default:
      return null;
  }
}

function fundedStepState(deal: ApiEscrowDeal): boolean {
  if (deal.settledAt) return true;
  return [
    "SETTLED_LOCKED",
    "DISPATCHED",
    "RELEASE_PENDING",
    "RELEASED",
    "DISPUTED",
    "REFUND_PENDING",
    "REFUNDED",
  ].includes(deal.status);
}

function buildTimeline(deal: ApiEscrowDeal, role: DealRole): TimelineStep[] {
  const steps: TimelineStep[] = [
    {
      title: "Deal started",
      subtitle: "Seller checked against scam reports",
      time: formatTimestamp(deal.createdAt),
      state: "done",
    },
    {
      title: "Paid and held",
      subtitle: fundedStepState(deal)
        ? "Money held by the payment processor"
        : role === "buying"
          ? "Pay into the single-use account"
          : "Waiting for the buyer to fund the account",
      time: formatTimestamp(deal.settledAt),
      state: fundedStepState(deal) ? "done" : "pending",
    },
    {
      title: "Shipped",
      subtitle: deal.dispatchedAt
        ? "Rider handover code generated · On its way to the buyer"
        : role === "selling"
          ? "Share the rider handover code when dispatching"
          : "On its way to the buyer",
      time: formatTimestamp(deal.dispatchedAt),
      state: deal.dispatchedAt ? "done" : "pending",
    },
  ];

  if (deal.status === "DISPUTED") {
    steps.push({
      title: "Disputed",
      subtitle: "SecureShip is reviewing both sides",
      subtitleEmerald: true,
      time: formatTimestamp(deal.dispute?.createdAt),
      state: "disputed",
    });
  }

  if (deal.status === "REFUNDED") {
    steps.push({
      title: "Refunded to buyer",
      subtitle: "The payment processor returned the escrowed funds",
      time: formatTimestamp(deal.updatedAt),
      state: "done",
    });
  } else if (deal.status === "REFUND_PENDING") {
    steps.push({
      title: "Refund processing",
      subtitle: "Refund submitted; waiting for the processor to confirm the money returned",
      time: formatTimestamp(deal.updatedAt),
      state: "pending",
    });
  } else if (deal.status === "CANCELLED") {
    steps.push({
      title: "Deal cancelled",
      subtitle: "This deal was cancelled before any money moved",
      time: formatTimestamp(deal.updatedAt),
      state: "done",
    });
  } else if (deal.status === "EXPIRED") {
    steps.push({
      title: "Funding window expired",
      subtitle: "The payment account expired and no funds were taken",
      time: formatTimestamp(deal.updatedAt),
      state: "done",
    });
  } else if (deal.status === "RELEASE_PENDING") {
    steps.push({
      title: "Release approved",
      subtitle: "The bank is confirming the transfer to the seller",
      time: formatTimestamp(deal.releasedAt),
      state: "pending",
    });
  } else {
    steps.push({
      title: "Delivered and released",
      subtitle:
        deal.status === "RELEASED"
          ? "Funds released to the seller"
          : "Buyer confirms delivery with their release PIN",
      time: formatTimestamp(deal.releasedAt),
      state: deal.status === "RELEASED" ? "done" : "pending",
    });
  }

  return steps;
}

function adaptEvidence(
  evidence: ApiDisputeEvidence,
  role: DealRole,
  counterparty: string,
): {
  id: string;
  author: string;
  text: string;
  photoType: EvidencePhotoType;
} {
  const youRole = role === "buying" ? "BUYER" : "SELLER";
  const author =
    evidence.authorRole === youRole
      ? "You"
      : evidence.authorRole === "ADMIN"
        ? "SecureShip mediator"
        : counterparty;

  return {
    id: evidence.id,
    author,
    text: evidence.note,
    photoType: evidence.mediaType === "bubblewrap" ? "bubblewrap" : "crack",
  };
}

function counterpartyFor(deal: ApiEscrowDeal, role: DealRole): { name: string; phone: string } {
  if (role === "buying") {
    return {
      name: deal.seller?.fullName || deal.seller?.username || deal.sellerPhone,
      phone: deal.seller?.phone || deal.sellerPhone,
    };
  }
  return {
    name: deal.buyer?.fullName || deal.buyer?.username || deal.buyerPhone,
    phone: deal.buyer?.phone || deal.buyerPhone,
  };
}

export function adaptDeal(deal: ApiEscrowDeal, user: ApiUser): Deal {
  const role = resolveDealRole(deal, user);
  const counterparty = counterpartyFor(deal, role);
  const evidence = (deal.dispute?.evidence ?? []).map((item) => adaptEvidence(item, role, counterparty.name));

  return {
    id: deal.reference,
    reference: deal.reference,
    orderTag: deal.orderTag,
    title: deal.itemTitle,
    role,
    counterparty: counterparty.name,
    counterpartyPhone: counterparty.phone,
    amount: toNumber(deal.itemAmount),
    deliveryFee: toNumber(deal.deliveryFee),
    platformFee: toNumber(deal.platformFee),
    totalAmount: toNumber(deal.totalAmount),
    amountFunded: toNumber(deal.amountFunded),
    status: mapStatus(deal.status),
    backendStatus: deal.status,
    isDisputed: deal.status === "DISPUTED",
    thumbnail: thumbnailForTitle(deal.itemTitle),
    waitingActionText: awaitingAction(deal, role),
    timeline: buildTimeline(deal, role),
    disputeSummary: deal.dispute?.reason ?? "",
    disputeStatus: deal.dispute?.status ?? null,
    evidence,
    virtualAccountNo: deal.virtualAccountNo,
    virtualBankName: deal.virtualBankName,
    paymentProvider: deal.paymentProvider,
    fundingExpiresAt: deal.fundingExpiresAt,
    autoReleaseAt: deal.autoReleaseAt,
    settledAt: deal.settledAt,
    releasedAt: deal.releasedAt,
    createdAt: deal.createdAt,
    canDispatch: role === "selling" && deal.status === "SETTLED_LOCKED",
    canRelease: role === "buying" && deal.status === "DISPATCHED",
    canDispute: deal.status === "SETTLED_LOCKED" || deal.status === "DISPATCHED",
    canAddEvidence: deal.status === "DISPUTED",
  };
}

export function adaptCheckResult(check: ApiScamCheck): {
  flagged: boolean;
  hasUnverifiedWarnings: boolean;
  report: ScamReport | null;
} {
  return {
    flagged: check.flagged,
    hasUnverifiedWarnings: Boolean(check.hasUnverifiedWarnings),
    report: check.report ? adaptScamReport(check.report) : null,
  };
}

export function adaptScamReport(report: ApiScamReport): ScamReport {
  return {
    id: report.id,
    phone: report.maskedValue,
    name: report.reportedName?.trim() || "Unverified vendor",
    description: report.reason,
    reportCount: report.reportCount,
    isConfirmed: Boolean(report.isConfirmed),
  };
}

export const FINISHED_STATUSES: DealStatus[] = ["Released", "Refunded", "Expired", "Cancelled"];

export function splitDeals(deals: Deal[]): { active: Deal[]; finished: Deal[] } {
  return {
    active: deals.filter((deal) => !FINISHED_STATUSES.includes(deal.status)),
    finished: deals.filter((deal) => FINISHED_STATUSES.includes(deal.status)),
  };
}

export function heldTotal(deals: Deal[]): number {
  return deals
    .filter((deal) =>
      ["SETTLED_LOCKED", "DISPATCHED", "DISPUTED", "RELEASE_PENDING", "REFUND_PENDING"].includes(
        deal.backendStatus,
      ),
    )
    .reduce((total, deal) => total + deal.totalAmount, 0);
}
