import { SmoothVideosPage } from "@/components/smooth-videos-page";
import { smoothLibrary } from "@/server/smooth/overview";

export const dynamic = "force-dynamic";

export default async function ProcessedVideosPage() {
  return (
    <main className="pb-12">
      <SmoothVideosPage initial={await smoothLibrary()} />
    </main>
  );
}
