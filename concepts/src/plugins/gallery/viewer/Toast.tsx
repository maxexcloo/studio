import { useEffect, useEffectEvent } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/kit";

import styles from "./Toast.module.css";

export type ToastMessage = { id: number; message: string; undo?: () => void };

/** A transient confirmation above everything, with at most one action (Undo). */
export function Toast({ message, onDone }: { message: ToastMessage | null; onDone: () => void }) {
  const done = useEffectEvent(onDone);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(done, message.undo ? 5000 : 2600);
    return () => clearTimeout(timer);
  }, [message]);

  if (!message) return null;
  return createPortal(
    <div className={styles.toast} data-scheme="dark" key={message.id} role="status">
      <span>{message.message}</span>
      {message.undo && (
        <Button
          onPress={() => {
            message.undo?.();
            onDone();
          }}
          variant="plain"
        >
          Undo
        </Button>
      )}
    </div>,
    document.body,
  );
}
