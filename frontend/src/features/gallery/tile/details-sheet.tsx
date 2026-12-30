import { For, Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { dayLabel, duration, timeLabel } from "../../../lib/values/format";
import { Sheet } from "../../../ui/layers/sheet";
import { DetailSection as Section } from "../../../ui/rows/detail-section";
import { Row } from "../../../ui/rows/row";
import { originOf } from "../../items/facts/origins";
import type { Part } from "./differences";

const ACTIONS: Record<string, string> = { edit: "Edit", upscale: "Upscale" };
const VERDICTS: Record<string, string> = { hide: "Disliked", star: "Liked" };

/** A phone tile's Details: what the tile leaves off itself and every setting it differs in. */
export function DetailsSheet(props: {
  item: StoreMedia;
  parts?: Part[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange} title="Details">
      <div class="space-y-3">
        <Section>
          <dl class="divide-y divide-separator">
            <Row
              dense
              label="Made"
            >{`${timeLabel(props.item.createdAt)}, ${dayLabel(props.item.createdAt)}`}</Row>
            <Show when={props.item.kind !== "image"}>
              <Row dense label="Length">
                {duration(props.item.duration)}
              </Row>
            </Show>
            <Row dense label="Origin">
              {[originOf(props.item), props.item.action && ACTIONS[props.item.action!]]
                .filter(Boolean)
                .join(" · ")}
            </Row>
            <Row dense label="Rating">
              {VERDICTS[props.item.verdict] ?? "Unrated"}
            </Row>
          </dl>
        </Section>
        <Show when={props.parts}>
          {(differs) => (
            <Section title="Differs From Its Run">
              <dl class="divide-y divide-separator">
                <For each={differs()}>
                  {(p) => (
                    <Row dense label={p.label}>
                      {p.value}
                    </Row>
                  )}
                </For>
              </dl>
            </Section>
          )}
        </Show>
      </div>
    </Sheet>
  );
}
