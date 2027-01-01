"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { TextField } from "@/components/ui/text-field";
import { accountOfLink } from "@/lib/account-input";

/** An empty library asks for its first account itself. What is typed goes on in the Download page, where the site is chosen. */
export function FirstAccount() {
  const router = useRouter();
  const [text, setText] = useState("");
  const typed = text.trim();
  return (
    <EmptyState
      title="No accounts yet"
      action={
        <form
          className="flex w-full items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (typed !== "") router.push(`/?${new URLSearchParams(accountOfLink(typed) ? { link: typed } : { account: typed }).toString()}`);
          }}
        >
          <TextField label="Username or link" className="min-w-0 flex-1" autoFocus autoCapitalize="off" autoComplete="off" spellCheck={false} value={text} onChange={(event) => setText(event.target.value)} />
          <Button type="submit" variant="primary" disabled={typed === ""}>
            Download
          </Button>
        </form>
      }
    >
      Download an account, and its photos and videos show up here.
    </EmptyState>
  );
}
