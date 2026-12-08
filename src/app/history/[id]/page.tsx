import Link from "next/link";
import { BackIcon } from "@/components/icons";
import { RunDetail } from "@/app/history/run-detail";

export const dynamic = "force-dynamic";

export default async function HistoryDetailPage({ params }: PageProps<"/history/[id]">) {
  const { id } = await params;
  return (
    <>
      <Link href="/history" className="flex items-center gap-0.5 px-5 pt-5 text-accent hover:underline md:hidden">
        <BackIcon strokeWidth={2.25} className="size-3.5" />
        History
      </Link>
      <RunDetail id={id} />
    </>
  );
}
