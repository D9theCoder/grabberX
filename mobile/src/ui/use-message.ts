import { useCallback, useEffect, useState } from "react";

export interface Message {
  text: string;
  danger?: boolean;
}

const MESSAGE_MS = 5000;

/** How the last action went. It leaves on its own, unless `keep` says the action is still going. */
export function useMessage(keep = false) {
  const [message, setMessage] = useState<Message | null>(null);

  useEffect(() => {
    if (!message || keep) return;
    const timer = setTimeout(() => setMessage(null), MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [message, keep]);

  const say = useCallback((text: string, danger?: boolean) => setMessage({ text, danger }), []);
  const clear = useCallback(() => setMessage(null), []);
  return { message, say, clear };
}
