import { createMemo, Show } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { isLora, matchInstalledLora } from "../../app/browse/browse-prompt";
import { civitaiPage } from "../../app/browse/civitai-link";
import { byName } from "../../lib/lists/sort";
import { dateTime, duration, whole } from "../../lib/values/format";
import { ready } from "../../queries/client/client";
import { Chip } from "../../ui/buttons/chips";
import { DetailSection } from "../../ui/rows/detail-section";
import { TagList } from "../../ui/rows/tag-list";
import { lengthOf } from "../browse/inline-video";
import {
  FactSection,
  FileSection,
  PromptSection,
  TitleSection,
  type Fact,
} from "../viewer/details/detail-parts";
import { LoraSection, useLoraFacts, type LoraFact } from "../viewer/details/lora-section";
import { isModel, refsOf, useInstalls, withMade } from "./civitai-actions";
import { WaitingRun } from "./civitai-clone";
import { Comments } from "./civitai-comments";
import { InlineInstall, InstallMissing } from "./civitai-install";
import { ListPicker, useSaved } from "./civitai-lists";
import type { Mine } from "./civitai-mine";
import { installable, mature, ratingName, reactions, showOnly, typeName } from "./civitai-options";
import { mediaName } from "./civitai-tiles";
import { useCivitaiMetadata, useCivitaiResources } from "./queries";

type RecipeProps = {
  item: CivitaiItem;
  mine: Mine;
  /** Opens a model at a version. */
  onModel: (id: number, version: number, name: string) => void;
  /** Leaves the viewer for a listing of the creator's or a tag's. */
  onLeave: () => void;
  /** What its file and Civitai's names add is still being read. */
  reading?: boolean;
};

/**
 * An image's or video's Details, in the gallery viewer's order: its title and tags, prompt, how it
 * was made, where it came from, its collections and file, then its comments. What its
 * post says shows at once, and what its own file and Civitai add once read.
 */
export function Recipe(props: RecipeProps) {
  // One per item, so each one's reads start and end with it.
  return (
    <Show when={props.item.id} keyed>
      <Read {...props} />
    </Show>
  );
}

function Read(props: RecipeProps) {
  const made = useCivitaiMetadata(() => props.item.id);
  return (
    <Made {...props} item={withMade(props.item, ready(made)?.metadata)} reading={made.isPending} />
  );
}

/** An image's or video's Details, in the gallery viewer's order. */
function Made(props: RecipeProps) {
  const saved = useSaved();
  const ref = () => ({ kind: "media" as const, id: props.item.id, name: mediaName(props.item) });
  const tab = () => (props.item.kind === "video" ? "videos" : "images");
  const leave = (patch: Parameters<typeof showOnly>[0]) => {
    props.onLeave();
    showOnly(patch);
  };
  // Civitai's own figure, else the clip's once it has loaded.
  const length = () =>
    props.item.kind === "video"
      ? props.item.duration || lengthOf(String(props.item.id))
      : undefined;
  const likes = () => reactions(props.item.stats);
  return (
    <div class="space-y-3">
      <TitleSection title={mediaName(props.item)}>
        <Show when={props.item.tags?.length}>
          <div class="mt-2">
            <TagList
              items={props.item.tags!.toSorted(byName)}
              of={props.item.id}
              class="gap-1.5 pointer-coarse:gap-y-3"
            >
              {(t) => (
                <Chip size="sm" onClick={() => leave({ tab: tab(), mediaTag: { ...t } })}>
                  <span class="truncate">{t.name}</span>
                </Chip>
              )}
            </TagList>
          </div>
        </Show>
      </TitleSection>
      <Generation {...props} />
      <FactSection
        title="Origin"
        rows={[
          [
            "Creator",
            props.item.username,
            {
              href: creatorPage(props.item.username),
              open: () => leave({ tab: tab(), creator: props.item.username }),
            },
          ],
          [
            "From",
            "Civitai",
            {
              href: civitaiPage(props.item.source, mature(props.item.nsfwLevel)),
              title: "Open on Civitai",
              open: () =>
                void open(
                  civitaiPage(props.item.source, mature(props.item.nsfwLevel)),
                  "_blank",
                  "noreferrer",
                ),
            },
          ],
          ["Likes", likes() ? whole(likes()) : undefined],
          ["Rating", ratingName(props.item.nsfwLevel)],
        ]}
      />
      <Show when={saved.of(ref())}>
        <DetailSection title="Collections">
          <ListPicker item={ref()} />
        </DetailSection>
      </Show>
      <FileSection
        rows={[
          [
            "Dimensions",
            props.item.width ? `${props.item.width} × ${props.item.height}` : undefined,
          ],
          ["Length", length() ? duration(length()!) : undefined],
          ["Made", props.item.createdAt && dateTime(Date.parse(props.item.createdAt))],
        ]}
      />
      <Comments kind="media" id={props.item.id} />
    </div>
  );
}

/** A creator's page on Civitai, which a new tab opens. */
const creatorPage = (username: string) =>
  `https://civitai.com/user/${encodeURIComponent(username)}`;

/**
 * How an image or video was made, as the gallery's Details say it: its prompt, then its models and
 * LoRAs, each opening in Browse, with Install Missing for those this Studio could install, then its
 * settings.
 */
function Generation(props: Omit<RecipeProps, "onLeave">) {
  const made = () => props.item.generation;
  const named = useCivitaiResources(() => refsOf(props.item));
  // While Civitai's names are read, a file may still be one of the versions beside it.
  const resources = () => {
    const all = made()?.resources ?? [];
    return props.reading && all.some((r) => r.versionId) ? all.filter((r) => r.versionId) : all;
  };
  const used = createMemo(() =>
    resources().map((r) => {
      const ref = String(r.versionId ?? r.hash ?? "");
      return { ...r, model: ready(named)?.find((n) => n.ref === ref) };
    }),
  );
  const installs = useInstalls();
  const loraFacts = useLoraFacts();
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
  const items = () =>
    used().map((r): LoraFact => {
      const m = r.model;
      const type = m?.type ?? r.type;
      const byName = !m && isLora(type) && matchInstalledLora(r.name, props.mine.loras());
      const have = m
        ? props.mine.lora(m.libraryId)?.installed || props.mine.served(m.modelId)
        : byName;
      const library = have ? loraFacts((byName ? byName.id : m?.libraryId) ?? "") : {};
      const canInstall = !!(installs() && m && !have && installable(m.type));
      const fallbackModel =
        !have && isModel(type)
          ? props.mine.takers(
              m?.baseModel || props.item.baseModel || "",
              props.item.kind === "video" ? "video" : "image",
            )[0]?.name
          : undefined;
      const status = have
        ? "Installed"
        : fallbackModel
          ? `Runs on ${fallbackModel}`
          : !canInstall && m
            ? (props.mine.works(m.type, [m.baseModel ?? ""]) ?? "Won't Run Here")
            : !m && !props.reading && r.name && !r.versionId
              ? "Not Listed by Civitai"
              : "";
      return {
        // Civitai's API leaves out the models only its own generator runs.
        name:
          m?.name ??
          (r.name ||
            (named.fetchStatus === "fetching"
              ? "Loading…"
              : (isModel(type) && props.item.baseModel) || "Not Listed by Civitai")),
        strength: r.weight || undefined,
        about: [
          type ? typeName(type) : "Model",
          m?.version ?? r.version,
          m?.baseModel ?? r.baseModel,
          status,
        ],
        // As the Library describes one it has, else as its page does.
        description: library.description || m?.description,
        record: library.record,
        triggers: m?.triggers,
        how: m && {
          href: `https://civitai.com/models/${m.modelId}?modelVersionId=${m.versionId}`,
          open: () => props.onModel(m.modelId, m.versionId, m.name),
        },
        action: canInstall ? <InlineInstall version={m.versionId} /> : undefined,
      };
    });
  const rows = (): Fact[] => [
    ["Base Model", props.item.baseModel],
    ["Guidance", made()?.guidance],
    ["Made With", made()?.tool],
    ["Model", used().some((r) => isModel(r.model?.type ?? r.type)) ? undefined : made()?.model],
    ["Sampler", made()?.sampler],
    ["Scheduler", made()?.scheduler],
    ["Seed", made()?.seed],
    ["Steps", made()?.steps],
    ...(made()?.settings ?? []).map((x): Fact => [x.name, x.value]),
  ];
  return (
    <>
      <Show
        when={made()?.prompt}
        fallback={
          <Show when={!props.reading}>
            <DetailSection title="Prompt">
              <p class="text-sm text-muted">Its post doesn't share a prompt.</p>
            </DetailSection>
          </Show>
        }
      >
        {(prompt) => (
          <PromptSection prompt={prompt()} negative={made()?.negative} of={props.item.id} />
        )}
      </Show>
      <LoraSection title="Models & LoRAs" items={items()} />
      <Show when={!props.reading && !items().length}>
        <DetailSection title="Models & LoRAs">
          <p class="text-sm text-muted">Its post doesn't share its models or LoRAs.</p>
        </DetailSection>
      </Show>
      <div class="space-y-2 empty:hidden">
        <InstallMissing versions={[...new Set(missing())]} />
        <WaitingRun id={props.item.id} />
      </div>
      <FactSection title="Generation" rows={rows()} />
    </>
  );
}
