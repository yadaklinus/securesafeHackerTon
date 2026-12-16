/**
 * Typed client for the SecureShip Express API.
 *
 * Every call goes through the same-origin `/api/backend` proxy, which forwards
 * the HttpOnly session cookies and `Set-Cookie` responses. A single silent
 * refresh is attempted when an access token has expired.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly payload: unknown;

  constructor(message: string, status: number, payload: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

export interface ApiEnvelope<T> {
  status: string;
  message?: string;
  data: T;
  pagination?: {
    hasMore: boolean;
    nextCursor: string | null;
  };
}

export interface ApiDealParty {
  id: string;
  username: string;
  fullName: string | null;
  phone: string | null;
}

export type EscrowStatus =
  | "INITIATED"
  | "VENDOR_CONFIRMED"
  | "PENDING_FUNDING"
  | "PARTIALLY_FUNDED"
  | "SETTLED_LOCKED"
  | "DISPATCHED"
  | "RELEASE_PENDING"
  | "RELEASED"
  | "DISPUTED"
  | "REFUND_PENDING"
  | "REFUNDED"
  | "EXPIRED"
  | "CANCELLED";

export interface ApiDisputeEvidence {
  id: string;
  authorId: string | null;
  authorRole: "BUYER" | "SELLER" | "ADMIN" | string;
  note: string;
  mediaType: string | null;
  createdAt: string;
}

export interface ApiDispute {
  id: string;
  dealId: string;
  raisedByPhone: string;
  reason: string;
  evidenceMediaId: string | null;
  status:
    | "OPEN"
    | "EVIDENCE_SUBMITTED"
    | "RETURN_PENDING"
    | "RESOLVED_REFUND"
    | "RESOLVED_PAYOUT"
    | string;
  resolutionNotes: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  evidence?: ApiDisputeEvidence[];
}

export interface ApiEscrowDeal {
  id: string;
  reference: string;
  orderTag: string;
  buyerId: string | null;
  sellerId: string | null;
  buyerPhone: string;
  sellerPhone: string;
  itemTitle: string;
  category: string;
  status: EscrowStatus;
  payoutStatus?: "NOT_STARTED" | "PENDING" | "PROCESSING" | "SUCCESS" | "FAILED" | "BLOCKED" | null;
  payoutReceiptNumber?: string | null;
  payoutCompletedAt?: string | null;
  refundStatus?: "NONE" | "PENDING" | "PROCESSING" | "SUCCESS" | "FAILED" | null;
  refundCompletedAt?: string | null;
  itemAmount: string | number;
  deliveryFee: string | number;
  platformFee: string | number;
  totalAmount: string | number;
  amountFunded: string | number;
  paymentProvider: string | null;
  virtualAccountNo: string | null;
  virtualBankName: string | null;
  externalReference: string | null;
  dispatchedAt: string | null;
  riderArrivedAt: string | null;
  riderDeliveredAt: string | null;
  autoReleaseAt: string | null;
  disputeProofDeadline: string | null;
  fundingExpiresAt: string | null;
  settledAt: string | null;
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
  metadata?: Record<string, unknown> | null;
  buyer?: ApiDealParty | null;
  seller?: ApiDealParty | null;
  dispute?: ApiDispute | null;
}

export interface ApiUser {
  id: string;
  username: string;
  email: string;
  phone: string | null;
  whatsappId: string | null;
  fullName: string | null;
  tier: string;
  phoneRotationCount: number;
  createdAt: string;
  hasReleasePin: boolean;
  vendorProfile: {
    vendorCode: string;
    businessName: string | null;
    trustScore: string | number;
    verificationLevel: string;
    completedDeals: number;
  } | null;
}

export interface ApiScamReport {
  id: string;
  indicatorType: string;
  indicatorHash?: string;
  maskedValue: string;
  reportedName?: string | null;
  reason: string;
  reportCount: number;
  verifiedCount?: number;
  unverifiedCount?: number;
  isConfirmed?: boolean;
  createdAt?: string;
}

export interface ApiScamCheck {
  flagged: boolean;
  verifiedFlagged?: boolean;
  hasUnverifiedWarnings?: boolean;
  report: ApiScamReport | null;
}

export interface CreateEscrowInput {
  buyerPhone: string;
  sellerPhone: string;
  itemTitle: string;
  itemAmount: number;
  deliveryFee?: number;
  category?: "FOOD" | "GADGET" | "HOSTEL" | "AGRO" | "GENERAL";
  autoProvisionAccount?: boolean;
}

export interface ReleaseEscrowResult {
  deal: ApiEscrowDeal;
  receiptNumber: string;
  sellerPayoutAmount: number;
  payout?: {
    success: boolean;
    transferReference: string;
    status: string;
  };
}

export interface DispatchResult {
  deal: ApiEscrowDeal;
  riderDeliveryCode: string;
  windowHours: number;
}

type ApiRequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Set false for endpoints that must not silently refresh (e.g. auth/me loops). */
  retryAuth?: boolean;
};

let refreshInFlight: Promise<boolean> | null = null;

/**
 * Rotating refresh tokens reject concurrent use, so every 401 in this tab
 * shares one in-flight refresh instead of racing to spend the same cookie.
 */
function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const response = await fetch("/api/backend/auth/refresh", {
          method: "POST",
          credentials: "include",
          cache: "no-store",
        });
        return response.ok;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

function parseJsonSafely(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<ApiEnvelope<T>> {
  const { method = "GET", body, idempotencyKey, signal, retryAuth = true } = options;

  const send = async (): Promise<Response> => {
    const headers = new Headers();
    if (body !== undefined) headers.set("content-type", "application/json");
    if (idempotencyKey) headers.set("x-idempotency-key", idempotencyKey);

    return fetch(`/api/backend/${path}`, {
      method,
      credentials: "include",
      cache: "no-store",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  };

  let response = await send();
  if (response.status === 401 && retryAuth) {
    const refreshed = await refreshSession();
    if (refreshed) response = await send();
  }

  const payload = parseJsonSafely(await response.text());
  const message =
    payload && typeof payload === "object" && "message" in payload && typeof payload.message === "string"
      ? payload.message
      : `Request failed (${response.status}).`;

  if (!response.ok) {
    throw new ApiError(message, response.status, payload);
  }

  return payload as ApiEnvelope<T>;
}

export const api = {
  me(signal?: AbortSignal) {
    return apiRequest<ApiUser>("auth/me", { signal });
  },

  updateProfile(fullName: string) {
    return apiRequest<{ id: string; username: string; fullName: string | null }>("auth/profile", {
      method: "PATCH",
      body: { fullName },
    });
  },

  listEscrows(limit = 100) {
    return apiRequest<ApiEscrowDeal[]>(`escrow?limit=${limit}`);
  },

  createEscrow(input: CreateEscrowInput, idempotencyKey: string) {
    return apiRequest<ApiEscrowDeal>("escrow", {
      method: "POST",
      body: { ...input, deliveryFee: input.deliveryFee ?? 0 },
      idempotencyKey,
    });
  },

  releaseEscrow(reference: string, pin: string) {
    return apiRequest<ReleaseEscrowResult>(`escrow/${encodeURIComponent(reference)}/release`, {
      method: "POST",
      body: { pin },
    });
  },

  dispatchEscrow(reference: string) {
    return apiRequest<DispatchResult>(`dispute/deals/${encodeURIComponent(reference)}/dispatch`, {
      method: "POST",
      body: {},
    });
  },

  raiseDispute(input: { dealReference: string; raisedByPhone: string; reason: string }) {
    return apiRequest<{ deal: ApiEscrowDeal; dispute: ApiDispute }>("dispute", {
      method: "POST",
      body: input,
    });
  },

  submitDisputeEvidence(reference: string, input: { note: string; mediaType?: "crack" | "bubblewrap" | "photo" }) {
    return apiRequest<ApiDisputeEvidence>(`dispute/deals/${encodeURIComponent(reference)}/evidence`, {
      method: "POST",
      body: input,
    });
  },

  checkIndicator(value: string, signal?: AbortSignal) {
    return apiRequest<ApiScamCheck>("forensics/check-indicator", {
      method: "POST",
      body: { indicatorType: "PHONE", value },
      signal,
    });
  },

  recentReports(signal?: AbortSignal) {
    return apiRequest<ApiScamReport[]>("forensics/reports/recent?limit=10", { signal });
  },

  reportScammer(input: { value: string; reason: string; reportedName?: string }) {
    return apiRequest<ApiScamReport>("forensics/report", {
      method: "POST",
      body: { indicatorType: "PHONE", ...input },
    });
  },
};
