import type { Metadata } from "next";
import { VendorBoard } from "./vendor-board";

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
