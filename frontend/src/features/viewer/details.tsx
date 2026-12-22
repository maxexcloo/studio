import { useNavigate } from "@solidjs/router";
import { PenLine } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { follow } from "../../lib/link";
import { ready } from "../../queries/client";
import { useDetail, useUpscales, useVersions } from "../../queries/media";
import { modelName, useCloudModels, useModels } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { CopyButton } from "../../ui/copy-button";
import { DetailSection as Section } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { Row } from "../../ui/row";
import { NameOrId } from "../../ui/stored-id";
import { openRename } from "../gallery/dialogs";
import { choose, GALLERIES, setTransient, type Kind } from "../gallery/state";
import { outputRows, plainModelName, referencesOf, settingRows, timingRows } from "./facts";
import { Lineage, MadeWith } from "./lineage";
import { useOpenViewer } from "./link";
import { useUpscaleNames } from "./upscale";

/** Edits the title and notes; it sits in the header of wherever Details show. */
export const EditDetails = (props: { item: StoreMedia }) => (
  <Button size="sm" variant="ghost" onClick={() => openRename(props.item)}>
    <Icon of={PenLine} />
    Title & Notes
  </Button>
);

/** The item's details, once its versions first land, so nothing moves down when they do. */
export function Details(props: { item: StoreMedia }) {
  const versions = useVersions(() => props.item.id);
  const settled = createMemo<boolean>((was) => !!was || !versions.isPending);
  return (
    <Show when={settled()}>
      <Body item={props.item} />
    </Show>
  );
}

/** Title, notes, caption and tags, then prompt, generation, timing, versions and origin, and file. */
function Body(props: { item: StoreMedia }) {
  const navigate = useNavigate();
  const openViewer = useOpenViewer();
  const models = useModels(),
    cloud = useCloudModels();
  const me = useMe();
  const admin = () => isAdmin(me);
  const p = () => props.item.settings;
  // The item whose whole caption shows.
  const [more, setMore] = createSignal<number>();
  // Deleted or missing reference thumbnails drop cleanly instead of showing broken-image icons.
  const [brokenRefs, setBrokenRefs] = createSignal<number[]>([]);
  const refs = () =>
    referencesOf(props.item)
      .map((g) => ({ ...g, ids: g.ids.filter((id) => !brokenRefs().includes(id)) }))
      .filter((g) => g.ids.length);
  const expanded = () => more() === props.item.id;
  const versions = useVersions(() => props.item.id);
  // The title keeps a line across the family, so stepping between versions moves as little as it can.
  const titled = () => props.item.title || ready(versions)?.some((v) => v.title);
  // A list's copy of the item lacks its file size and timing, which only its own read carries.
  const detail = useDetail(() => props.item.id);
  const full = (): StoreMedia => ({ ...props.item, ...ready(detail) });
  const searchTag = (tag: string) => {
    const kind = props.item.kind as Kind;
    setTransient(kind, {});
    choose(kind, { view: "all", q: tag });
    navigate(GALLERIES[kind]);
  };
  // An import's embedded generation metadata: its tool and model name (the prompt and seed are its own).
  const embedded = () => {
    const m = props.item.sourceMetadata as { metadata?: string; model_name?: string } | undefined;
    return m?.metadata ? { tool: m.metadata, model: m.model_name } : undefined;
  };
  // Rows sort by label, as the owner asked; Timing keeps its order, which is the order things happened.
  // A row marked stored holds an ID nothing names any more.
  type Fact = [label: string, value: string | undefined, stored?: boolean];
  const shown = (list: Fact[], keep = false) => {
    const out = list.filter(([, v]) => v);
    return keep ? out : out.sort(([a], [b]) => a.localeCompare(b));
  };
  // A section's rows as Copy gives them: one "Label: value" line each.
  const text = (list: Fact[], keep = false) =>
    shown(list, keep)
      .map(([label, v]) => `${label}: ${v}`)
      .join("\n");
  const rows = (list: Fact[], keep = false) => (
    <For each={shown(list, keep)} keyed={([label, v]) => `${label} ${v}`}>
      {(row) => (
        <Row dense label={row()[0]} class="tabular-nums">
          {row()[2] ? <NameOrId id={row()[1]!} /> : row()[1]}
        </Row>
      )}
    </For>
  );
  // The upscale on screen: the one shown in the item's place, or the item when it is an upscale.
  const upscaleOf = () =>
    props.item.upscaleId
      ? props.item.id
      : props.item.action === "upscale"
        ? props.item.parentId
        : undefined;
  const upscales = useUpscales(
    () => upscaleOf() ?? 0,
    () => !!upscaleOf(),
  );
  const upscaleNames = useUpscaleNames();
  const upscale = () => {
    const all = (upscaleOf() && ready(upscales)) || [];
    const u = all.find((x) => x.id === (props.item.upscaleId ?? props.item.id));
    return u && upscaleNames.name(u, all);
  };
  const output = () =>
    outputRows(
      full(),
      props.item.action === "upscale"
        ? ready(versions)?.find((v) => v.id === props.item.parentId)
        : undefined,
      upscale(),
    );
  const modelRow = (): Fact => {
    const name = named(props.item.model, props.item.modelName);
    if (!name) return ["Model", props.item.model, true];
    const cloudy = cloud.data?.some((m) => m.id === props.item.model) ? " · Cloud" : "";
    return ["Model", (admin() ? name : plainModelName(name)) + cloudy];
  };
  const generation = (): Fact[] => [
    modelRow(),
    [
      "Ran On",
      admin() && p().served && p().served !== props.item.model
        ? modelName(ready(models), p().served!)
        : undefined,
    ],
    ["Fallback", props.item.fallback],
    ...(p().loras ?? []).map((l): Fact => {
      const name = named(l.name, props.item.loraNames?.[l.name]);
      return ["LoRA", `${name ?? l.name} · ${l.strength}`, !name];
    }),
    ...settingRows(
      props.item,
      ready(models)?.find((m) => m.id === props.item.model)?.capabilities.audioKind === "music",
    ),
  ];
  return (
    <div class="divide-y divide-separator select-text">
      <Show when={titled() || props.item.notes || props.item.caption || props.item.tags?.length}>
        <section class="py-2">
          <Show when={titled()}>
            <div class="flex min-h-11 items-start justify-between gap-2">
              <p class="mt-2.5 line-clamp-2 text-base font-medium" title={props.item.title}>
                {props.item.title}
              </p>
              <Show when={props.item.title}>
                <CopyButton
                  text={props.item.title}
                  label="Copy Title"
                  class="mt-1 -mr-2 md:mt-1.5"
                />
              </Show>
            </div>
          </Show>
          <Show when={props.item.notes}>
            <div class="flex items-start justify-between gap-2">
              <p class="text-sm whitespace-pre-line text-muted">{props.item.notes}</p>
              <CopyButton text={props.item.notes} label="Copy Notes" class="-my-1 -mr-2" />
            </div>
          </Show>
          <Show when={props.item.caption}>
            <p class={["mt-2 text-sm text-muted", { "line-clamp-5": !expanded() }]}>
              {props.item.caption}
            </p>
            <Show when={props.item.caption.length > 240}>
              <Button
                variant="ghost"
                size="sm"
                class="-ml-2"
                onClick={() => setMore(expanded() ? undefined : props.item.id)}
              >
                {expanded() ? "Show Less" : "Show More"}
              </Button>
            </Show>
          </Show>
          <Show when={props.item.tags?.length}>
            <div class="mt-2 flex flex-wrap gap-1.5">
              <For each={props.item.tags}>
                {(t) => (
                  <Chip size="sm" onClick={() => searchTag(t)}>
                    {t}
                  </Chip>
                )}
              </For>
            </div>
          </Show>
        </section>
      </Show>
      <Show when={props.item.prompt}>
        <Section title="Prompt" copy={{ text: props.item.prompt, label: "Copy Prompt" }}>
          <p class="text-sm leading-relaxed">{props.item.prompt}</p>
          <Show when={p().negative}>
            {(negative) => (
              <div class="mt-2 flex items-start justify-between gap-2">
                <p class="text-sm text-muted">
                  <span class="text-foreground">Negative: </span>
                  {negative()}
                </p>
                <CopyButton text={negative()} label="Copy Negative" class="-my-1 -mr-2" />
              </div>
            )}
          </Show>
        </Section>
      </Show>
      <Show when={p().sent || p().sentNegative}>
        <Section
          title="Sent Prompt"
          copy={{ text: p().sent || props.item.prompt, label: "Copy Sent Prompt" }}
        >
          <p class="text-sm leading-relaxed">{p().sent || props.item.prompt}</p>
          <Show when={p().sentNegative}>
            <p class="mt-2 text-sm text-muted">
              <span class="text-foreground">Negative: </span>
              {p().sentNegative}
            </p>
          </Show>
        </Section>
      </Show>
      <Show when={refs().length}>
        <Section title="References">
          <div class="flex flex-wrap gap-x-4 gap-y-2">
            <For each={refs()} keyed={(g) => g.role}>
              {(g) => (
                <div>
                  <div class="flex flex-wrap gap-2">
                    <For each={g().ids}>
                      {(id) => (
                        <a
                          href={openViewer.href({ id, kind: "image" })}
                          onClick={(e) => follow(e, () => openViewer({ id, kind: "image" }))}
                          draggable="false"
                          aria-label={`Open ${g().role}`}
                        >
                          <img
                            src={thumbUrl({ id })}
                            alt=""
                            onError={() =>
                              setBrokenRefs((ids) => (ids.includes(id) ? ids : [...ids, id]))
                            }
                            class="size-12 rounded-sm bg-default object-cover"
                          />
                        </a>
                      )}
                    </For>
                  </div>
                  <p class="mt-1 text-xs text-muted">{g().role}</p>
                </div>
              )}
            </For>
          </div>
        </Section>
      </Show>
      <Show when={props.item.model}>
        <Section title="Generation" copy={{ text: text(generation()), label: "Copy Generation" }}>
          {rows(generation())}
        </Section>
      </Show>
      <Show when={embedded()}>
        {(e) => (
          <Section
            title="Embedded Metadata"
            copy={{
              text: text([
                ["Made With", e().tool],
                ["Model", e().model],
              ]),
              label: "Copy Embedded Metadata",
            }}
          >
            {rows([
              ["Made With", e().tool],
              ["Model", e().model],
            ])}
          </Section>
        )}
      </Show>
      <Show when={full().timing}>
        <Section
          title="Timing"
          copy={{ text: text(timingRows(full()), true), label: "Copy Timing" }}
        >
          {rows(timingRows(full()), true)}
        </Section>
      </Show>
      <Lineage item={props.item} />
      <MadeWith item={props.item} />
      <Section title="File" copy={{ text: text(output()), label: "Copy File" }}>
        {rows(output())}
      </Section>
    </div>
  );
}
