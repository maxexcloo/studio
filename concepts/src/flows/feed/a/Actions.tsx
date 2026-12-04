import { ItemActions } from "@/core";
import { Button, IconButton } from "@/kit";

import { generate, type Job, like, type Run, snapshot, upscale } from "./jobs";

import styles from "./feed.module.css";

/** Starts an iteration on a finished job and returns the new run's id. */
export function iterate(
  job: Job,
  action: "animate" | "extend" | "remix" | "vary",
  prompt?: string,
) {
  const run = snapshot().entries.find((entry): entry is Run => entry.id === job.runId);
  const settings = run?.settings ?? {
    aspect: "portrait" as const,
    count: 4,
    kind: "image" as const,
    model: "Flux Dev",
  };
  const motion = action === "animate" || action === "extend";
  return generate({
    action,
    parent: job.id,
    prompt:
      prompt ??
      (motion ? `${run?.prompt ?? job.item.title}, slow push in` : (run?.prompt ?? job.item.title)),
    refs: action === "remix" ? [job.item] : [],
    settings: { ...settings, count: motion ? 1 : 4, model: motion ? "Wan 2.2" : settings.model },
  });
}

type ActionsProps = {
  job: Job;
  layout?: "rail" | "row";
  /** Edit with a prompt: the bar takes the job as its target. */
  onEdit: () => void;
  onIterate?: (runId: string) => void;
  onOpen?: () => void;
};

/** Iterate-in-place verbs for one finished result, plus every plugin's item actions. */
export function Actions({ job, layout = "row", onEdit, onIterate, onOpen }: ActionsProps) {
  const start = (action: Parameters<typeof iterate>[1]) => {
    const runId = iterate(job, action);
    onIterate?.(runId);
  };
  const video = job.item.kind === "video";
  return (
    <div aria-label="Iterate" className={styles.actions} data-layout={layout} role="toolbar">
      <Button
        icon="sparkle"
        onPress={() => start("vary")}
        variant={layout === "rail" ? "secondary" : "primary"}
      >
        Vary
      </Button>
      <Button icon="chat" onPress={onEdit}>
        Edit
      </Button>
      <Button icon="imagine" onPress={() => start(video ? "extend" : "animate")}>
        {video ? "Extend" : "Animate"}
      </Button>
      <Button icon="dream" onPress={() => start("remix")}>
        Remix
      </Button>
      <Button icon="expand" isDisabled={job.upscale} onPress={() => upscale(job.id)}>
        {job.upscale ? "Upscale Queued" : "Upscale"}
      </Button>
      <IconButton
        icon="heart"
        label={job.liked ? "Unlike" : "Like"}
        onPress={() => like(job.id)}
        tone={job.liked ? "primary" : "plain"}
      />
      {onOpen && <IconButton icon="expand" label="Full Screen" onPress={onOpen} />}
      <ItemActions item={job.item} tone="plain" />
    </div>
  );
}
