import { Ban, Ellipsis } from "lucide";
import { createMemo, For, Show } from "solid-js";

import type { DreamKeepRate, TasteRef, TasteTrait } from "../../api/types.gen";
import { useKeepRates } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Group } from "../../ui/group";
import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Row } from "../../ui/row";
import { KIND, useRefName } from "./names";

const MIN_VERDICTS = 10;

/** What Taste learnt from ratings, with each value's menu to like it, dislike it or mark it Never. */
export function Learnt(props: {
  title: string;
  traits: TasteTrait[];
  hint?: string;
  action: string;
  onAdd: (ref: TasteRef) => void;
}) {
  const name = useRefName();
  return (
    <Group title={props.title} hint={props.hint}>
      <For each={props.traits} fallback={<Empty>Nothing yet.</Empty>}>
        {(t) => {
          return (
            <Row label={name(t.kind, t.name)} hint={KIND[t.kind]}>
              <Menu
                label={`${name(t.kind, t.name)} Actions`}
                trigger={(p) => (
                  <Button
                    {...p}
                    variant="ghost"
                    label={`More for ${name(t.kind, t.name)}`}
                  >
                    <Icon of={Ellipsis} />
                  </Button>
                )}
                items={[
                  {
                    label: props.action,
                    icon: (
                      <Icon
                        of={
                          props.action.includes("Never")
                            ? Ban
                            : props.action.includes("Dislike")
                              ? DISLIKE
                              : LIKE
                        }
                      />
                    ),
                    onSelect: () =>
                      props.onAdd({
                        kind: t.kind,
                        id: t.name,
                        never: props.action.includes("Never"),
                      }),
                  },
                ]}
              />
            </Row>
          );
        }}
      </For>
    </Group>
  );
}

function Rates(props: { title: string; kind: string; rates: DreamKeepRate[] }) {
  const name = useRefName();
  // A–Z by the names shown, not the IDs behind them.
  const sorted = createMemo(() => {
    const kind = props.kind;
    return props.rates.toSorted((a, b) =>
      name(kind, a.name).localeCompare(name(kind, b.name)),
    );
  });
  return (
    <Show when={props.rates.length}>
      <Group title={props.title}>
        <For each={sorted()}>
          {(r) => (
            <Row label={name(props.kind, r.name)}>
              <span class="text-sm text-muted tabular-nums">
                {r.decided >= MIN_VERDICTS
                  ? `${Math.round((100 * r.kept) / r.decided)}% of ${r.decided}`
                  : "Too few verdicts"}
              </span>
            </Row>
          )}
        </For>
      </Group>
    </Show>
  );
}

/** How often Dream's results with each LoRA and model are kept. */
export function KeepRates() {
  const me = useMe();
  const rates = useKeepRates(() => hasPlugin(me, "dream"));
  return (
    <Show when={rates.isSuccess && rates.data}>
      {(r) => (
        <>
          <Rates title="Dream LoRAs" kind="loras" rates={r().loras ?? []} />
          <Rates
            title="Dream Models"
            kind="models"
            rates={r().profiles ?? []}
          />
        </>
      )}
    </Show>
  );
}
