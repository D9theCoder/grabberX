"use client";

import { useEffect } from "react";
import { CrashScreen } from "@/components/crash-screen";

export default function ErrorPage({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  return <CrashScreen reference={error.digest} onRetry={retry} />;
}
