import { For } from "solid-js";

import type { TasteAsk } from "../../api/types.gen";
import { count } from "../../lib/format";
import { useDismissAsk } from "../../queries/taste";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Group } from "../../ui/group";
import { Row } from "../../ui/row";

/** What Taste learnt you keep asking for, or asking to leave out, each with Remove. */
export function Asks(props: { title: string; hint: string; asks: TasteAsk[] }) {
  const dismiss = useDismissAsk();
  return (
    <Group title={props.title} hint={props.hint}>
      <For each={props.asks} fallback={<Empty>Nothing yet.</Empty>}>
        {(ask) => (
          <Row
            label={ask.phrase}
            hint={`Learnt from ${count(ask.count, "request")}`}
          >
            <Button
              variant="tertiary"
              aria-label={`Remove ${ask.phrase}`}
              disabled={dismiss.isPending && dismiss.variables === ask.id}
              onClick={() => dismiss.mutate(ask.id)}
            >
              Remove
            </Button>
          </Row>
        )}
      </For>
    </Group>
  );
}
