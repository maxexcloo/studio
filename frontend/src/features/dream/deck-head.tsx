import { Show } from "solid-js";

import { reportError } from "../../queries/client";
import { isDecided, sendUndo, useDeckFacets, type DeckView } from "../../queries/dream";
import { useProjects } from "../../queries/dream-projects";
import { useCloudModels, useModelName, useModels } from "../../queries/models";
import { FilterFacets, FilterPopup, type FilterFacet } from "../../ui/filter-popup";
import { ShowMenu } from "../../ui/show-menu";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import {
  bringBack,
  isOff,
  lastJudged,
  letGo,
  popJudged,
  prefs,
  pushJudged,
  reviveLater,
  savePrefs,
  setFront,
  setMember,
  takeOff,
} from "./state";

export const KINDS = [
  { value: "", label: "All" },
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
] as const;

/** All, Images or Videos, remembered. */
export const KindMenu = () => (
  <ShowMenu
    value={prefs.kind}
    options={[...KINDS]}
    onChange={(kind) => savePrefs({ kind: kind as DeckView["kind"] })}
  />
);

/** Where the deck's cards came from, as its Filters name them. */
const SOURCES: Record<string, string> = {
  comparisons: "Comparisons",
  ideas: "New Ideas",
  likes: "From Your Likes",
  projects: "Projects",
};

/** The deck's Filters: where cards came from, their model and project, among those its ready cards have. */
export function DeckFilters() {
  const facets = useDeckFacets(() => prefs);
  const models = useModels();
  const cloud = useCloudModels();
  const projects = useProjects();
  const modelName = useModelName();
  const named = (ids: string[]) =>
    ids
      .map((id) => ({ value: id, label: modelName(id) }))
      .filter((o) => o.label)
      .sort((a, b) => a.label.localeCompare(b.label));
  const facetList = (): FilterFacet[] => {
    const f = facets.data;
    const list: FilterFacet[] = [];
    // A filter in use stays, so it can be put back, even once no card has it.
    const keep = (ids: string[], current: string) =>
      current && !ids.includes(current) ? [...ids, current] : ids;
    const sources = keep(f?.sources ?? [], prefs.source);
    if (sources.length > 1 || prefs.source)
      list.push({
        title: "Made From",
        value: prefs.source,
        options: sources.map((s) => ({ value: s, label: SOURCES[s] ?? s })),
        onChange: (source) => savePrefs({ source }),
      });
    // Names wait for the model lists, so no ID shows meanwhile.
    const modelIds = models.isSuccess && cloud.isSuccess ? keep(f?.models ?? [], prefs.model) : [];
    if (modelIds.length > 1 || prefs.model)
      list.push({
        title: "Model",
        value: prefs.model,
        options: named(modelIds),
        onChange: (model) => savePrefs({ model }),
      });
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
    return list;
  };
  const active = () => [prefs.source, prefs.model, prefs.project].filter(Boolean).length;
  return (
    <Show when={facetList().length}>
      <FilterPopup
        active={active()}
        onReset={() => savePrefs({ source: "", model: "", project: "" })}
      >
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

/** The deck's order: mixed, or by when Dream made each card. */
export const DeckSort = () => (
  <SortMenu
    groups={SORTS}
    value={prefs.sort}
    onChange={(sort) => savePrefs({ sort })}
    fallback="mixed"
  />
);

/**
 * Takes the last judged card, or result of a card with several, back onto the top of the deck at
 * once, so each Undo steps back one more verdict; the card leaves again if Studio refuses.
 */
export function undoLast() {
  const j = lastJudged();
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
