export type TabId = "Deals" | "Check" | "Profile";
export type DealsFilter = "All" | "Buying" | "Selling";
export type DealRole = "buying" | "selling";
export type ThumbnailType = "ps5" | "nike" | "iphone" | "laptop";
export type EvidencePhotoType = "crack" | "bubblewrap";
export type TimelineState = "done" | "pending" | "disputed";
export type DealStatus =
  | "Awaiting confirmation"
  | "Awaiting payment"
  | "Paid, held"
  | "Shipped"
  | "Releasing"
  | "Disputed"
  | "Released"
  | "Refund processing"
  | "Refunded"
  | "Expired"
  | "Cancelled";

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

export interface TimelineStep {
  title: string;
  subtitle: string;
  time: string;
  state: TimelineState;
  subtitleEmerald?: boolean;
}

export interface EvidenceItem {
  id: string;
  author: string;
  text: string;
  photoType: EvidencePhotoType;
}

export interface Deal {
  /** Backend escrow reference; also used as the local selection id. */
  id: string;
  reference: string;
  orderTag: string;
  title: string;
  role: DealRole;
  counterparty: string;
  counterpartyPhone: string;
  /** Item price (the seller's payout base). */
  amount: number;
  deliveryFee: number;
  platformFee: number;
  /** Item + delivery + platform fee: what the buyer transfers. */
  totalAmount: number;
  amountFunded: number;
  status: DealStatus;
  backendStatus: EscrowStatus;
  isDisputed: boolean;
  thumbnail: ThumbnailType;
  waitingActionText: string | null;
  timeline: TimelineStep[];
  disputeSummary: string;
  disputeStatus: string | null;
  evidence: EvidenceItem[];
  virtualAccountNo: string | null;
  virtualBankName: string | null;
  paymentProvider: string | null;
  fundingExpiresAt: string | null;
  autoReleaseAt: string | null;
  settledAt: string | null;
  releasedAt: string | null;
  createdAt: string;
  canDispatch: boolean;
  canRelease: boolean;
  canDispute: boolean;
  canAddEvidence: boolean;
}

export interface ScamReport {
  id: string;
  /** Masked value returned by the API, e.g. `0803***567`. */
  phone: string;
  name: string;
  description: string;
  reportCount?: number;
  isConfirmed?: boolean;
}

export interface SellerCheckState {
  status: "idle" | "checking" | "done" | "error";
  query: string;
  error: string;
  result: {
    flagged: boolean;
    hasUnverifiedWarnings: boolean;
    report: ScamReport | null;
  } | null;
}

export interface DispatchNotice {
  orderTag: string;
  riderDeliveryCode: string;
  windowHours: number;
  autoReleaseAt: string | null;
}
