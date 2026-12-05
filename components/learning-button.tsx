"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function LearningButton({ id, action }: { id: string; action: "save" | "remove" }) {
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [message, setMessage] = useState("");
  const router = useRouter();
  const save = action === "save";

  async function submit() {
    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/learning", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id }),
      });
      const data = await response.json();
      if (!response.ok) {
        setMessage(data.error);
        return;
      }
      setDone(true);
      setMessage(save ? (data.repeated ? "Already in your library." : "Saved to your library.") : "Removed from your library.");
      if (!save) router.refresh();
    } catch {
      setMessage("The library could not be updated. Try again.");
    } finally {
      setPending(false);
    }
  }

  return <div className="library-action">
    <button type="button" className="button secondary" disabled={pending || done} onClick={() => void submit()}>
      {save ? "Save to library" : "Remove from library"}
    </button>
    {save && done && <Link href="/learn">Open Learn</Link>}
    <p role="status">{message}</p>
  </div>;
}
