import { WandSparkles } from "lucide";
import { createMemo, For, Show } from "solid-js";

import type { CivitaiItem, CivitaiUsedResource } from "../../api/types.gen";
import { dateTime } from "../../lib/format";
import { useCivitaiMetadata, useCivitaiResources } from "../../queries/browse";
import { ready } from "../../queries/client";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { DetailSection } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { Facts } from "../../ui/row";
import { refsOf, useInstalls, type Handoff } from "./civitai-actions";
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
 * How an image or video was made: its prompts to copy or use, the models and LoRAs with what is
 * installed here, then the settings. An image whose post says nothing is read from its own file.
 */
export function Recipe(props: RecipeProps) {
  const silent = () => props.item.kind === "image" && !props.item.generation?.prompt;
  // One per item, so each one's reads start and end with it.
  return (
    <Show when={props.item.id} keyed>
      <Show when={silent()} fallback={<Made {...props} />}>
        <FromFile {...props} />
      </Show>
    </Show>
  );
}

function FromFile(props: RecipeProps) {
  const file = useCivitaiMetadata(() => props.item.id);
  const item = () => ({
    ...props.item,
    generation: { ...props.item.generation, ...ready(file)?.metadata },
  });
  return <Made {...props} item={item()} reading={file.isPending} />;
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
  return (
    <div class="flex flex-col pb-4 text-sm">
      <Show
        when={made()?.prompt}
        fallback={
          <p class="py-2 text-muted">
            {props.reading ? "Reading image metadata…" : "No prompt listed."}
          </p>
        }
      >
        {(text) => (
          <DetailSection title="Prompt" copy={{ text: text(), label: "Copy Prompt" }}>
            <p class="break-words whitespace-pre-wrap">{text()}</p>
            <Button class="mt-3 w-full" onClick={() => props.handoff.usePrompt(props.item)}>
              <Icon of={WandSparkles} />
              Use Prompt
            </Button>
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
      <Show when={used().length}>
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
          <InstallMissing versions={[...new Set(missing())]} />
        </DetailSection>
      </Show>
      <DetailSection title="Settings">
        <div class="tabular-nums">
          <Facts
            rows={[
              ["Made With", made()?.tool],
              ["Model", used().length ? undefined : made()?.model],
              ["Base Model", props.item.baseModel],
              ["Size", props.item.width && `${props.item.width} × ${props.item.height}`],
              ["Steps", made()?.steps],
              ["Sampler", made()?.sampler],
              ["Scheduler", made()?.scheduler],
              ["Guidance", made()?.guidance],
              ["Seed", made()?.seed],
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
      <DetailSection title="Creator">
        <div class="flex flex-wrap gap-2">
          <Chip onClick={() => leave({ tab: tab(), creator: props.item.username })}>
            {props.item.username}
          </Chip>
        </div>
      </DetailSection>
      <Show when={props.item.tags?.length}>
        <DetailSection title="Tags">
          <div class="flex flex-wrap gap-2">
            <For
              each={props.item.tags?.toSorted((a, b) => a.name.localeCompare(b.name))}
              keyed={(t) => t.id}
            >
              {(t) => (
                <Chip onClick={() => leave({ tab: tab(), mediaTag: { ...t() } })}>{t().name}</Chip>
              )}
            </For>
          </div>
        </DetailSection>
      </Show>
      <Show when={saved.of(ref())}>
        <DetailSection title="Lists">
          <ListPicker refs={[ref()]} />
        </DetailSection>
      </Show>
    </div>
  );
}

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
          when={installed() && props.model?.libraryId}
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
