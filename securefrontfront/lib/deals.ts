import type { ThumbnailType } from "@/components/dashboard/types";

/**
 * SecureShip's hybrid fee floor, mirroring the backend:
 * - Deals below ₦5,000 pay a flat ₦100 so gateway fees never eat the margin.
 * - Deals of ₦5,000+ pay 2.0%, capped at ₦2,500.
 */
export const MIN_PLATFORM_FEE = 100;
export const PLATFORM_FEE_RATE = 0.02;
export const MAX_PLATFORM_FEE = 2500;

export function calculatePlatformFee(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (amount < 5000) return MIN_PLATFORM_FEE;
  return Math.min(Math.round(amount * PLATFORM_FEE_RATE), MAX_PLATFORM_FEE);
}

/** Pick one of the bespoke product illustrations from the deal title. */
export function thumbnailForTitle(title: string): ThumbnailType {
  const lower = title.toLowerCase();
  if (lower.includes("ps5") || lower.includes("playstation")) return "ps5";
  if (lower.includes("nike") || lower.includes("shoe") || lower.includes("sneaker")) return "nike";
  if (lower.includes("laptop") || lower.includes("macbook") || lower.includes("elitebook")) return "laptop";
  return "iphone";
}
