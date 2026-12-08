"use client";

import { useEffect } from "react";
import { CrashScreen } from "@/components/crash-screen";
import "./globals.css";

/** Stands in for the whole document when the root layout itself fails. */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <html lang="en">
      <body>
        <CrashScreen reference={error.digest} onRetry={retry} />
      </body>
    </html>
  );
}
