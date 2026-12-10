import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { For, Loading, Show } from "solid-js";

import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Popup } from "../../ui/popup";
import { Segmented } from "../../ui/segmented";
import { FacetEdit, ready, TITLES } from "./facets";
import { originName } from "./origins";
import {
  choices,
  choose,
  clearFilters,
  COMPARISONS,
  LENGTHS,
  RANGES,
  RATINGS,
  setStrictness,
  SIMILAR_LABELS,
  STRICTNESS,
  strictness,
  VIEWED,
  type Strictness,
  setTransient,
  transient,
  type Facet,
  type Kind,
} from "./state";

/** One active filter, editable in place: its label opens just that choice; ✕ removes it. */
function Chip(props: {
  label: string;
  onRemove: () => void;
  edit?: (close: () => void) => JSX.Element;
  title?: string;
}) {
  const chip = "flex h-9 items-center rounded-full bg-default text-sm md:h-8";
  const remove = (
    <button
      type="button"
      aria-label={`Remove ${props.label}`}
      onClick={() => props.onRemove()}
      class="grid h-full w-9 place-items-center rounded-full text-muted hover:text-foreground md:w-8"
    >
      <Icon of={X} class="size-3.5" />
    </button>
  );
  return (
    <span class={chip}>
      <Show when={props.edit} fallback={<span class="pl-3">{props.label}</span>}>
        {(edit) => (
          <Popup
            title={props.title ?? props.label}
            floating
            placement="bottom-start"
            trigger={(p) => (
              <button type="button" {...p} class="h-full rounded-full pl-3 hover:underline">
                {props.label}
              </button>
            )}
          >
            {(close) => edit()(close)}
          </Popup>
        )}
      </Show>
      {remove}
    </span>
  );
}

/** Active filters as chips under the toolbar, with Clear All. */
export function FilterChips(props: { kind: Kind }) {
  const models = useModels();
  const c = () => choices(props.kind);
  const t = () => transient(props.kind);
  const name = (f: Facet, v: string) =>
    f === "model" ? modelName(ready(models), v) : f === "origin" ? originName(v) : v;
  const facetChips = () =>
    (Object.keys(TITLES) as Facet[]).flatMap((f) => c()[f].map((v) => ({ f, v })));
  const any = () =>
    facetChips().length ||
    c().date ||
    c().rating ||
    c().viewed ||
    c().work ||
    c().comparison ||
    c().hidden ||
    c().originals ||
    c().length !== "any" ||
    t().similar ||
    t().set ||
    t().ids ||
    t().jump ||
    t().thread;
  return (
    <Show when={any()}>
      <div class="flex gap-2 overflow-x-auto px-2 pb-3 [scrollbar-width:none] md:flex-wrap md:px-0">
        <Show when={t().similar}>
          {(s) => (
            <Chip
              label={`${SIMILAR_LABELS[strictness()]} ${s().title}`}
              title="Similarity"
              onRemove={() => setTransient(props.kind, { ...t(), similar: undefined })}
              edit={(close) => (
                <Segmented
                  label="Similarity"
                  value={strictness()}
                  onChange={(v) => {
                    setStrictness(v);
                    close();
                  }}
                  options={Object.entries(STRICTNESS).map(([value, label]) => ({
                    value: value as Strictness,
                    label,
                  }))}
                />
              )}
            />
          )}
        </Show>
        <Show when={t().jump}>
          {(j) => (
            <Chip
              label={`From ${j().label}`}
              onRemove={() => setTransient(props.kind, { ...t(), jump: undefined })}
            />
          )}
        </Show>
        <Show when={t().ids}>
          <Chip
            label="Chat Results"
            onRemove={() => setTransient(props.kind, { ...t(), ids: undefined })}
          />
        </Show>
        <Show when={t().thread}>
          <Chip
            label="From Chat"
            onRemove={() => setTransient(props.kind, { ...t(), thread: undefined })}
          />
        </Show>
        <Show when={t().set}>
          {(s) => (
            <Chip
              label={`Run: ${s().title}`}
              onRemove={() => setTransient(props.kind, { ...t(), set: undefined })}
            />
          )}
        </Show>
        <For each={facetChips()}>
          {(x) => (
            <Chip
              label={name(x.f, x.v)}
              title={TITLES[x.f]}
              onRemove={() => choose(props.kind, { [x.f]: c()[x.f].filter((v) => v !== x.v) })}
              edit={() => (
                <Loading fallback={<LoadingState label="Counting" />}>
                  <FacetEdit kind={props.kind} facet={x.f} />
                </Loading>
              )}
            />
          )}
        </For>
        <Show when={c().date}>
          <Chip
            label={RANGES[c().date as keyof typeof RANGES].label}
            title="Date"
            onRemove={() => choose(props.kind, { date: "" })}
            edit={(close) => (
              <Segmented
                label="Date"
                value={c().date as keyof typeof RANGES}
                onChange={(date) => {
                  choose(props.kind, { date });
                  close();
                }}
                options={Object.entries(RANGES).map(([value, r]) => ({
                  value: value as keyof typeof RANGES,
                  label: r.label.replace("Past ", ""),
                }))}
              />
            )}
          />
        </Show>
        <Show when={c().length !== "any"}>
          <Chip
            label={LENGTHS[c().length as keyof typeof LENGTHS].label}
            title="Length"
            onRemove={() => choose(props.kind, { length: "any" })}
            edit={(close) => (
              <Segmented
                label="Length"
                value={c().length as keyof typeof LENGTHS}
                onChange={(length) => {
                  choose(props.kind, { length });
                  close();
                }}
                options={Object.entries(LENGTHS).map(([value, l]) => ({
                  value: value as keyof typeof LENGTHS,
                  label: l.label,
                }))}
              />
            )}
          />
        </Show>
        <Show when={c().rating}>
          <Chip
            label={RATINGS[c().rating as keyof typeof RATINGS]}
            onRemove={() => choose(props.kind, { rating: "" })}
          />
        </Show>
        <Show when={c().viewed}>
          <Chip
            label={VIEWED[c().viewed as keyof typeof VIEWED]}
            onRemove={() => choose(props.kind, { viewed: "" })}
          />
        </Show>
        <Show when={c().work}>
          <Chip label="Finished Only" onRemove={() => choose(props.kind, { work: "" })} />
        </Show>
        <Show when={c().comparison}>
          <Chip
            label={COMPARISONS[c().comparison as keyof typeof COMPARISONS]}
            onRemove={() => choose(props.kind, { comparison: "" })}
          />
        </Show>
        <Show when={c().hidden}>
          <Chip label="Showing Hidden" onRemove={() => choose(props.kind, { hidden: false })} />
        </Show>
        <Show when={c().originals}>
          <Chip label="Originals Only" onRemove={() => choose(props.kind, { originals: false })} />
        </Show>
        <Button
          size="sm"
          variant="ghost"
          class="shrink-0"
          onClick={() => {
            clearFilters(props.kind);
            setTransient(props.kind, {});
          }}
        >
          Clear All
        </Button>
      </div>
    </Show>
  );
}
