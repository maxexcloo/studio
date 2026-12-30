import { For, Match, Switch } from "solid-js";

import type { McpOutsideServer } from "../../../api/types.gen";
import { useChooseServerTools, useServerTools } from "../../../queries/account";
import { Button } from "../../../ui/buttons/button";
import { SwitchRow } from "../../../ui/fields/switch";
import { Modal } from "../../../ui/layers/modal";
import { Empty, LoadingState } from "../../../ui/marks/empty";

/** A server's tools, read from it as the dialog opens, each one Chat may call unless turned off. */
export function ServerTools(props: {
  server: McpOutsideServer;
  open: boolean;
  onDone: () => void;
}) {
  const tools = useServerTools(() => props.server.id);
  const choose = useChooseServerTools();
  const choices = () => props.server.tools ?? {};
  const turn = (name: string, on: boolean) => {
    const next = { ...choices() };
    if (on) delete next[name];
    else next[name] = "off";
    void choose.mutate({ id: props.server.id, tools: next }).catch(() => {});
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onDone()}
      title={`${props.server.name} Tools`}
      size="md"
    >
      <Switch>
        <Match when={tools.isPending}>
          <LoadingState label="Connecting" compact />
        </Match>
        <Match when={tools.isError}>
          <Empty
            compact
            action={
              <Button size="sm" variant="secondary" onClick={() => void tools.refetch()}>
                Try Again
              </Button>
            }
          >
            {tools.error?.message}
          </Empty>
        </Match>
        <Match when={tools.data?.length === 0}>
          <Empty compact>No Tools</Empty>
        </Match>
        <Match when={tools.data}>
          {(list) => (
            <div class="divide-y divide-border">
              <For each={list()} keyed={(t) => t.name}>
                {(tool) => (
                  <SwitchRow
                    label={tool().title || tool().name}
                    hint={tool().description}
                    checked={choices()[tool().name] !== "off"}
                    onChange={(on) => turn(tool().name, on)}
                  />
                )}
              </For>
            </div>
          )}
        </Match>
      </Switch>
    </Modal>
  );
}
