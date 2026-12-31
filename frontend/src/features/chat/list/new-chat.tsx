import { IterationCw, MessageSquare, MessageSquarePlus, Plus } from "lucide";
import { Show } from "solid-js";

import { newTrailPath } from "../../../app/openers/trails";
import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { Menu } from "../../../ui/menus/menu";
import { NewTrail, useOpenTrail } from "../../iterate/trail-menu";
import { useOpenChat } from "../conversation/open-chat";
import type { Kind } from "./shown";

/** New Chat, beside a list of chats alone and on the right of an open chat's header. */
export function NewChat(props: { class?: string }) {
  const openChat = useOpenChat();
  return (
    <Button
      variant="ghost"
      label="New Chat"
      keys={SHORTCUTS.Chat.newChat.keys}
      class={props.class}
      onClick={() => openChat("new")}
    >
      <Icon of={MessageSquarePlus} />
    </Button>
  );
}

/** New, beside the list's search: a chat or an Iterate session, or at once the kind it lists alone. */
export function New(props: { kind: Kind }) {
  const openChat = useOpenChat();
  const openTrail = useOpenTrail();
  return (
    <Show when={props.kind !== "chats"} fallback={<NewChat />}>
      <Show when={props.kind !== "iterate"} fallback={<NewTrail />}>
        <Menu
          label="New"
          items={() => [
            {
              label: "New Chat",
              icon: <Icon of={MessageSquare} />,
              onSelect: () => openChat("new"),
            },
            {
              label: "New Session",
              description: "Refine a picture a step at a time.",
              icon: <Icon of={IterationCw} />,
              onSelect: () => openTrail(newTrailPath()),
            },
          ]}
          trigger={(p) => (
            <Button {...p} variant="ghost" label="New">
              <Icon of={Plus} />
            </Button>
          )}
        />
      </Show>
    </Show>
  );
}
