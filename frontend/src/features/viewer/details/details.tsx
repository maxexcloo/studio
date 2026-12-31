import { useNavigate } from "@solidjs/router";
import { PenLine } from "lucide";
import { Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { usePageHere } from "../../../app/browse/browse-entries";
import { isLora, matchInstalledLora } from "../../../app/browse/browse-prompt";
import { GALLERIES, galleryOf, showFacet, showFiltered } from "../../../app/gallery/gallery-state";
import { openCharacter } from "../../../app/openers/characters";
import { named } from "../../../data/models/models";
import { collate } from "../../../lib/lists/sort";
import { isAdmin, useMe } from "../../../queries/account/settings";
import { ready } from "../../../queries/client/client";
import { useLibraryItems } from "../../../queries/library/library";
import { useCharacters } from "../../../queries/media/characters";
import { useCloudModels, useModelNameOrId, useModels } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Chip } from "../../../ui/buttons/chips";
import { Icon } from "../../../ui/marks/icon";
import { CopyButton } from "../../../ui/notices/copy-button";
import { TagList } from "../../../ui/rows/tag-list";
import { LongText } from "../../../ui/text/long-text";
import { picturesOf } from "../../composer/draft/character-prompt";
import { openRename } from "../../items/dialogs/dialogs";
import { outputRows, plainModelName, settingRows, timingRows } from "../../items/facts/facts";
import { useUpscaleNames } from "../../items/menus/upscales";
import {
  FactSection,
  FileSection,
  PromptSection,
  TitleSection,
  type Fact,
  type FactLink,
} from "./detail-parts";
import { Lineage } from "./lineage";
import { LoraSection, useLoraFacts, type LoraFact } from "./lora-section";
import { PromptHistory } from "./prompt-history";
import { useDetail, useUpscales, useVersions } from "./queries";

const KINDS: Record<string, string> = {
  checkpoint: "Checkpoint",
  model: "Checkpoint",
  lora: "LoRA",
};

/** A model or LoRA an import names. */
type Resource = {
  modelId?: number;
  versionId?: number;
  name?: string;
  type?: string;
  weight?: number;
  version?: string;
  baseModel?: string;
};
/** What an import's post or file says made it, beyond its prompt and seed. */
type Embedded = {
  guidance?: string;
  resources?: Resource[];
  sampler?: string;
  scheduler?: string;
  settings?: { name: string; value: string }[];
  steps?: string;
};

/** What stands in a detail's place while it is read. */
const READING = "Loading…";

/** The models and LoRAs an import was made with, each opening its page. */
function MadeWith(props: { used: Resource[] }) {
  const loraFacts = useLoraFacts();
  const loraRecords = useLibraryItems(() => "loras");
  const library = () => ready(loraRecords) ?? [];
  const pageHere = usePageHere();
  const items = () =>
    props.used.flatMap((r): LoraFact[] => {
      if (!r.name) return [];
      const own =
        library().find((l) => l.installed && r.versionId && l.source?.versionId === r.versionId) ??
        (isLora(r.type) ? matchInstalledLora(r.name, library()) : undefined);
      const page =
        r.modelId && `https://civitai.com/models/${r.modelId}?modelVersionId=${r.versionId}`;
      return [
        {
          ...(own && loraFacts(own.id)),
          name: r.name,
          about: [KINDS[r.type?.toLowerCase() ?? ""], r.version, r.baseModel, own && "Installed"],
          strength: r.weight || undefined,
          how: page
            ? {
                href: page,
                open: pageHere(page) ?? (() => void open(page, "_blank", "noreferrer")),
              }
            : undefined,
        },
      ];
    });
  return <LoraSection title="Models & LoRAs" items={items()} />;
}

/** The LoRAs the item was made with, each opening the gallery filtered to it. */
function Loras(props: { item: StoreMedia; showIn: (lora: string) => FactLink }) {
  const loraFacts = useLoraFacts();
  const items = () =>
    (props.item.settings.loras ?? []).map((l): LoraFact => {
      const name = named(l.name, props.item.loraNames?.[l.name]);
      return {
        ...loraFacts(l.name),
        name: name ?? l.name,
        strength: l.strength,
        how: name ? props.showIn(l.name) : "stored",
      };
    });
  return <LoraSection items={items()} />;
}

/**
 * Title, notes, caption and tags, then prompt, generation, versions and origin, file, and timing. It
 * shows at once from the item, its file, versions and timing filling in as they are read.
 */
export function Details(props: { item: StoreMedia }) {
  const navigate = useNavigate();
  const models = useModels(),
    modelName = useModelNameOrId(),
    cloud = useCloudModels();
  const saved = useCharacters();
  const me = useMe();
  const admin = () => isAdmin(me);
  const p = () => props.item.settings;
  const versions = useVersions(() => props.item.id);
  // A list's copy of the item lacks its file size and timing, which only its own read carries.
  const detail = useDetail(() => props.item.id);
  const full = (): StoreMedia => ({ ...props.item, ...ready(detail) });
  const kind = () => galleryOf(props.item.kind);
  const searchTag = (tag: string) => showFiltered(navigate, kind(), { q: tag });
  // An import's embedded generation metadata: its tool and model name (the prompt and seed are its own).
  const source = () => {
    const m = props.item.sourceMetadata as
      | { metadata?: string; model_name?: string; generation?: Embedded }
      | undefined;
    return m?.metadata ? { ...m.generation, tool: m.metadata, model: m.model_name } : undefined;
  };
  const madeWith = (): Resource[] => {
    const used = source()?.resources ?? [];
    const model = source()?.model;
    // A file names its model apart from its LoRAs.
    return model && !used.some((r) => KINDS[r.type?.toLowerCase() ?? ""] === "Checkpoint")
      ? [{ name: model, type: "model" }, ...used]
      : used;
  };
  // A model's or LoRA's row opens the gallery filtered to it.
  const showIn = (facet: ["model" | "lora" | "character", string]): FactLink => ({
    href: GALLERIES[kind()],
    title: "Show in Gallery",
    open: () => showFacet(navigate, kind(), ...facet),
  });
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
  const copies = () => (upscaleOf() && ready(upscales)) || [];
  const upscale = () => copies().find((x) => x.id === (props.item.upscaleId ?? props.item.id));
  const output = (): Fact[] => [
    ...outputRows(
      full(),
      props.item.action === "upscale"
        ? ready(versions)?.find((v) => v.id === props.item.parentId)
        : undefined,
      upscale() && upscaleNames.name(upscale()!, copies()),
      upscale()?.strength,
    ),
    ["File Size", detail.isPending ? READING : undefined],
  ];
  const modelRow = (): Fact => {
    const name = named(props.item.model, props.item.modelName);
    if (!name) return ["Model", props.item.model, "stored"];
    const cloudy = admin() && cloud.data?.some((m) => m.id === props.item.model) ? " · Cloud" : "";
    return [
      "Model",
      (admin() ? name : plainModelName(name)) + cloudy,
      showIn(["model", props.item.model]),
      // Administration › Models opens a model Radiance serves.
      admin() && ready(models)?.some((m) => m.id === props.item.model)
        ? `/administration/models?model=${encodeURIComponent(props.item.model)}`
        : undefined,
    ];
  };
  // Those deleted since are named no longer. A character's own pictures show them too.
  const characters = (): LoraFact[] =>
    (ready(saved) ?? [])
      .filter((c) => props.item.characters?.includes(c.id) || picturesOf(c).includes(props.item.id))
      .map((c) => ({
        name: c.name,
        how: showIn(["character", String(c.id)]),
        action: (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Edit ${c.name}`}
            onClick={() => openCharacter({ character: c })}
          >
            Edit
          </Button>
        ),
      }));
  const generation = (): Fact[] => [
    modelRow(),
    [
      "Ran On",
      admin() && p().served && p().served !== props.item.model ? modelName(p().served!) : undefined,
    ],
    ...settingRows(
      props.item,
      ready(models)?.find((m) => m.id === props.item.model)?.capabilities.audioKind === "music",
    ),
  ];
  // Only what a job made has times.
  const timing = (): Fact[] =>
    detail.isPending && props.item.jobId ? [["Total", READING]] : timingRows(full());
  const timingSummary = () => timing().find(([label]) => label === "Total")?.[1];
  return (
    <div class="space-y-3 select-text">
      <TitleSection
        title={props.item.title}
        actions={
          <Button
            size="sm"
            variant="ghost"
            label="Title & Notes"
            class={["mt-0.5 md:mt-1", { "-mr-2": !props.item.title }]}
            onClick={() => openRename(props.item)}
          >
            <Icon of={PenLine} />
          </Button>
        }
      >
        <Show when={props.item.notes}>
          <div class="mt-1 flex items-start justify-between gap-2">
            <LongText of={props.item.id} class="whitespace-pre-line text-foreground/90">
              {props.item.notes}
            </LongText>
            <CopyButton
              text={props.item.notes}
              label="Copy Notes"
              class="-my-1 -mr-2 opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
            />
          </div>
        </Show>
        <Show when={props.item.caption}>
          <Show when={props.item.notes}>
            <p class="mt-2.5 text-xs font-semibold text-muted">Caption</p>
          </Show>
          <LongText
            of={props.item.id}
            class={props.item.notes ? "mt-0.5 text-muted" : "mt-1.5 text-muted"}
          >
            {props.item.caption}
          </LongText>
        </Show>
        <Show when={props.item.tags?.length}>
          <div class="mt-2.5">
            <TagList
              items={props.item.tags!.toSorted(collate)}
              of={props.item.id}
              class="gap-1.5 pointer-coarse:gap-y-3"
            >
              {(t) => (
                <Chip size="sm" onClick={() => searchTag(t)}>
                  <span class="truncate">{t}</span>
                </Chip>
              )}
            </TagList>
          </div>
        </Show>
      </TitleSection>
      {/* A sound's words are on its stage. */}
      <Show when={props.item.kind !== "audio" && props.item.prompt}>
        <PromptSection prompt={props.item.prompt} negative={p().negative} of={props.item.id} />
      </Show>
      <Show when={madeWith().length}>
        <MadeWith used={madeWith()} />
      </Show>
      <PromptHistory steps={full().history} of={props.item.id} />
      <LoraSection
        title={characters().length > 1 ? "Characters" : "Character"}
        items={characters()}
      />
      <Show when={props.item.model}>
        <FactSection title="Generation" rows={generation()} />
      </Show>
      <Show when={p().loras?.length}>
        <Loras item={props.item} showIn={(lora) => showIn(["lora", lora])} />
      </Show>
      <Show when={admin() ? source() : undefined}>
        {(e) => (
          <>
            <FactSection
              collapsible
              defaultOpen={false}
              summary={[e().tool, e().model].filter(Boolean).join(" · ") || undefined}
              title="Embedded Metadata"
              rows={[
                ["Guidance", e().guidance],
                ["Made With", e().tool],
                ["Model", e().model],
                ["Sampler", e().sampler],
                ["Scheduler", e().scheduler],
                ["Steps", e().steps],
                ...(e().settings ?? []).map((x): Fact => [x.name, x.value]),
              ]}
            />
          </>
        )}
      </Show>
      <Lineage item={props.item} />
      <FileSection rows={output()} />
      <Show when={admin()}>
        <FactSection
          collapsible
          defaultOpen={false}
          summary={timingSummary()}
          title="Timing"
          rows={timing()}
          keep
        />
      </Show>
    </div>
  );
}
