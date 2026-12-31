import { Plug } from "lucide";
import { For, Show } from "solid-js";

import { useMcpServers } from "../../../queries/account/mcp";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { Icon } from "../../../ui/marks/icon";
import { CHOICES, Choice, PickerChip } from "../../../ui/pickers/picker-chip";

/** The outside servers whose tools this chat uses, shown once the account has any. */
export function ToolsChip(props: { servers: string[]; onServers: (ids: string[]) => void }) {
  const me = useMe();
  const servers = useMcpServers(() => hasPlugin(me, "mcp"));
  const listed = () => (servers.isSuccess ? servers.data : []);
  // A server removed since leaves the chat with the next change.
  const on = () => listed().flatMap((s) => (props.servers.includes(s.id) ? [s.id] : []));
  return (
    <Show when={listed().length}>
      <PickerChip
        label="Tools"
        icon={<Icon of={Plug} />}
        size="md"
        panel
        narrow
        active={!!on().length}
      >
        {() => (
          <div class={CHOICES}>
            <For each={listed()} keyed={(s) => s.id}>
              {(server) => (
                <Choice
                  toggle
                  on={on().includes(server().id)}
                  onClick={() => {
                    const id = server().id;
                    props.onServers(
                      on().includes(id) ? on().filter((x) => x !== id) : [...on(), id],
                    );
                  }}
                >
                  {server().name}
                </Choice>
              )}
            </For>
          </div>
        )}
      </PickerChip>
    </Show>
  );
}
