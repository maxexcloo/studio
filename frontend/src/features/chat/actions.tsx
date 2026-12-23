import type { JSX } from "@solidjs/web";
import { Ellipsis, GitFork, ImagePlus, Trash2 } from "lucide";

import type { ChatMessage, ChatStats } from "../../api/types.gen";
import { count } from "../../lib/format";
import { sendMessage, useForkChat } from "../../queries/chat";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { setDeletingMessage } from "./current";
import { useOpenChat } from "./rows";

/** "812 tokens · 42 tok/s · 0.4 s to first token · 19.7 s total", leaving out what wasn't measured. */
export function statsLine(stats: ChatStats) {
  const writing = (stats.durationMs - (stats.firstTokenMs ?? 0)) / 1000;
  const speed = stats.outputTokens / writing;
  return [
    count(stats.outputTokens, "token"),
    writing > 0 &&
      stats.outputTokens > 1 &&
      `${speed < 10 ? speed.toFixed(1) : Math.round(speed)} tok/s`,
    stats.firstTokenMs && `${(stats.firstTokenMs / 1000).toFixed(1)} s to first token`,
    stats.durationMs > 0 && `${(stats.durationMs / 1000).toFixed(1)} s total`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Make Images: the reply, quoted, as a new message asking the assistant for pictures of it. */
export const makeImages = (id: string, text: string): MenuItem => ({
  label: "Make Images",
  description: "Asks for images of this reply.",
  icon: <Icon of={ImagePlus} />,
  onSelect: () =>
    void sendMessage(id, {
      content: `Make images from this reply:\n\n${text
        .slice(0, 4000)
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}`,
    }),
});

/** Copy, the given actions and the message's menu, `extra` after Fork Chat Here; hover shows them. */
export function Actions(props: {
  id: string;
  message: ChatMessage;
  text: string;
  align?: "end";
  busy: boolean;
  extra?: MenuItem[] | (() => MenuItem[]);
  children?: JSX.Element;
}) {
  const fork = useForkChat(useOpenChat());
  const menu = (): MenuItem[] => [
    {
      label: "Fork Chat Here",
      description: "Starts a new chat from everything up to here.",
      icon: <Icon of={GitFork} />,
      disabled: fork.isPending,
      onSelect: () => fork.mutate({ id: props.id, messageId: props.message.id }),
    },
    ...(typeof props.extra === "function" ? props.extra() : (props.extra ?? [])),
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
        "flex gap-0.5 text-muted md:[@media(hover:hover)]:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 md:has-aria-expanded:opacity-100",
        props.align === "end" ? "md:-mr-2" : "md:-ml-2",
      ]}
    >
      <CopyButton text={props.text} />
      {props.children}
      <Menu
        label="Message Menu"
        placement={props.align === "end" ? "bottom-end" : "bottom-start"}
        trigger={(t) => (
          <Button {...t} variant="ghost" size="sm" label="More">
            <Icon of={Ellipsis} />
          </Button>
        )}
        items={menu}
      />
    </div>
  );
}
