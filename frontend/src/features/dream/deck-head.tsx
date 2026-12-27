import { Show } from "solid-js";

import type { DreamCard } from "../../api/types.gen";
import { reportError } from "../../queries/client";
import {
  isDecided,
  sendUndo,
  useDeckFacets,
  useDeckPage,
  useDreamCount,
  type DeckView,
} from "../../queries/dream";
import { useProjects } from "../../queries/dream-projects";
import { useLoraTitles } from "../../queries/library";
import { useCloudModels, useFamilyName, useModelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { FilterFacets, type FilterFacet } from "../../ui/filter-facets";
import { FilterPopup } from "../../ui/filter-popup";
import { Menu } from "../../ui/menu";
import { familyOrder } from "../../ui/menu-items";
import { SHOW_TRIGGER } from "../../ui/show-menu";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { LENGTHS } from "../gallery/filters";
import { prefs, randomSeed, savePrefs } from "./deck-prefs";
import {
  activeFilters,
  bringBack,
  clearMembers,
  dropJudged,
  isOff,
  lastJudged,
  letGo,
  NO_FILTERS,
  popJudged,
  pushJudged,
  revivedShown,
  reviveLater,
  setFront,
  setMember,
  takeOff,
} from "./state";

export const KINDS = [
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
] as const;

/** Images or Videos, remembered, with each kind's live count in the menu and trigger. */
export function KindMenu() {
  const count = useDreamCount();
  const deck = useDeckPage(() => prefs);
  const perKind = (): Record<"image" | "video", number> | undefined => {
    if (!count.isSuccess) return undefined;
    return { image: count.data.image.ready, video: count.data.video.ready };
  };
  const kind = (): "image" | "video" => (prefs.kind === "video" ? "video" : "image");
  const shownCount = (): number | undefined => {
    if (activeFilters(prefs)) {
      if (!deck.isSuccess) return undefined;
      const cards = deck.data.cards ?? [];
      const base = deck.data.total ?? cards.length;
      const gone = cards.filter((c) => isOff(c.id)).length;
      const back = revivedShown().filter((c) => !cards.some((x) => x.id === c.id)).length;
      return Math.max(0, base - gone + back);
    }
    return perKind()?.[kind()];
  };
  const label = () => KINDS.find((k) => k.value === kind())!.label;
  return (
    <Menu
      label="Show"
      placement="bottom-start"
      items={() => {
        const totals = perKind();
        return KINDS.map((k) => ({
          label: k.label,
          hint: totals ? String(totals[k.value]) : undefined,
          checked: k.value === kind(),
          onSelect: () => savePrefs({ kind: k.value }),
        }));
      }}
      trigger={(p) => (
        <Button {...p} variant="ghost" menu class={[SHOW_TRIGGER, "shrink-0"]}>
          <span class="truncate">{label()}</span>
          <Show when={shownCount() !== undefined}>
            <span class="shrink-0 font-normal text-muted tabular-nums">{shownCount()}</span>
          </Show>
        </Button>
      )}
    />
  );
}

const ASPECTS: Record<string, string> = {
  landscape: "Landscape",
  portrait: "Portrait",
  square: "Square",
};

const FORMATS: Record<string, string> = {
  pair: "Comparison",
  set: "Series",
  single: "Single",
};

/** Where the deck's cards came from, as its Filters name them. */
const SOURCES: Record<string, string> = {
  comparisons: "Comparisons",
  ideas: "New Ideas",
  likes: "From Your Likes",
  projects: "Projects",
};

const LENGTH_ORDER = ["short", "medium", "long", "extended"] as const;

/** The deck's Filters, A–Z by section, among the traits its ready cards actually have. */
export function DeckFilters() {
  const facets = useDeckFacets(() => prefs);
  const models = useModels();
  const cloud = useCloudModels();
  const projects = useProjects();
  const familyName = useFamilyName();
  const modelName = useModelName();
  const loraTitle = useLoraTitles();
  const named = (ids: string[], fallback?: Record<string, string> | null) =>
    ids
      .map((id) => ({ value: id, label: modelName(id) || fallback?.[id] || "" }))
      .filter((o) => o.label)
      .sort((a, b) => a.label.localeCompare(b.label));
  const facetList = (): FilterFacet[] => {
    const f = facets.data;
    const list: FilterFacet[] = [];
    // A filter in use stays, so it can be put back, even once no card has it.
    const keep = (ids: string[], current: string) =>
      current && !ids.includes(current) ? [...ids, current] : ids;
    const aspects = keep(f?.aspects ?? [], prefs.aspect);
    if (aspects.length > 1 || prefs.aspect)
      list.push({
        title: "Aspect Ratio",
        value: prefs.aspect,
        options: aspects
          .map((a) => ({ value: a, label: ASPECTS[a] ?? a }))
          .sort((a, b) => a.label.localeCompare(b.label)),
        onChange: (aspect) => savePrefs({ aspect }),
      });
    // Server facets carry display names too, so models and families stay named even when unloaded.
    const modelsReady = models.isSuccess && (cloud.isSuccess || cloud.isError);
    const families = keep(f?.families ?? [], prefs.family);
    if (families.length > 1 || prefs.family) {
      const options = families
        .map((id) => ({
          value: id,
          label: f?.familyNames?.[id] || (modelsReady ? familyName(id) : ""),
        }))
        .filter((o) => o.label)
        .sort((a, b) => familyOrder(a.label, b.label));
      if (options.length > 1 || prefs.family)
        list.push({
          title: "Family",
          value: prefs.family,
          options,
          onChange: (family) => savePrefs({ family }),
        });
    }
    const formats = keep(f?.formats ?? [], prefs.format);
    if (formats.length > 1 || prefs.format)
      list.push({
        title: "Format",
        value: prefs.format,
        options: formats
          .map((x) => ({ value: x, label: FORMATS[x] ?? x }))
          .sort((a, b) => a.label.localeCompare(b.label)),
        onChange: (format) => savePrefs({ format }),
      });
    const lengths = keep(f?.lengths ?? [], prefs.length);
    if (lengths.length > 1 || prefs.length)
      list.push({
        title: "Length",
        scale: true,
        value: prefs.length,
        options: LENGTH_ORDER.filter((l) => lengths.includes(l)).map((l) => ({
          value: l,
          label: LENGTHS[l].label,
        })),
        onChange: (length) => savePrefs({ length }),
      });
    const loras = keep(f?.loras ?? [], prefs.lora);
    if (loras.length > 0 || prefs.lora) {
      const options = loras
        .map((l) => ({ value: l, label: loraTitle(l) ?? "" }))
        .filter((o) => o.label)
        .sort((a, b) => a.label.localeCompare(b.label));
      if (options.length > 0)
        list.push({
          title: "LoRA",
          value: prefs.lora,
          options,
          onChange: (lora) => savePrefs({ lora }),
        });
    }
    const sources = keep(f?.sources ?? [], prefs.source);
    if (sources.length > 1 || prefs.source)
      list.push({
        title: "Made From",
        value: prefs.source,
        options: sources
          .map((s) => ({ value: s, label: SOURCES[s] ?? s }))
          .sort((a, b) => a.label.localeCompare(b.label)),
        onChange: (source) => savePrefs({ source }),
      });
    const modelIds = keep(f?.models ?? [], prefs.model);
    if (modelIds.length > 1 || prefs.model) {
      const options = named(modelIds, f?.modelNames);
      if (options.length > 1 || prefs.model)
        list.push({
          title: "Model",
          value: prefs.model,
          options,
          onChange: (model) => savePrefs({ model }),
        });
    }
    const projectIds = keep((f?.projects ?? []).map(String), prefs.project);
    const projectName = (id: string) =>
      (projects.isSuccess ? projects.data : []).find((p) => String(p.id) === id)?.name;
    if (projectIds.length > 0 || prefs.project)
      list.push({
        title: "Project",
        value: prefs.project,
        options: projectIds
          .map((id) => ({ value: id, label: projectName(id) ?? "" }))
          .filter((o) => o.label)
          .sort((a, b) => a.label.localeCompare(b.label)),
        onChange: (project) => savePrefs({ project }),
      });
    if ((f?.setAside ?? 0) > 0 || prefs.status)
      list.push({
        title: "Status",
        value: prefs.status,
        required: true,
        scale: true,
        options: [
          { value: "", label: "Ready" },
          { value: "discarded", label: "Set Aside" },
        ],
        onChange: (status) => savePrefs({ status: status as DeckView["status"] }),
      });
    return list;
  };
  const active = () => activeFilters(prefs);
  return (
    <Show when={facetList().length}>
      <FilterPopup active={active()} onReset={() => savePrefs(NO_FILTERS)}>
        <FilterFacets facets={facetList()} />
      </FilterPopup>
    </Show>
  );
}

const SORTS: SortChoice<DeckView["sort"]>[][] = [
  [{ value: "mixed", label: "Mixed" }],
  [
    { value: "newest", label: "Newest First" },
    { value: "oldest", label: "Oldest First" },
  ],
];

/** The deck's order: mixed (rotated each time Mixed is chosen), or by when Dream made each card. */
export const DeckSort = () => (
  <SortMenu
    groups={SORTS}
    value={prefs.sort}
    onChange={(sort) => savePrefs(sort === "mixed" ? { sort, seed: randomSeed() } : { sort })}
    fallback="mixed"
  />
);

/** Takes a judged card off the deck while its verdict goes to Studio; it comes back if Studio refuses. */
export const takeCard = (card: DreamCard, sending: Promise<unknown>) => {
  takeOff(card.id, true);
  letGo(card.id);
  return sending.then(
    () => true,
    (error: unknown) => {
      // Decided elsewhere already, it stays off with nothing to undo.
      if (!isDecided(error)) {
        bringBack(card);
        takeOff(card.id, false);
        reportError(error);
      }
      dropJudged(card);
      clearMembers(card.id);
      return false;
    },
  );
};

/**
 * Takes the last judged card, or result of a card with several, back onto the top of the deck at
 * once, so each Undo steps back one more verdict; the card leaves again if Studio refuses.
 */
export function undoLast(j = lastJudged()) {
  if (!j) return;
  popJudged(j);
  reviveLater(j);
  if (j.media !== undefined) {
    setMember(j.card.id, j.media);
    setFront(j.card.id, j.media);
  }
  // A result of a card still being judged was never sent.
  if (j.media !== undefined && !isOff(j.card.id)) return;
  bringBack(j.card);
  takeOff(j.card.id, false);
  sendUndo(j.card).catch((error: unknown) => {
    takeOff(j.card.id, true);
    letGo(j.card.id);
    // A card that can no longer be undone leaves the stack, so Undo reaches the one before it.
    if (isDecided(error)) return;
    pushJudged(j);
    reportError(error);
  });
}
