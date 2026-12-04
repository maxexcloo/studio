import { useEffect, useRef } from "react";

import { Composer, useHost } from "@/core";

import { commit, discard, generate, type Job, say } from "./jobs";
import { type ComposerState, Options } from "./Options";

import styles from "./feed.module.css";

/** Focuses the feed's prompt, for Edit: the keyboard comes up with the target already set. */
export const focusPrompt = () =>
  document.querySelector<HTMLTextAreaElement>("[data-feed-bar] textarea")?.focus();

type BarProps = {
  composer: ComposerState;
  /** Generate as you type: a low-quality live draft follows the prompt. */
  live?: boolean;
  onClearTarget?: () => void;
  onLiveChange?: (live: boolean) => void;
  /** Called with the new run's id, or undefined for a chat message. */
  onSent?: (runId?: string) => void;
  target?: Job;
};

/** The always-present prompt bar: imagine, edit a target, or chat with a model that generates. */
export function Bar({ composer, live, onClearTarget, onLiveChange, onSent, target }: BarProps) {
  const { prompt } = useHost();
  const { mode, refs, settings } = composer;
  const draft = useRef<{ id: string; prompt: string }>(undefined);
  const sent = useRef(onSent);
  useEffect(() => {
    sent.current = onSent;
  });
  const words = prompt.trim().split(/\s+/).filter(Boolean).length;
  const previewing = Boolean(live) && mode === "imagine" && !target && words >= 3;

  useEffect(() => {
    if (!previewing) {
      if (draft.current) discard(draft.current.id);
      draft.current = undefined;
      return;
    }
    const text = prompt.trim();
    if (draft.current?.prompt === text) return;
    const timer = setTimeout(() => {
      if (draft.current) discard(draft.current.id);
      draft.current = { id: generate({ draft: true, prompt: text, refs, settings }), prompt: text };
      sent.current?.(draft.current.id);
    }, 700);
    return () => clearTimeout(timer);
  }, [previewing, prompt, refs, settings]);

  const submit = (text: string) => {
    if (mode === "chat") {
      say(text, settings);
      onSent?.();
      return;
    }
    let runId: string;
    if (draft.current?.prompt === text) {
      runId = draft.current.id;
      commit(runId, text);
    } else {
      if (draft.current) discard(draft.current.id);
      runId = generate({
        action: target ? "edit" : "create",
        parent: target?.id,
        prompt: text,
        refs,
        settings,
      });
    }
    draft.current = undefined;
    onSent?.(runId);
  };

  const placeholder =
    mode === "chat"
      ? "Message Qwen; it can generate too"
      : target
        ? "Describe a change"
        : "Describe anything to imagine";

  return (
    <div className={styles.contents} data-feed-bar>
      <Composer
        label={mode === "chat" ? "Message" : "Prompt"}
        onSubmit={submit}
        options={
          <Options
            composer={composer}
            live={onLiveChange && { enabled: Boolean(live), onChange: onLiveChange }}
            onClearTarget={onClearTarget}
            target={target}
          />
        }
        placeholder={placeholder}
      />
    </div>
  );
}
