import { useNavigate } from "@solidjs/router";
import { PenLine } from "lucide";
import { createMemo, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { collate } from "../../lib/sort";
import { ready } from "../../queries/client";
import { useLibraryItems } from "../../queries/library";
import { useDetail, useUpscales, useVersions } from "../../queries/media";
import { useCloudModels, useModelNameOrId, useModels } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { CopyButton } from "../../ui/copy-button";
import { DetailSection as Section } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { LongText } from "../../ui/long-text";
import { TagList } from "../../ui/tag-list";
import { usePageHere } from "../browse/page";
import { isLora, matchInstalledLora } from "../browse/prompt";
import { openRename } from "../gallery/dialogs";
import { GALLERIES, showFacet, showFiltered, type Kind } from "../gallery/state";
import {
  FactSection,
  FileSection,
  PromptSection,
  TitleSection,
  type Fact,
  type FactLink,
} from "./detail-parts";
import { outputRows, plainModelName, settingRows, timingRows } from "./facts";
import { Lineage } from "./lineage";
import { LoraSection, useLoraFacts, type LoraFact } from "./lora-section";
import { useUpscaleNames } from "./upscale";

/** The item's details, once its versions and file first land, so nothing moves when they do. */
export function Details(props: { item: StoreMedia }) {
  const versions = useVersions(() => props.item.id);
  const detail = useDetail(() => props.item.id);
  const settled = createMemo<boolean>((was) => !!was || (!versions.isPending && !detail.isPending));
  return (
    <Show when={settled()}>
      <Body item={props.item} />
    </Show>
  );
}

const KINDS: Record<string, string> = {
  checkpoint: "Checkpoint",
  model: "Checkpoint",
  lora: "LoRA",
};

/** What an import's post or file says made it, beyond its prompt and seed. */
type Embedded = {
  guidance?: string;
  resources?: {
    modelId?: number;
    versionId?: number;
    name?: string;
    type?: string;
    weight?: number;
    version?: string;
    baseModel?: string;
  }[];
  sampler?: string;
  scheduler?: string;
  settings?: { name: string; value: string }[];
  steps?: string;
};

/** Title, notes, caption and tags, then prompt, generation, versions and origin, file, and timing. */
function Body(props: { item: StoreMedia }) {
  const navigate = useNavigate();
  const models = useModels(),
    modelName = useModelNameOrId(),
    cloud = useCloudModels();
  const loraFacts = useLoraFacts();
  const loraRecords = useLibraryItems(() => "loras");
  const library = () => ready(loraRecords) ?? [];
  const pageHere = usePageHere();
  const me = useMe();
  const admin = () => isAdmin(me);
  const p = () => props.item.settings;
  const versions = useVersions(() => props.item.id);
  // A list's copy of the item lacks its file size and timing, which only its own read carries.
  const detail = useDetail(() => props.item.id);
  const full = (): StoreMedia => ({ ...props.item, ...ready(detail) });
  const kind = () => props.item.kind as Kind;
  const searchTag = (tag: string) => showFiltered(navigate, kind(), { q: tag });
  // An import's embedded generation metadata: its tool and model name (the prompt and seed are its own).
  const source = () => {
    const m = props.item.sourceMetadata as
      | { metadata?: string; model_name?: string; generation?: Embedded }
      | undefined;
    return m?.metadata ? { ...m.generation, tool: m.metadata, model: m.model_name } : undefined;
  };
  /** The models and LoRAs an import was made with, each opening its page. */
  const madeWith = () => {
    const used = source()?.resources ?? [];
    const model = source()?.model;
    // A file names its model apart from its LoRAs.
    const all =
      model && !used.some((r) => KINDS[r.type?.toLowerCase() ?? ""] === "Checkpoint")
        ? [{ name: model, type: "model" }, ...used]
        : used;
    return all.flatMap((r: NonNullable<Embedded["resources"]>[number]): LoraFact[] => {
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
  };
  // A model's or LoRA's row opens the gallery filtered to it.
  const showIn = (facet: ["model" | "lora", string]): FactLink => ({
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
    if (!name) return ["Model", props.item.model, "stored"];
    const cloudy = admin() && cloud.data?.some((m) => m.id === props.item.model) ? " · Cloud" : "";
    return [
      "Model",
      (admin() ? name : plainModelName(name)) + cloudy,
      showIn(["model", props.item.model]),
    ];
  };
  const loras = () =>
    (p().loras ?? []).map((l): LoraFact => {
      const name = named(l.name, props.item.loraNames?.[l.name]);
      return {
        ...loraFacts(l.name),
        name: name ?? l.name,
        strength: l.strength,
        how: name ? showIn(["lora", l.name]) : "stored",
      };
    });
  const generation = (): Fact[] => [
    modelRow(),
    [
      "Ran On",
      admin() && p().served && p().served !== props.item.model ? modelName(p().served!) : undefined,
    ],
    ["Fallback", admin() ? props.item.fallback : undefined],
    ...settingRows(
      props.item,
      ready(models)?.find((m) => m.id === props.item.model)?.capabilities.audioKind === "music",
    ),
  ];
  const sentDiffers = () => {
    const sent = p().sent?.trim();
    return Boolean((sent && sent !== props.item.prompt.trim()) || p().sentNegative);
  };
  const timing = () => timingRows(full());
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
      <LoraSection title="Models & LoRAs" items={madeWith()} />
      <Show when={sentDiffers()}>
        <Section
          collapsible
          defaultOpen={false}
          title="Sent Prompt"
          copy={{ text: p().sent || props.item.prompt, label: "Copy Sent Prompt" }}
        >
          <LongText of={props.item.id}>{p().sent || props.item.prompt}</LongText>
          <Show when={p().sentNegative}>
            <LongText of={props.item.id} class="mt-2 text-muted">
              <span class="text-foreground">Negative: </span>
              {p().sentNegative}
            </LongText>
          </Show>
        </Section>
      </Show>
      <Show when={props.item.model}>
        <FactSection title="Generation" rows={generation()} />
      </Show>
      <LoraSection items={loras()} />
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
