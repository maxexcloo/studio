import { Ellipsis } from "lucide";
import { For, Show } from "solid-js";
import type { DreamKeepRate, TasteRef, TasteTrait } from "studio-web/types";

import { useKeepRates } from "../../queries/dream";
import { useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Group, Row } from "../settings/form";
import { KIND, refName } from "./names";

const MIN_VERDICTS = 10;

/** What Taste learnt from ratings, with each value's menu to like it, dislike it or mark it Never. */
export function Learnt(props: {
  title: string;
  traits: TasteTrait[];
  hint?: string;
  action: string;
  onAdd: (ref: TasteRef) => void;
}) {
  const models = useModels();
  return (
    <Group title={props.title} hint={props.hint}>
      <For each={props.traits} fallback={<p class="py-4 text-sm text-muted">Nothing yet.</p>}>
        {(t) => {
          const name = () => refName(t.kind, t.name, models.data);
          return (
            <Row label={name()} hint={`${KIND[t.kind]} · ${Math.round(t.score * 100)}%`}>
              <Menu
                label={`${name()} Actions`}
                trigger={(p) => (
                  <Button {...p} variant="ghost" label={`More for ${name()}`}>
                    <Icon of={Ellipsis} />
                  </Button>
                )}
                items={[
                  {
                    label: props.action,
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
  const models = useModels();
  return (
    <Show when={props.rates.length}>
      <Group title={props.title}>
        <For each={[...props.rates].sort((a, b) => a.name.localeCompare(b.name))}>
          {(r) => (
            <Row label={refName(props.kind, r.name, models.data)}>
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
          <Rates title="Dream Models" kind="models" rates={r().profiles ?? []} />
        </>
      )}
    </Show>
  );
}
