import { Layers, Sparkles } from "lucide";
import { createMemo, createSignal, For, Show, untrack } from "solid-js";

import { persisted } from "../../lib/persisted";
import { collate, byName } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { useLoras, useLoraTitle, type Lora as LibraryLora } from "../../queries/library";
import { useFamilyName } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty, LoadingState, Spinner } from "../../ui/empty";
import { FilterFacets, FilterPopup } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { PickerChip } from "../../ui/picker-chip";
import { pickerKeys } from "../../ui/picker-keys";
import { type SortChoice, SortMenu } from "../../ui/sort-menu";
import { SearchField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { loraLine } from "../library/parts";
import { draft, updateDraft } from "./draft";
import { LoraChoice } from "./lora-choice";
import { LoraStack, MAX } from "./lora-stack";
import { PickerColumns, PickerSwitch, SCROLLS } from "./picker";
import { editing, useCurrent } from "./submit";

const sort = (value: string): SortChoice<string> => ({ value, label: value });
const SORTS = [
  [sort("Liked First"), sort("Disliked First")],
  [sort("Most Used"), sort("Least Used")],
  [
    { value: "Name", label: "Name A–Z" },
    { value: "Name Z–A", label: "Name Z–A" },
  ],
];
/** Liked, then unrated, then disliked. */
export const liked = (l: LibraryLora) => Number(l.rating === "star") - Number(l.rating === "hide");
const sorters = (
  titleOf: (name: string) => string,
): Record<string, (a: LibraryLora, b: LibraryLora) => number> => {
  const byTitle = (a: LibraryLora, b: LibraryLora) =>
    byName({ name: titleOf(a.name) }, { name: titleOf(b.name) });
  return {
    "Liked First": (a, b) => liked(b) - liked(a) || byTitle(a, b),
    "Disliked First": (a, b) => liked(a) - liked(b) || byTitle(a, b),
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
  // Until the model's LoRAs load, every chosen one counts as usable.
  const usable = (name: string) => !fits.data || fits.data.some((l) => l.name === name);
  const shown = () => draft().loras.filter((l) => usable(l.name));
  const on = () => shown().filter((l) => l.enabled).length;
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
      panel
      icon={<Icon of={Layers} />}
      active={!!on()}
      text={shown().length ? `LoRAs · ${on()}` : "LoRAs"}
      wide
      actions={
        <PickerSwitch
          adding={adding()}
          onChange={setAdding}
          noun="LoRAs"
          title="Stack"
          count={shown().length}
        />
      }
    >
      {() => {
        setAdding(untrack(() => !shown().length));
        return (
          <Picker
            all={all.data ?? []}
            loading={all.isPending}
            usable={usable}
            warning={trimmed()}
            adding={adding()}
            onAdding={setAdding}
          />
        );
      }}
    </PickerChip>
  );
}

function Picker(props: {
  all: LibraryLora[];
  loading: boolean;
  usable: (name: string) => boolean;
  warning?: string;
  adding: boolean;
  onAdding: (adding: boolean) => void;
}) {
  const { current } = useCurrent();
  const me = useMe();
  const model = useAssistantModel();
  const titleOf = useLoraTitle();
  const familyOf = useFamilyName();
  const [q, setQ] = createSignal("");
  const [finding, setFinding] = createSignal(false);
  const stack = () => draft().loras;
  const chosen = (name: string) => stack().some((s) => s.name === name);
  const enabled = () => stack().filter((l) => l.enabled && props.usable(l.name)).length;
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
      .sort((a, b) => collate(a.label, b.label)),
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
  // The stacked LoRA the next choice takes the place of, keeping its strength and switch.
  const [replace, setReplace] = createSignal<string>();
  const replacing = () => stack().find((s) => s.name === replace());
  const toggle = (l: LibraryLora) => {
    const from = replacing();
    if (from) {
      setReplace(undefined);
      props.onAdding(false);
      if (!chosen(l.name))
        updateDraft({
          loras: stack().map((s) =>
            s.name === from.name ? { ...s, name: l.name, triggers: l.triggers } : s,
          ),
        });
      return;
    }
    updateDraft({
      loras: chosen(l.name)
        ? stack().filter((s) => s.name !== l.name)
        : [
            ...stack(),
            { name: l.name, strength: l.strength, enabled: enabled() < MAX, triggers: l.triggers },
          ],
    });
  };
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
            <SortMenu
              groups={SORTS}
              value={browse.sort}
              onChange={(sort) => setBrowse({ sort })}
              fallback="Liked First"
            />
            <FilterPopup
              active={Number(browse.scope === "all") + Number(!!family())}
              onReset={() => setBrowse({ scope: "fits", family: "" })}
            >
              <FilterFacets
                facets={[
                  ...(families().length > 1
                    ? [
                        {
                          title: "Family",
                          value: family(),
                          options: families(),
                          onChange: (family: string) => setBrowse({ family }),
                        },
                      ]
                    : []),
                  {
                    title: "Show",
                    value: browse.scope,
                    options: [
                      { value: "fits", label: "Fits This Model" },
                      { value: "all", label: "All LoRAs" },
                    ],
                    onChange: (scope) => setBrowse({ scope: scope as "fits" | "all" }),
                    required: true,
                  },
                ]}
              />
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
                  <LoraChoice
                    lora={l()}
                    title={titleOf(l().name)}
                    detail={[
                      l().family && familyOf(l().family),
                      loraLine(l()),
                      l().liked !== null && `${l().liked}% Liked`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    on={chosen(l().name)}
                    disabled={!props.usable(l().name) && !chosen(l().name)}
                    onClick={() => toggle(l())}
                  />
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
          replace={replacing()?.name}
          onReplace={(name) => {
            const arm = name !== replace();
            setReplace(arm ? name : undefined);
            props.onAdding(arm);
          }}
        />
      }
    />
  );
}
