import type { JSX } from "@solidjs/web";
import { Check, Copy, Ellipsis, GitFork, Trash2 } from "lucide";
import { createSignal } from "solid-js";

import type { ChatMessage, ChatStats } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { count } from "../../lib/format";
import { useForkChat } from "../../queries/chat";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { setDeletingMessage } from "./current";
import { useOpenChat } from "./list";

/** "Model · 42 tok/s · 812 tokens · 0.4 s to first token", leaving out what wasn't measured. */
export function statsLine(stats: ChatStats, model: string) {
  const writing = (stats.durationMs - (stats.firstTokenMs ?? 0)) / 1000;
  const speed = stats.outputTokens / writing;
  return [
    model,
    writing > 0 &&
      stats.outputTokens > 1 &&
      `${speed < 10 ? speed.toFixed(1) : Math.round(speed)} tok/s`,
    count(stats.outputTokens, "token"),
    stats.firstTokenMs && `${(stats.firstTokenMs / 1000).toFixed(1)} s to first token`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Copy, the given actions and the message's menu, `first` leading it; on desktop they show on
 * hover, below the message unless `inline`.
 */
export function Actions(props: {
  id: string;
  message: ChatMessage;
  text: string;
  align?: "end";
  inline?: boolean;
  busy: boolean;
  first?: MenuItem;
  children?: JSX.Element;
}) {
  const [copied, setCopied] = createSignal(false);
  const fork = useForkChat(useOpenChat());
  const menu = (): MenuItem[] => [
    ...(props.first ? [props.first] : []),
    {
      label: "Fork Chat Here",
      icon: <Icon of={GitFork} />,
      disabled: fork.isPending,
      onSelect: () => fork.mutate({ id: props.id, messageId: props.message.id }),
    },
    {
      label: "Delete",
      icon: <Icon of={Trash2} />,
      danger: true,
      divider: true,
      disabled: props.busy,
      onSelect: () => setDeletingMessage(props.message),
    },
  ];
  return (
    <div
      class={[
        "flex gap-0.5 text-muted md:[@media(hover:hover)]:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100",
        !props.inline && "md:absolute md:top-full md:z-10",
        props.align === "end" ? "md:right-0" : "md:left-0",
      ]}
    >
      <Button
        variant="ghost"
        size="sm"
        label={copied() ? "Copied" : "Copy"}
        onClick={() => {
          void copy(props.text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        <Icon of={copied() ? Check : Copy} />
      </Button>
      {props.children}
      <Menu
        label="Message Menu"
        placement={props.align === "end" ? "bottom-end" : "bottom-start"}
        trigger={(t) => (
          <Button {...t} variant="ghost" size="sm" label="More">
            <Icon of={Ellipsis} />
          </Button>
        )}
        items={menu()}
      />
    </div>
  );
}
