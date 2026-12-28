import { ArrowLeft } from "lucide";
import { For, Show } from "solid-js";

import { leave } from "../../lib/back";
import { ios } from "../../lib/viewport";
import { ready } from "../../queries/client";
import { useFamilyName, useModelNameOrId } from "../../queries/models";
import { runTitle, useThreadRuns } from "../../queries/runs";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { RATINGS } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { TITLES, useShownFacets } from "./facets";
import { COMPARISONS, LENGTHS, RANGES, ratingOf, VIEWED } from "./filters";
import { joined } from "./joined";
import { originName } from "./origins";
import {
  arrived,
  choices,
  choose,
  clearFilters,
  setTransient,
  SIMILAR,
  transient,
  unnarrow,
  viewIsOrigin,
  type Facet,
  type Kind,
} from "./state";

const threadName = (t: { origin: string[]; ref: string }) =>
  t.ref.startsWith("trail:") ? "Session" : t.origin.includes("dream") ? "Project" : "Chat";

/**
 * The thread the list is narrowed to. A chat's chip opens its runs, to narrow to one turn's
 * results or widen back to the whole chat.
 */
function ThreadChip(props: { kind: Kind }) {
  const t = () => transient(props.kind);
  const thread = () => t().thread!;
  const chat = () => thread().origin.includes("chat") && !thread().ref.startsWith("trail:");
  const runs = useThreadRuns(() =>
    chat() ? { kind: props.kind, origin: thread().origin, "origin-ref": thread().ref } : undefined,
  );
  const run = () => ready(runs)?.find((r) => r.id === t().set?.id);
  const label = () => {
    if (t().set) return `Run: ${t().set!.title || runTitle(run())}`;
    const name = threadName(thread());
    return thread().title ? `${name}: ${thread().title}` : `From ${name}`;
  };
  const menu = (): MenuItem[] | undefined =>
    chat() && ready(runs)?.length
      ? [
          {
            label: "Whole Chat",
            checked: !t().set,
            onSelect: () => setTransient(props.kind, { ...t(), set: undefined }),
          },
          ...ready(runs)!.map((r, i) => ({
            section: i ? undefined : "Runs",
            label: runTitle(r),
            hint: String(r.members),
            checked: t().set?.id === r.id,
            onSelect: () =>
              setTransient(props.kind, { ...t(), set: { id: r.id, title: runTitle(r) } }),
          })),
        ]
      : undefined;
  return (
    <FilterChip
      label={label()}
      menu={menu()}
      onRemove={() => setTransient(props.kind, { ...t(), thread: undefined, set: undefined })}
    />
  );
}

/** Active filters as chips: in the toolbar's row on desktop, under it on phones. */
export function FilterChips(props: { kind: Kind; inline?: boolean }) {
  const modelName = useModelNameOrId(),
    familyName = useFamilyName();
  const c = () => choices(props.kind);
  const t = () => transient(props.kind);
  const facetChips = () =>
    (Object.keys(TITLES) as Facet[])
      .filter((f) => f !== "origin" || !viewIsOrigin(c()))
      .flatMap((f) => c()[f].map((v) => ({ f, v })));
  // The counts name only a chosen value, so a gallery with none chosen doesn't read them: they
  // list every tag, and every item made rereads them.
  const facets = useShownFacets(
    () => props.kind,
    () => facetChips().length > 0,
  );
  // A facet's own label names a Library record however its items spell it, and reads a model
  // nothing names as words; until the facets load, a model reads as its list names it.
  const name = (f: Facet, v: string) => {
    const hit = facets.values(f).find((x) => x.value === v);
    return (
      (hit?.label && hit.label !== hit.value && hit.label) ||
      (f === "model"
        ? modelName(v)
        : f === "family"
          ? familyName(v)
          : f === "origin"
            ? originName(v)
            : v)
    );
  };
  const chips = () =>
    (Object.keys(TITLES) as Facet[]).flatMap((f) =>
      joined(
        facetChips()
          .filter((x) => x.f === f)
          .map((x) => ({ value: x.v, count: 0 })),
        (v) => name(f, v.value),
      ).map((v) => ({ f, v: v.value, ids: v.ids })),
    );
  // Review keeps its filters in Filters alone, and the View menu names a saved view, so only what
  // either is narrowed to shows.
  const review = () => c().view === "review";
  const plain = () => review() || !!c().saved;
  const led = () => arrived(props.kind) || !!t().review;
  const narrowed = () => !!(t().ids || t().thread || t().similar || t().set);
  const filtered = () =>
    !plain() &&
    !!(
      facetChips().length ||
      c().date ||
      ratingOf(c()) ||
      c().viewed ||
      c().comparison ||
      c().originals ||
      c().length !== "any"
    );
  // Beside Back, Review's one chip leaves nothing more to reset.
  const reset = () => {
    const kind = props.kind;
    clearFilters(kind, c().q);
    setTransient(kind, {});
  };
  return (
    <ActiveFilters
      inline={props.inline}
      active={led() || narrowed() || filtered()}
      onReset={!review() && (narrowed() || filtered()) ? reset : undefined}
    >
      <Show when={led()}>
        <Button
          variant="ghost"
          size="sm"
          label="Back"
          // Back to where the narrowing came from, which drops it (`memory.ts`); iOS, which keeps
          // one entry, drops it here, as does a link opened directly.
          onClick={() => {
            const kind = props.kind;
            // A Review narrowed on the gallery itself has an entry of its own (`useNarrowHistory`).
            if (!arrived(kind)) return leave(() => unnarrow(kind), "narrow");
            leave(() => unnarrow(kind));
            if (ios) unnarrow(kind);
          }}
        >
          <Icon of={ArrowLeft} />
        </Button>
      </Show>
      <Show when={t().ids}>
        <FilterChip
          label="Chat Results"
          onRemove={() => setTransient(props.kind, { ...t(), ids: undefined })}
        />
      </Show>
      <Show when={t().thread}>
        <ThreadChip kind={props.kind} />
      </Show>
      <Show when={t().similar}>
        {(s) => (
          <FilterChip
            label={`Similar to ${s().title}`}
            menu={(Object.keys(SIMILAR) as (keyof typeof SIMILAR)[]).map((k) => ({
              label: SIMILAR[k],
              checked: c().similar === k,
              onSelect: () => choose(props.kind, { similar: k }),
            }))}
            onRemove={() => setTransient(props.kind, { ...t(), similar: undefined })}
          />
        )}
      </Show>
      <Show when={!t().thread && t().set}>
        {(s) => (
          <FilterChip
            label={`Run: ${s().title}`}
            onRemove={() => setTransient(props.kind, { ...t(), set: undefined })}
          />
        )}
      </Show>
      <Show when={!plain()}>
        {/* The single choices, then the counted values, each in the Filters panel's order. */}
        <Show when={c().comparison}>
          <FilterChip
            label={COMPARISONS[c().comparison as keyof typeof COMPARISONS]}
            onRemove={() => choose(props.kind, { comparison: "" })}
          />
        </Show>
        <Show when={c().date}>
          <FilterChip
            label={RANGES[c().date as keyof typeof RANGES].label}
            onRemove={() => choose(props.kind, { date: "" })}
          />
        </Show>
        <Show when={c().length !== "any"}>
          <FilterChip
            label={LENGTHS[c().length as keyof typeof LENGTHS].label}
            onRemove={() => choose(props.kind, { length: "any" })}
          />
        </Show>
        <Show when={c().originals}>
          <FilterChip
            label="Originals Only"
            onRemove={() => choose(props.kind, { originals: false })}
          />
        </Show>
        <Show when={ratingOf(c())}>
          <FilterChip
            label={RATINGS[ratingOf(c()) as keyof typeof RATINGS]}
            onRemove={() => choose(props.kind, { rating: "" })}
          />
        </Show>
        <Show when={c().viewed}>
          <FilterChip
            label={VIEWED[c().viewed as keyof typeof VIEWED]}
            onRemove={() => choose(props.kind, { viewed: "" })}
          />
        </Show>
        <For each={chips()} keyed={(x) => `${x.f} ${x.v}`}>
          {(chip) => (
            <FilterChip
              label={name(chip().f, chip().v)}
              onRemove={() =>
                choose(props.kind, {
                  [chip().f]: c()[chip().f].filter((v) => !chip().ids.includes(v)),
                })
              }
            />
          )}
        </For>
      </Show>
    </ActiveFilters>
  );
}
