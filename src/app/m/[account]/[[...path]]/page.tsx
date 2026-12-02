import { redirect } from "next/navigation";
import { MobileAccountView } from "@/app/m/account-view";
import { albumHref } from "@/lib/phone-routes";

export const dynamic = "force-dynamic";

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export default async function MobileAccountPage({ params }: PageProps<"/m/[account]/[[...path]]">) {
  const { account: rawAccount, path } = await params;
  const account = decode(rawAccount);
  // An account is one stream of files; links to the folders it used to show land on the account.
  if (path?.length) redirect(albumHref(account));
  return <MobileAccountView account={account} />;
}
