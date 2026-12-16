import type { Metadata } from "next";
import { VendorBoard } from "./vendor-board";

// The board token is request data, so this page renders on demand instead of
// being forced through instant-navigation prerendering. The token is only used
// to fetch the vendor's own public board; no session is read.
export const instant = false;

export const metadata: Metadata = {
  title: "Vendor order board",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function VendorBoardPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <VendorBoard token={token} />;
}
