import { WandSparkles } from "lucide";
import { createMemo, For, Show } from "solid-js";

import type { CivitaiItem, CivitaiUsedResource, MediaAIMetadata } from "../../api/types.gen";
import { dateTime } from "../../lib/format";
import { byName } from "../../lib/sort";
import { useCivitaiMetadata, useCivitaiResources } from "../../queries/browse";
import { ready } from "../../queries/client";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { DetailSection } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { Facts } from "../../ui/row";
import { TagList } from "../../ui/tag-list";
import { refsOf, useInstalls, type Handoff } from "./civitai-actions";
import { Comments } from "./civitai-comments";
import { InstallButton, InstallMissing } from "./civitai-install";
import { ListPicker, useSaved } from "./civitai-lists";
import type { Mine } from "./civitai-mine";
import { installable, ratingName, reactions, showOnly, typeName } from "./civitai-options";
import { mediaName } from "./civitai-tiles";

type RecipeProps = {
  item: CivitaiItem;
  mine: Mine;
  handoff: Handoff;
  /** Opens a model at a version. */
  onModel: (id: number, version: number, name: string) => void;
  /** Leaves the viewer for a listing of the creator's or a tag's. */
  onLeave: () => void;
};

/**
 * An image's or video's Details, in the main viewer's order: its tags and creator, its prompts, how
 * it was generated, the models and LoRAs with what is installed here, then its file and figures. An
 * image whose post says nothing is read from its own file.
 */
export function Recipe(props: RecipeProps) {
  // One per item, so each one's reads start and end with it.
  return (
    <Show when={props.item.id} keyed>
      <Show when={silent(props.item)} fallback={<Made {...props} />}>
        <FromFile {...props} />
      </Show>
    </Show>
  );
}

const silent = (item: CivitaiItem) => item.kind === "image" && !item.generation?.prompt;
const withFile = (item: CivitaiItem, metadata?: MediaAIMetadata | null): CivitaiItem => ({
  ...item,
  generation: { ...item.generation, ...metadata },
});

function FromFile(props: RecipeProps) {
  const file = useCivitaiMetadata(() => props.item.id);
  return (
    <Made {...props} item={withFile(props.item, ready(file)?.metadata)} reading={file.isPending} />
  );
}

function Made(props: RecipeProps & { reading?: boolean }) {
  const saved = useSaved();
  const made = () => props.item.generation;
  const named = useCivitaiResources(() => refsOf(props.item));
  const used = createMemo(() =>
    (made()?.resources ?? []).map((r, i) => {
      const ref = String(r.versionId ?? r.hash ?? "");
      return { key: `${i} ${ref}`, ...r, model: ready(named)?.find((n) => n.ref === ref) };
    }),
  );
  const installs = useInstalls();
  /** The LoRA versions it used that this Studio could install and hasn't. */
  const missing = () =>
    installs()
      ? used().flatMap((r) =>
          r.model &&
          installable(r.model.type) &&
          !props.mine.lora(r.model.libraryId)?.installed &&
          !props.mine.served(r.model.modelId)
            ? [r.model.versionId]
            : [],
        )
      : [];
  const ref = () => ({ kind: "media" as const, id: props.item.id, name: mediaName(props.item) });
  const leave = (patch: Parameters<typeof showOnly>[0]) => {
    showOnly(patch);
    props.onLeave();
  };
  const tab = () => (props.item.kind === "video" ? "videos" : "images");
  const generation = (): [string, string | number | undefined][] => [
    ["Made With", made()?.tool],
    ["Model", used().length ? undefined : made()?.model],
    ["Steps", made()?.steps],
    ["Sampler", made()?.sampler],
    ["Scheduler", made()?.scheduler],
    ["Guidance", made()?.guidance],
    ["Seed", made()?.seed],
  ];
  return (
    <div class="flex flex-col pb-4 text-sm">
      <Show when={props.item.tags?.length}>
        <DetailSection title="Tags">
          <TagList items={props.item.tags!.toSorted(byName)}>
            {(t) => <Chip onClick={() => leave({ tab: tab(), mediaTag: { ...t } })}>{t.name}</Chip>}
          </TagList>
        </DetailSection>
      </Show>
      <DetailSection title="Creator">
        <div class="flex flex-wrap gap-2">
          <Chip onClick={() => leave({ tab: tab(), creator: props.item.username })}>
            {props.item.username}
          </Chip>
        </div>
      </DetailSection>
      <Show
        when={made()?.prompt}
        fallback={
          <p class="py-2 text-muted">{props.reading ? "Reading image metadata…" : "No Prompt"}</p>
        }
      >
        {(text) => (
          <DetailSection title="Prompt" copy={{ text: text(), label: "Copy Prompt" }}>
            <p class="break-words whitespace-pre-wrap">{text()}</p>
          </DetailSection>
        )}
      </Show>
      <Show when={made()?.negative}>
        {(text) => (
          <DetailSection
            title="Negative Prompt"
            copy={{ text: text(), label: "Copy Negative Prompt" }}
          >
            <p class="break-words whitespace-pre-wrap">{text()}</p>
          </DetailSection>
        )}
      </Show>
      <Show when={generation().some(([, value]) => value)}>
        <DetailSection title="Generation">
          <div class="tabular-nums">
            <Facts rows={generation()} />
          </div>
        </DetailSection>
      </Show>
      <Show when={used().length || props.item.baseModel}>
        <DetailSection title="Models & LoRAs">
          <div class="divide-y divide-separator">
            <For each={used()} keyed={(r) => r.key}>
              {(r) => (
                <Resource
                  name={
                    r().model?.name ??
                    r().name ??
                    (named.fetchStatus === "fetching" ? "Loading…" : "Unavailable")
                  }
                  type={r().model?.type ?? r().type}
                  weight={r().weight}
                  model={r().model}
                  mine={props.mine}
                  handoff={props.handoff}
                  onOpen={() =>
                    props.onModel(r().model!.modelId, r().model!.versionId, r().model!.name)
                  }
                />
              )}
            </For>
          </div>
          <Facts rows={[["Base Model", props.item.baseModel]]} />
          <InstallMissing versions={[...new Set(missing())]} />
        </DetailSection>
      </Show>
      <Show when={props.item.width}>
        <DetailSection title="File">
          <div class="tabular-nums">
            <Facts rows={[["Size", `${props.item.width} × ${props.item.height}`]]} />
          </div>
        </DetailSection>
      </Show>
      <DetailSection title="Stats">
        <div class="tabular-nums">
          <Facts
            rows={[
              ["Made", props.item.createdAt && dateTime(Date.parse(props.item.createdAt))],
              ["Rating", ratingName(props.item.nsfwLevel)],
              [
                "Reactions",
                reactions(props.item.stats) && reactions(props.item.stats).toLocaleString("en-AU"),
              ],
            ]}
          />
        </div>
      </DetailSection>
      <Show when={saved.of(ref())}>
        <DetailSection title="Collections">
          <ListPicker refs={[ref()]} />
        </DetailSection>
      </Show>
      <Comments kind="media" id={props.item.id} />
    </div>
  );
}

/** Use Prompt, pinned under an item's Details; an image whose post says nothing is read from its file. */
export function RecipeActions(props: { item: CivitaiItem; handoff: Handoff }) {
  return (
    <Show when={props.item.id} keyed>
      <Show when={silent(props.item)} fallback={<UsePrompt {...props} />}>
        <FileActions {...props} />
      </Show>
    </Show>
  );
}

function FileActions(props: { item: CivitaiItem; handoff: Handoff }) {
  const file = useCivitaiMetadata(() => props.item.id);
  return <UsePrompt handoff={props.handoff} item={withFile(props.item, ready(file)?.metadata)} />;
}

const UsePrompt = (props: { item: CivitaiItem; handoff: Handoff }) => (
  <Show when={props.item.generation?.prompt}>
    <Button onClick={() => props.handoff.usePrompt(props.item)}>
      <Icon of={WandSparkles} />
      Use Prompt
    </Button>
  </Show>
);

/** A model or LoRA an item used: opened by its name, and installed or found in Library beside it. */
function Resource(props: {
  name: string;
  type?: string;
  weight?: number;
  model?: CivitaiUsedResource;
  mine: Mine;
  handoff: Handoff;
  onOpen: () => void;
}) {
  const me = useMe();
  const installs = useInstalls();
  const installed = () => props.mine.lora(props.model?.libraryId)?.installed;
  const served = () => props.model && props.mine.served(props.model.modelId);
  const facts = () =>
    [
      props.type && typeName(props.type),
      props.model?.version,
      props.weight && props.weight !== 1 && `at ${props.weight}`,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <div class="flex min-h-row items-center gap-3 py-1.5">
      <button
        type="button"
        disabled={!props.model}
        onClick={() => props.onOpen()}
        class="min-h-11 min-w-0 flex-1 cursor-pointer rounded-sm text-left outline-none focus-visible:status-focused disabled:cursor-default"
      >
        <span class="block truncate font-medium">{props.name}</span>
        <span class="block truncate text-xs text-muted">{facts()}</span>
      </button>
      <Show
        when={installed() || served()}
        fallback={
          <Show when={props.model && installable(props.model.type) && installs() && props.model}>
            {(m) => <InstallButton version={m().versionId} size="sm" />}
          </Show>
        }
      >
        <Show
          when={installed() && isAdmin(me) && props.model?.libraryId}
          fallback={<span class="shrink-0 text-xs text-muted">Installed</span>}
        >
          {(id) => (
            <Button
              size="sm"
              variant="ghost"
              class="shrink-0"
              onClick={() => props.handoff.inLibrary(id())}
            >
              Installed
            </Button>
          )}
        </Show>
      </Show>
    </div>
  );
}
