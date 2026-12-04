import type { Message } from "./session";

import styles from "./feed.module.css";

/** A chat turn from the bar's chat mode, inline with the work it leads to. */
export function Bubble({ message }: { message: Message }) {
  return (
    <p
      className={styles.bubble}
      data-pending={message.pending || undefined}
      data-role={message.role}
    >
      <span>{message.text}</span>
    </p>
  );
}
