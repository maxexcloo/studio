import { ItemActions, useHost } from "@/core";
import { ACTIONS, actionProps, Button, IconButton, IconToggle } from "@/kit";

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
  return (
    <div aria-label="Iterate" className={styles.actions} role="toolbar">
      <Button icon={ACTIONS.vary.icon} onPress={() => start("vary")} variant="primary">
        {ACTIONS.vary.label}
      </Button>
      <Button
        icon={ACTIONS.edit.icon}
        onPress={() => {
          onEdit?.();
          focusComposer();
        }}
      >
        {ACTIONS.edit.label}
      </Button>
      <Button icon={ACTIONS.animate.icon} onPress={() => start(video ? "extend" : "animate")}>
        {video ? ACTIONS.extend.label : ACTIONS.animate.label}
      </Button>
      <Button icon={ACTIONS.remix.icon} onPress={() => start("remix")}>
        {ACTIONS.remix.label}
      </Button>
      <Button
        icon={ACTIONS.upscale.icon}
        isDisabled={upscales.has(key)}
        onPress={() => queueUpscale(key)}
      >
        {ACTIONS.upscale.label}
      </Button>
      <IconToggle
        {...actionProps("love")}
        isSelected={liked.has(key)}
        onChange={() => toggleLike(key)}
        tone={liked.has(key) ? "primary" : "plain"}
      />
      {onOpen && <IconButton {...actionProps("open")} onPress={onOpen} />}
      <ItemActions item={item} tone="plain" />
    </div>
  );
}
