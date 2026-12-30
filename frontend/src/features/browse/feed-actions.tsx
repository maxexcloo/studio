import { Check, Download, WandSparkles } from "lucide";
import { createSignal, Show } from "solid-js";

import { ago, dateTime } from "../../lib/values/format";
import { BarDivider } from "../../ui/bars/action-bar";
import { Button } from "../../ui/buttons/button";
import { DISLIKE, Icon, LIKE } from "../../ui/marks/icon";
import { Menu, type MenuItem, MoreButton } from "../../ui/menus/menu";

/** A feed card's actions, at the right of its foot: bringing it in and using its prompt, then Like, Dislike and ⋯. */
export function FeedActions(props: {
  /** What ⋯ is named for. */
  label: string;
  /** Brings it into the gallery, left out where there is nothing to import. */
  onImport?: () => Promise<unknown>;
  imported?: boolean;
  /** Another import holds this one back. */
  busy?: boolean;
  /** Installs a LoRA this Studio can, at one press. */
  onInstall?: () => void;
  onPrompt?: () => void;
  liked: boolean;
  onLike: () => void;
  onDislike: () => void;
  menu: () => MenuItem[];
}) {
  // This card's own import, as another's shows on that card.
  const [importing, setImporting] = createSignal(false);
  const take = async () => {
    setImporting(true);
    try {
      await props.onImport?.();
    } finally {
      setImporting(false);
    }
  };
  return (
    <>
      <Show when={props.onImport}>
        <Button
          variant="ghost"
          label={props.imported ? "Imported" : "Import"}
          disabled={props.busy || props.imported}
          pending={importing()}
          onClick={() => void take()}
        >
          <Icon of={props.imported ? Check : Download} />
        </Button>
      </Show>
      <Show when={props.onInstall}>
        <Button variant="ghost" label="Install" onClick={() => props.onInstall?.()}>
          <Icon of={Download} />
        </Button>
      </Show>
      <Show when={props.onPrompt}>
        <Button variant="ghost" label="Use Prompt" onClick={() => props.onPrompt?.()}>
          <Icon of={WandSparkles} />
        </Button>
      </Show>
      <Show when={props.onImport || props.onInstall || props.onPrompt}>
        <BarDivider />
      </Show>
      <Button
        variant="ghost"
        label={props.liked ? "Undo Like" : "Like"}
        aria-pressed={props.liked ? "true" : "false"}
        data-mark
        onClick={() => props.onLike()}
      >
        <Icon of={LIKE} class={{ "fill-star text-star": props.liked }} />
      </Button>
      <Button variant="ghost" label="Dislike" onClick={() => props.onDislike()}>
        <Icon of={DISLIKE} />
      </Button>
      <Menu label={props.label} items={() => props.menu()} trigger={(p) => <MoreButton {...p} />} />
    </>
  );
}

/** When a post or comment was made, as its age, with the date and time on hover. */
export const Posted = (props: { created: number }) => (
  <time
    class="shrink-0"
    datetime={new Date(props.created * 1000).toISOString()}
    title={dateTime(props.created * 1000)}
  >
    {ago(props.created * 1000)}
  </time>
);
