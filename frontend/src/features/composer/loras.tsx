import { Check, Layers, Sparkles } from "lucide";
import { createMemo, createSignal, For, Show, untrack } from "solid-js";

import { thumbUrl } from "../../api/media";
import { persisted } from "../../lib/persisted";
import { byName } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { useLibraryItems, useLoras, type Lora as LibraryLora } from "../../queries/library";
import { useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty, LoadingState, Spinner } from "../../ui/empty";
import { FacetChoices, FilterPopup, FilterSection } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { Choice, PickerChip } from "../../ui/picker-chip";
import { pickerKeys } from "../../ui/picker-keys";
import { Segmented } from "../../ui/segmented";
import { type SortChoice, SortMenu } from "../../ui/sort-menu";
import { SearchField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { LoraRating } from "../library/lora-rating";
import { draft, updateDraft } from "./draft";
import { LoraStack, MAX } from "./lora-stack";
import { PickerColumns, PickerSwitch, SCROLLS } from "./picker";
import { editing, useCurrent } from "./submit";

const sort = (value: string): SortChoice<string> => ({ value, label: value });
const SORTS = [
  [sort("Most Used"), sort("Least Used")],
  [sort("Liked First")],
  [
    { value: "Name", label: "Name A–Z" },
    { value: "Name Z–A", label: "Name Z–A" },
  ],
];
const sorters = (
  titleOf: (name: string) => string,
): Record<string, (a: LibraryLora, b: LibraryLora) => number> => {
  const byTitle = (a: LibraryLora, b: LibraryLora) =>
    byName({ name: titleOf(a.name) }, { name: titleOf(b.name) });
  return {
    "Liked First": (a, b) =>
      Number(b.rating === "star") - Number(a.rating === "star") || byTitle(a, b),
    "Most Used": (a, b) => b.uses - a.uses || byTitle(a, b),
    "Least Used": (a, b) => a.uses - b.uses || byTitle(a, b),
    Name: byTitle,
    "Name Z–A": (a, b) => byTitle(b, a),
  };
};
/** The picker's choices, kept between openings. */
const [browse, setBrowse] = persisted("lora-picker", {
  scope: "fits" as "fits" | "all",
  sort: "Liked First",
  family: "",
});

/** The LoRAs chip, shown when the model takes LoRAs: those it offers beside the stack of chosen ones. */
export function LorasChip() {
  const { current } = useCurrent();
  const all = useLoras(),
    fits = useLoras(() => current()?.id);
  // A phone's sheet shows the stack or the choices.
  const [adding, setAdding] = createSignal(false, { ownedWrite: true });
  const usable = (name: string) => !!fits.data?.some((l) => l.name === name);
  const unavailable = () => draft().loras.filter((l) => fits.data && !usable(l.name)).length;
  const on = () => draft().loras.filter((l) => l.enabled).length;
  // Radiance sizes a model's LoRA slot to one rank and trims a stack that adds up to more.
  const rank = () =>
    draft()
      .loras.filter((l) => l.enabled)
      .reduce((sum, l) => sum + (fits.data?.find((f) => f.name === l.name)?.rank ?? 0), 0);
  const trimmed = () => {
    const most = current()?.caps.loraRank;
    return most && rank() > most
      ? "Too many LoRAs for this model at full strength. Each may look weaker."
      : undefined;
  };
  return (
    <PickerChip
      label="LoRAs"
      icon={<Icon of={Layers} />}
      active={!!on()}
      text={[
        draft().loras.length ? `LoRAs · ${on()}` : "LoRAs",
        unavailable() && `${unavailable()} Unavailable`,
      ]
        .filter(Boolean)
        .join(" · ")}
      wide
      actions={
        <PickerSwitch
          adding={adding()}
          onChange={setAdding}
          noun="LoRAs"
          title="Stack"
          count={draft().loras.length}
        />
      }
    >
      {() => {
        setAdding(untrack(() => !draft().loras.length));
        return (
          <Picker
            all={all.data ?? []}
            loading={all.isPending}
            usable={usable}
            warning={trimmed()}
            adding={adding()}
          />
        );
      }}
    </PickerChip>
  );
}

/** The newest picture made with a LoRA, or its icon, checked while the LoRA is chosen. */
const Thumb = (props: { lora: LibraryLora; on: boolean }) => (
  <span class="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-md bg-default text-muted">
    <Show when={!props.on}>
      <Icon of={Layers} />
    </Show>
    <Show when={props.lora.latest}>
      {(id) => (
        <img
          src={thumbUrl({ id: id() })}
          alt=""
          loading="lazy"
          decoding="async"
          onError={(e) => (e.currentTarget.hidden = true)}
          class="absolute inset-0 size-full object-cover"
        />
      )}
    </Show>
    <Show when={props.on}>
      <span class="absolute inset-0 grid place-items-center bg-scrim text-on-media">
        <Icon of={Check} class="size-5" />
      </span>
    </Show>
  </span>
);

function Picker(props: {
  all: LibraryLora[];
  loading: boolean;
  usable: (name: string) => boolean;
  warning?: string;
  adding: boolean;
}) {
  const { current } = useCurrent();
  const me = useMe();
  const model = useAssistantModel();
  const entries = useLibraryItems(() => "loras");
  const titles = createMemo(() => new Map((entries.data ?? []).map((e) => [e.id, e.name || e.id])));
  const titleOf = (name: string) => titles().get(name) ?? name;
  const models = useModels();
  const familyNames = createMemo(
    () => new Map((models.data ?? []).map((m) => [m.family, m.familyName ?? m.family])),
  );
  const familyOf = (family: string) => familyNames().get(family) ?? family;
  const [q, setQ] = createSignal("");
  const [finding, setFinding] = createSignal(false);
  const stack = () => draft().loras;
  const chosen = (name: string) => stack().some((s) => s.name === name);
  const enabled = () => stack().filter((l) => l.enabled).length;
  // A LoRA the Library hides, or a speed one, isn't offered, nor one for edits outside an edit.
  const offered = createMemo(() =>
    props.all.filter(
      (l) =>
        !l.hidden &&
        l.role !== "speed" &&
        (browse.scope === "all" || props.usable(l.name)) &&
        (l.role !== "edit" || chosen(l.name) || editing(draft(), current())),
    ),
  );
  const families = createMemo(() =>
    [...new Set(offered().map((l) => l.family))]
      .filter(Boolean)
      .map((value) => ({ value, label: familyOf(value) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  );
  // A family kept from another model's LoRAs filters nothing here.
  const family = () => (families().some((f) => f.value === browse.family) ? browse.family : "");
  const list = createMemo(() => {
    const needle = q().trim().toLowerCase();
    return offered()
      .filter(
        (l) =>
          (!family() || l.family === family()) &&
          [titleOf(l.name), l.name, l.description, ...l.triggers]
            .join(" ")
            .toLowerCase()
            .includes(needle),
      )
      .sort(sorters(titleOf)[browse.sort]);
  });
  const toggle = (l: LibraryLora) =>
    updateDraft({
      loras: chosen(l.name)
        ? stack().filter((s) => s.name !== l.name)
        : [
            ...stack(),
            { name: l.name, strength: l.strength, enabled: enabled() < MAX, triggers: l.triggers },
          ],
    });
  const suggest = async () => {
    const prompt = draft().prompt.trim();
    setFinding(true);
    try {
      const { loras = [] } = await askAssistant({
        action: "loras",
        generationModel: current()?.id,
        model: model(),
        prompt,
        referenceIds: editing(draft(), current()) ? draft().references : undefined,
      });
      const before = stack();
      const added = (loras ?? [])
        .filter((p) => props.usable(p.name) && !before.some((s) => s.name === p.name))
        .slice(0, Math.max(0, MAX - enabled()));
      if (!added.length) return void toast("No new LoRAs fit this prompt.");
      updateDraft({
        loras: [
          ...before,
          ...added.map((p) => ({ name: p.name, strength: p.strength, enabled: true })),
        ],
      });
      undoable(added.length === 1 ? "LoRA added" : "LoRAs added", () =>
        updateDraft({ loras: before }),
      );
    } finally {
      setFinding(false);
    }
  };
  return (
    <PickerColumns
      adding={props.adding}
      choices={
        <div class="contents" {...pickerKeys}>
          <div class="flex items-center gap-1">
            <SearchField label="Search LoRAs" value={q()} onChange={setQ} class="min-w-0 flex-1" />
            <SortMenu groups={SORTS} value={browse.sort} onChange={(sort) => setBrowse({ sort })} />
            <FilterPopup active={Number(browse.scope === "all") + Number(!!family())}>
              <FilterSection title="Show">
                <Segmented
                  label="Show"
                  value={browse.scope}
                  onChange={(scope) => setBrowse({ scope })}
                  options={[
                    { value: "fits", label: "This Model" },
                    { value: "all", label: "All" },
                  ]}
                />
              </FilterSection>
              <Show when={families().length > 1}>
                <FilterSection title="Family">
                  <FacetChoices
                    title="Family"
                    value={family()}
                    options={families()}
                    onChange={(family) => setBrowse({ family })}
                  />
                </FilterSection>
              </Show>
            </FilterPopup>
            <Show when={hasPlugin(me, "chat") && model() && draft().prompt.trim()}>
              <Button
                variant="ghost"
                label="Suggest LoRAs"
                disabled={finding()}
                onClick={() => void suggest()}
              >
                <Show when={finding()} fallback={<Icon of={Sparkles} />}>
                  <Spinner />
                </Show>
              </Button>
            </Show>
          </div>
          <div class={SCROLLS}>
            <ul aria-label="LoRA Choices" class="space-y-0.5 max-md:-mx-2">
              <For
                each={list()}
                keyed={(l) => l.name}
                fallback={
                  <li>
                    <Show
                      when={!props.loading}
                      fallback={<LoadingState label="Loading LoRAs" compact />}
                    >
                      <Empty compact>
                        {q().trim() || family()
                          ? "No LoRAs match."
                          : props.all.length && browse.scope === "fits"
                            ? "No LoRAs fit this model."
                            : "No LoRAs yet."}
                      </Empty>
                    </Show>
                  </li>
                }
              >
                {(l) => (
                  <li
                    class={[
                      "flex items-center gap-1 rounded-md",
                      { "bg-default/60": chosen(l().name) },
                    ]}
                  >
                    <Choice
                      badged
                      on={chosen(l().name)}
                      disabled={!props.usable(l().name) && !chosen(l().name)}
                      onClick={() => toggle(l())}
                      lead={<Thumb lora={l()} on={chosen(l().name)} />}
                    >
                      <span class="block truncate">{titleOf(l().name)}</span>
                      <Show
                        when={[
                          l().family && familyOf(l().family),
                          l().triggers.join(", "),
                          l().kept !== null && `Kept ${l().kept}%`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      >
                        {(detail) => (
                          <span class="block truncate text-xs text-muted">{detail()}</span>
                        )}
                      </Show>
                    </Choice>
                    <LoraRating name={l().name} />
                  </li>
                )}
              </For>
            </ul>
          </div>
        </div>
      }
      chosen={
        <LoraStack
          all={props.all}
          usable={props.usable}
          titleOf={titleOf}
          warning={props.warning}
        />
      }
    />
  );
}
