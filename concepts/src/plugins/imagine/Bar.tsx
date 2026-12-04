import { useEffect, useRef } from "react";

import { Composer, useDraft } from "@/core";
import { cancelJob, keepDraft, readQueue, useJobs } from "@/media/jobs";

import { say } from "./chat";
import { type ComposerState, Options } from "./Options";
import { generate, type Result, resultsOf } from "./results";
import { ResultTile } from "./ResultTile";

import styles from "./feed.module.css";

/** Removes a live draft that was replaced; a draft that was kept stays. */
const discard = (id: string) => {
  if (readQueue().jobs.some((job) => job.id === id && job.draft)) cancelJob(id);
};

type BarProps = {
  composer: ComposerState;
  /** Generate as you type: a low-quality live draft follows the prompt. */
  live?: boolean;
  onClearTarget?: () => void;
  onLiveChange?: (live: boolean) => void;
  /** Called with the new job's id, or undefined for a chat message. */
  onSent?: (jobId?: string) => void;
  /** Shows the live draft in a strip above the bar, out of the feed's flow, so nothing shifts. */
  preview?: boolean;
  target?: Result;
};

/** The always-present prompt bar: imagine, edit a target, or chat with a model that generates. */
export function Bar({
  composer,
  live,
  onClearTarget,
  onLiveChange,
  onSent,
  preview,
  target,
}: BarProps) {
  const [prompt, setPrompt] = useDraft();
  const jobs = useJobs();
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
      draft.current = { id: generate(text, { ...settings, draft: true, refs }), prompt: text };
      sent.current?.(draft.current.id);
    }, 700);
    return () => clearTimeout(timer);
  }, [previewing, prompt, refs, settings]);

  const submit = (text: string) => {
    if (mode === "chat") {
      onSent?.(say(text, settings));
      return;
    }
    let jobId: string;
    if (draft.current?.prompt === text) {
      jobId = draft.current.id;
      keepDraft(jobId);
    } else {
      if (draft.current) discard(draft.current.id);
      jobId = generate(text, {
        ...settings,
        action: target ? "edit" : "create",
        near: target?.item,
        parent: target?.key,
        refs,
      });
    }
    draft.current = undefined;
    onSent?.(jobId);
  };

  const strip = jobs.find((job) => job.draft);
  const keep = () => {
    submit(prompt.trim());
    setPrompt("");
  };

  const placeholder =
    mode === "chat"
      ? "Message Qwen"
      : target
        ? "Describe a change"
        : "Describe anything to imagine";

  return (
    <div className={styles.contents}>
      {preview && strip && (
        <div aria-label="Live Preview" className={styles.tray} role="list">
          {resultsOf(strip).map((result) => (
            <div className={styles.thumb} key={result.key} role="listitem">
              <ResultTile
                fill
                onPress={strip.status === "done" ? keep : undefined}
                result={result}
              />
            </div>
          ))}
        </div>
      )}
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
