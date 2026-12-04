import { ItemActions, useHost } from "@/core";
import { Button, IconButton, IconToggle } from "@/kit";

import { type Finished, iterate } from "./results";
import { queueUpscale, toggleLike, useSession } from "./session";

import styles from "./feed.module.css";

type ActionsProps = {
  /** Edit with a prompt: the bar takes the result as its target before the composer focuses. */
  onEdit?: () => void;
  onIterate?: (jobId: string) => void;
  onOpen?: () => void;
  result: Finished;
};

/** Iterate-in-place verbs for one finished result, plus every plugin's item actions. */
export function Actions({ onEdit, onIterate, onOpen, result }: ActionsProps) {
  const { focusComposer } = useHost();
  const { liked, upscales } = useSession();
  const { item, key } = result;
  const start = (action: Parameters<typeof iterate>[1]) => onIterate?.(iterate(result, action));
  const video = item.kind === "video";
  const upscaling = upscales.has(key);
  return (
    <div aria-label="Iterate" className={styles.actions} role="toolbar">
      <Button icon="sparkle" onPress={() => start("vary")} variant="primary">
        Vary
      </Button>
      <Button
        icon="chat"
        onPress={() => {
          onEdit?.();
          focusComposer();
        }}
      >
        Edit
      </Button>
      <Button icon="imagine" onPress={() => start(video ? "extend" : "animate")}>
        {video ? "Extend" : "Animate"}
      </Button>
      <Button icon="dream" onPress={() => start("remix")}>
        Remix
      </Button>
      <Button icon="expand" isDisabled={upscaling} onPress={() => queueUpscale(key)}>
        {upscaling ? "Upscale Queued" : "Upscale"}
      </Button>
      <IconToggle
        icon="heart"
        isSelected={liked.has(key)}
        label="Like"
        onChange={() => toggleLike(key)}
        tone={liked.has(key) ? "primary" : "plain"}
      />
      {onOpen && <IconButton icon="expand" label="Full Screen" onPress={onOpen} />}
      <ItemActions item={item} tone="plain" />
    </div>
  );
}
