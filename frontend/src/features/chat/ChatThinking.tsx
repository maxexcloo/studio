import { Loader, Text, UnstyledButton } from "@mantine/core";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

import classes from "./Chat.module.css";

/** The reasoning a model streams before its reply, closed under "Thinking…" until opened. */
export function ChatThinking({ text, answering }: { text: string; answering: boolean }) {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className={classes.reply}>
      <UnstyledButton
        aria-expanded={open}
        data-touch-target
        className={classes.replying}
        c="dimmed"
        fz="sm"
        onClick={() => setOpen(!open)}
      >
        {!answering && <Loader size={12} color="gray" type="dots" aria-hidden />}
        {answering ? "Thought" : "Thinking…"}
        <Chevron size={14} aria-hidden />
      </UnstyledButton>
      {open && (
        <Text size="sm" c="dimmed" className={classes.thinking}>
          {text}
        </Text>
      )}
    </div>
  );
}
