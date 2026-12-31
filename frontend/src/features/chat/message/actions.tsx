import type { JSX } from "@solidjs/web";
import { GitFork, ImagePlus, Trash2 } from "lucide";

import type { ChatMessage, ChatStats } from "../../../api/types.gen";
import { elapsed } from "../../../lib/values/format";
import { reportError } from "../../../queries/client/client";
import { Icon } from "../../../ui/marks/icon";
import { Menu, type MenuItem, MoreButton } from "../../../ui/menus/menu";
import { CopyButton } from "../../../ui/notices/copy-button";
import type { Stat } from "../../../ui/rows/stat-table";
import { setDeletingMessage } from "../conversation/asked";
import { useOpenChat } from "../conversation/open-chat";
import { useForkChat } from "../conversation/queries";
import { sendMessage } from "../conversation/send";
import { menuOpen } from "../results/menu-open";

/** How a reply was written, as labelled figures; what wasn't measured has no value. */
export function replyStats(stats: ChatStats): Stat[] {
  const writing = (stats.durationMs - (stats.firstTokenMs ?? 0)) / 1000;
  const speed = stats.outputTokens / writing;
  return [
    ["Tokens", stats.outputTokens ? String(stats.outputTokens) : undefined],
    [
      "Speed",
      writing > 0 && stats.outputTokens > 1
        ? `${speed < 10 ? speed.toFixed(1) : Math.round(speed)} tok/s`
        : undefined,
    ],
    ["First Token", stats.firstTokenMs ? elapsed(stats.firstTokenMs) : undefined],
    ["First Answer", stats.firstAnswerMs ? elapsed(stats.firstAnswerMs) : undefined],
    ["Total", stats.durationMs > 0 ? elapsed(stats.durationMs) : undefined],
  ];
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
    }).catch(reportError),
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
  const [open, watch] = menuOpen();
  const menu = (): MenuItem[] => [
    {
      label: "Fork Chat Here",
      description: "Starts a new chat from here.",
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
        "flex gap-0.5 text-muted md:group-hover:opacity-100 md:focus-within:opacity-100",
        { "md:[@media(hover:hover)]:opacity-0": !open() },
        // Starting a row its first icon lines up with the text above; after a reply's figures it keeps the row's gap.
        props.align === "end" ? "md:-mr-2" : "md:first:-ml-2",
      ]}
    >
      <CopyButton text={props.text} />
      {props.children}
      <Menu
        label="Message Menu"
        placement={props.align === "end" ? "bottom-end" : "bottom-start"}
        trigger={(t) => <MoreButton {...watch(t)} size="sm" />}
        items={menu}
      />
    </div>
  );
}
