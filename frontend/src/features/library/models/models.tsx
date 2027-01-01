import { useNavigate, useSearchParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  BookOpen,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode,
  Images,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  PowerOff,
  SlidersHorizontal,
  ToggleRight,
  Trash2,
  WandSparkles,
} from "lucide";
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";

import { useBrowseItems, usePageHere } from "../../../app/browse/browse-entries";
import { galleryOf, showFacet } from "../../../app/gallery/gallery-state";
import { savedFacts } from "../../../app/library/library-data";
import { editing, openEditor } from "../../../app/openers/record-editor";
import { kept } from "../../../lib/history/entry";
import { persisted } from "../../../lib/saved/persisted";
import { useFirstFrame } from "../../../lib/screen/reveal";
import { count } from "../../../lib/values/format";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { awaiting } from "../../../queries/client/client";
import { useLibraryItems, useRadianceAction } from "../../../queries/library/library";
import { useCloudModels } from "../../../queries/models/models";
import { ShowMenu, Toolbar } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { Chip } from "../../../ui/buttons/chips";
import { Confirm } from "../../../ui/dialogs/confirm";
import { EachOpening } from "../../../ui/layers/opening";
import { Empty, LoadingState } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { Menu, type MenuItem, MoreButton } from "../../../ui/menus/menu";
import { byLabel, group, menuSection, SPEEDS } from "../../../ui/menus/menu-items";
import { SortMenu } from "../../../ui/menus/sort-menu";
import { RecordRow } from "../../../ui/rows/group";
import { type Stat, Stats } from "../../../ui/rows/stat-table";
import { useInstalls } from "../../civitai/civitai-actions";
import { useModelInComposer } from "../../composer/draft/library-record";
import { ABOUT } from "../../items/menus/about";
import { AddFile } from "../files/downloads";
import { FleetDialog, type FleetEdit } from "../files/fleet";
import { useFleet, useRemoveFleetModel } from "../files/fleet-queries";
import { reviewMark, useReviewedLink } from "../list/review";
import { selectable, SelectButton, Selected, useSelection } from "../list/selection";
import { TypeGroups, typeTitle } from "../list/type-groups";
import { openGuide } from "../record/editor";
import { browseRow, useImportRecord, useRecordMenu } from "../record/menu";
import { CloudModels, cloudModelRows } from "./cloud-models";
import { ModelBulk } from "./model-bulk";
import { Duplicates } from "./model-duplicates";
import { linkedModel } from "./model-link";
import { modelRecord, turnedOn, useModelList, useTurnModels } from "./model-list";
import {
  FACETS,
  ModelFilterChips,
  ModelFilters,
  output,
  RadianceCard,
  SORTS,
  STATE,
  type Card,
  type Facet,
  type Filters,
  type ModelBenchmarks,
  type ModelSort,
} from "./model-view";
import { useDuplicates } from "./queries";

const [sorting, setSorting] = persisted("library-models-sort", {
  by: "Name" as ModelSort,
  descending: false,
});

/** Models: Studio's model for each role (`roles`), then Radiance's models with their state, to load, park, pin and benchmark. */
export function Models(props: { roles: JSX.Element; benchmarks: ModelBenchmarks }) {
  const navigate = useNavigate();
  const [q, setQ] = kept("models:q", "");
  const [card, setCard] = createSignal<Card>();
  const [type, setType] = kept("models:type", "");
  // A chooser's "Not Reviewed" opens here on them.
  const [search, setSearch] = useSearchParams<{ model?: string; reviewed?: string }>();
  const [filters, setFilters] = kept<Filters>(
    "models:filters",
    untrack(() => search.reviewed) === "no" ? { Reviewed: "Not Reviewed" } : {},
  );
  useReviewedLink(
    () => search.reviewed,
    (value) => value === "no" && setFilters({ Reviewed: "Not Reviewed" }),
  );
  const browse = useBrowseItems();
  const {
    pending,
    listed,
    cards,
    types,
    options,
    named,
    typeOf,
    nameOf,
    savedOf,
    uncensoredOf,
    namedUncensored,
    keyOf,
    guideOf,
    usedOf,
    guides,
  } = useModelList(q, type, filters, sorting);
  const me = useMe();
  const cloud = useCloudModels();
  const [adding, setAdding] = createSignal(false);
  const [added, setAdded] = createSignal(0);
  const installs = useInstalls();
  const pageHere = usePageHere();
  const act = useRadianceAction();
  const fleet = useFleet();
  const records = useLibraryItems(() => "models");
  const [edit, setEdit] = createSignal<FleetEdit>();
  const [removing, setRemoving] = createSignal<string>();
  // Kept while its dialog closes.
  const shownCard = createMemo((prev?: Card) => card() ?? prev);
  const removeEntry = useRemoveFleetModel();
  const fleetMap = createMemo(() => new Map((fleet()?.models ?? []).map((e) => [e.name, e])));
  const entryOf = (id: string) => fleetMap().get(id);
  const onFilter = (f: Facet, v?: string) => void setFilters((all) => ({ ...all, [f]: v }));
  const recordMenu = useRecordMenu();
  const dupes = useDuplicates(() => "models");
  const [merging, setMerging] = createSignal(false);
  const importRecord = useImportRecord("models");
  const selection = useSelection(() => cards().map((m) => m.id));
  // The toolbar mounts with the page, and the lists after it, together once all they show is in.
  const framed = useFirstFrame();
  const ready = () => framed() && !pending() && !awaiting(cloud);
  // What a model does, where it leads, and its Radiance group's.
  const actionsOf = (m: Card): MenuItem[] => [
    {
      label: turnedOn(savedOf(m.id)) ? "Disable" : "Enable",
      slot: "Disable",
      description: turnedOn(savedOf(m.id))
        ? "Leaves it out of model pickers."
        : "Offers it in model pickers.",
      icon: <Icon of={turnedOn(savedOf(m.id)) ? EyeOff : Eye} />,
      onSelect: () => turn([recordOf(m)], !turnedOn(savedOf(m.id))),
    },
    {
      label: "Guide…",
      description: ABOUT.guide,
      icon: <Icon of={BookOpen} />,
      onSelect: () => openGuide(guides.data, keyOf(m.id), named(m.id)?.familyName ?? nameOf(m.id)),
    },
    {
      label: "Radiance Card…",
      description: "What Radiance says it can do.",
      icon: <Icon of={FileCode} />,
      onSelect: () => setCard(m),
    },
  ];
  const placesOf = (m: Card): MenuItem[] => [
    ...props.benchmarks.places(m.id),
    ...(output(m)
      ? [
          {
            label: "Show in Gallery",
            icon: <Icon of={Images} />,
            onSelect: () => showFacet(navigate, galleryOf(output(m)!), "model", m.id),
          },
        ]
      : []),
    {
      label: "Open Source Page",
      icon: <Icon of={ExternalLink} />,
      disabled: !named(m.id)?.civitai,
      onSelect:
        pageHere(named(m.id)?.civitai) ??
        (() => open(named(m.id)?.civitai, "_blank", "noreferrer")),
    },
  ];
  const radiance = (m: Card): MenuItem[] => [
    ...byLabel([
      ...props.benchmarks.actions(m.id),
      ...(entryOf(m.id)
        ? [
            {
              label: "Edit Radiance…",
              description: ABOUT.editRadiance,
              icon: <Icon of={SlidersHorizontal} />,
              onSelect: () => setEdit({ version: fleet()!.version, entry: entryOf(m.id)! }),
            },
          ]
        : []),
      {
        label: "Load",
        description: "Readies it on a GPU now.",
        icon: <Icon of={Play} />,
        disabled: m.state === "resident",
        onSelect: () => act.mutate({ name: m.id, action: "load" }),
      },
      {
        label: "Park",
        description: "Frees GPU memory; stays ready.",
        icon: <Icon of={Pause} />,
        disabled: m.state !== "resident",
        onSelect: () => act.mutate({ name: m.id, action: "park" }),
      },
      {
        label: m.pinned ? "Unpin" : "Pin",
        slot: "Pin",
        description: m.pinned ? "Lets Radiance unload it." : "Radiance never unloads it.",
        icon: <Icon of={m.pinned ? PinOff : Pin} />,
        onSelect: () => act.mutate({ name: m.id, action: m.pinned ? "unpin" : "pin" }),
      },
      {
        label: "Unload",
        description: "Frees all its memory.",
        icon: <Icon of={PowerOff} />,
        disabled: m.state !== "resident" && m.state !== "parked",
        onSelect: () => act.mutate({ name: m.id, action: "unload" }),
      },
    ]),
    ...(entryOf(m.id)
      ? [
          {
            label: "Remove From Radiance",
            icon: <Icon of={Trash2} />,
            danger: true,
            divider: true,
            onSelect: () => setRemoving(m.id),
          },
        ]
      : []),
  ];
  const recordOf = (m: Card) =>
    modelRecord(savedOf(m.id), {
      id: m.id,
      kind: output(m) ?? (m.capabilities?.chat ? "chat" : "image"),
      name: nameOf(m.id),
    });
  const editModel = (m: Card) =>
    openEditor({
      entry: savedOf(m.id) ?? {
        ...recordOf(m),
        uncensored: uncensoredOf(m.id),
        namedUncensored: namedUncensored(m.id),
      },
    });
  const turn = useTurnModels();
  /** Fast and Quality models of each output, ticked while all of them are on, to turn on or off together. */
  const speedRows = (): MenuItem[] =>
    (["image", "video"] as const).flatMap((kind) =>
      Object.entries(SPEEDS).flatMap(([speed, name]) => {
        const all = listed().filter(
          (m) => output(m) === kind && named(m.id)?.capabilities.speed === speed,
        );
        const on = all.every((m) => turnedOn(savedOf(m.id)));
        return all.length
          ? [
              {
                label: `${name} ${typeTitle(kind === "image" ? "Image" : "Video")}`,
                checked: on,
                toggle: true,
                onSelect: () => turn(all.map(recordOf), !on),
              },
            ]
          : [];
      }),
    );
  // An item's Library Record and a finished download's Review open their model here, once: closed, it
  // stays closed as the list refreshes.
  const linkedTo = () =>
    search.model ? linkedModel(search.model, listed(), fleet()?.models ?? []) : undefined;
  let linked: string | undefined;
  createEffect(
    () => [search.model, linkedTo(), records.isSuccess && !records.hasNextPage] as const,
    ([file, m, ready]) => {
      if (file && (!m || !ready || file === linked)) return;
      linked = file;
      if (m) editModel(m);
    },
  );
  // Closed, it leaves the address, so its link opens it again.
  createEffect(editing, (open, was) => {
    if (was && !open && untrack(() => search.model))
      setSearch({ model: undefined }, { replace: true });
  });
  const menuFor = (m: Card): MenuItem[] => {
    const kind = output(m);
    const use = kind
      ? () => {
          useModelInComposer(kind, m.id);
          navigate("/create");
        }
      : undefined;
    const saved = savedOf(m.id);
    if (saved)
      return recordMenu(saved, {
        actions: actionsOf(m),
        places: placesOf(m),
        own: radiance(m),
        use,
      });
    return [
      ...menuSection([
        { label: "Edit", icon: <Icon of={Pencil} />, onSelect: () => editModel(m) },
        ...(use
          ? [
              {
                label: "Use in Composer",
                description: ABOUT.inComposer,
                icon: <Icon of={WandSparkles} />,
                onSelect: use,
              },
            ]
          : []),
        ...actionsOf(m),
      ]),
      ...group(byLabel(placesOf(m))),
      ...group(radiance(m)),
    ];
  };
  const metaFor = (m: Card) => {
    const about = savedOf(m.id)?.description?.trim();
    return about === nameOf(m.id) ? undefined : about;
  };
  const factsFor = (m: Card): Stat[] => {
    const guide = guideOf(m.id);
    return [
      ["Guide", guide === nameOf(m.id) ? undefined : guide],
      ...usedOf(m.id),
      ...savedFacts(savedOf(m.id)),
    ];
  };
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Models"
        count={
          cards().length
            ? count(cards().length, hasPlugin(me, "cloud") ? "Local Model" : "Model")
            : undefined
        }
        start={
          <ShowMenu
            value={types().includes(type()) ? type() : ""}
            options={[
              { value: "", label: "All" },
              ...types().map((value) => ({ value, label: typeTitle(value) })),
            ]}
            onChange={setType}
          />
        }
        primary={
          <Show when={installs()}>
            <Button
              variant="secondary"
              onClick={() => {
                setAdded((n) => n + 1);
                setAdding(true);
              }}
            >
              <Icon of={Plus} />
              New Model
            </Button>
          </Show>
        }
        imports={
          <Menu
            label="More"
            placement="bottom-end"
            items={[
              ...(speedRows().length
                ? [
                    {
                      label: "Enabled",
                      description: "Turns Fast or Quality on or off.",
                      icon: <Icon of={ToggleRight} />,
                      items: speedRows(),
                    },
                  ]
                : []),
              ...browse({ civitai: "model", reddit: false }).map(browseRow),
              ...(Object.keys(dupes.data ?? {}).length
                ? [
                    {
                      label: "Duplicates…",
                      description: "Merges models that share a name.",
                      icon: <Icon of={Copy} />,
                      onSelect: () => setMerging(true),
                    },
                  ]
                : []),
              {
                label: "Export Models",
                icon: <Icon of={Download} />,
                onSelect: () => location.assign("/api/library/export/models"),
              },
              importRecord,
            ]}
            trigger={(p) => <MoreButton {...p} />}
          />
        }
        sort={
          <SortMenu
            groups={SORTS}
            value={sorting.by}
            onChange={(by) => setSorting({ by })}
            descending={sorting.descending}
            onDescending={(descending) => setSorting({ descending })}
            fallback="Name"
          />
        }
        filters={<ModelFilters filters={filters()} onFilter={onFilter} options={options()} />}
        select={<SelectButton selection={selection} disabled={!cards().length} />}
      />
      <ModelFilterChips filters={filters()} onFilter={onFilter} />
      <Show when={!q().trim() && !type() && !FACETS.some((f) => filters()[f])}>{props.roles}</Show>
      <Show when={ready()} fallback={<LoadingState label="Loading Models" />}>
        <Show
          when={
            !cards().length &&
            (FACETS.some((f) => filters()[f]) || !cloudModelRows(cloud.data, q(), type()).length)
          }
        >
          <Empty>
            {q().trim() || type() || FACETS.some((f) => filters()[f]) ? "No Matches" : "No Models"}
          </Empty>
        </Show>
        <TypeGroups
          rows={cards()}
          typeOf={typeOf}
          familyOf={(m) => named(m.id)?.familyName}
          after={<CloudModels q={q()} type={type()} filtered={FACETS.some((f) => filters()[f])} />}
        >
          {(m) => (
            <RecordRow
              name={nameOf(m().id)}
              flags={[
                !turnedOn(savedOf(m().id)) && "Disabled",
                m().pinned && "Pinned",
                uncensoredOf(m().id) && "Uncensored",
                reviewMark(savedOf(m().id)),
              ]}
              meta={metaFor(m())}
              facts={<Stats layout="row" stats={factsFor(m())} />}
              trailing={
                <Show when={m().state ? STATE[m().state!] : undefined}>
                  {(s) => {
                    const text = () =>
                      (m().state === "failed" && entryOf(m().id)?.problem) || s()[0];
                    return (
                      <Chip size="sm" tone={s()[1]} title={text()}>
                        <span class="max-w-36 truncate">{text()}</span>
                      </Chip>
                    );
                  }}
                </Show>
              }
              menu={menuFor(m())}
              {...selectable(selection, m().id, () => editModel(m()))}
            />
          )}
        </TypeGroups>
      </Show>
      <Duplicates open={merging()} onClose={() => setMerging(false)} />
      <Selected selection={selection} total={cards().length}>
        <ModelBulk
          cards={cards().filter((m) => selection.has(m.id))}
          savedOf={savedOf}
          recordOf={recordOf}
          uncensoredOf={uncensoredOf}
          namedUncensored={namedUncensored}
          benchmark={props.benchmarks.several(selection.selected())}
        />
      </Selected>
      <Show when={shownCard()}>
        {(m) => (
          <RadianceCard
            open={!!card()}
            card={m()}
            title={nameOf(m().id)}
            onClose={() => setCard(undefined)}
          />
        )}
      </Show>
      <EachOpening of={edit()} onClose={() => setEdit(undefined)}>
        {(entry, opening) => <FleetDialog {...opening} edit={entry} />}
      </EachOpening>
      <Confirm
        open={removing()}
        onOpenChange={(open) => !open && setRemoving(undefined)}
        title="Remove From Radiance"
        action="Remove"
        danger
        onConfirm={(name) => removeEntry.mutate({ name, version: fleet()!.version })}
      >
        <p>Radiance stops serving {removing()}. Its file stays in Administration › Files.</p>
      </Confirm>
      {/* Each opening starts afresh; it stays mounted while closing. */}
      <Show when={added()} keyed>
        {(_run) => <AddFile kind="model" open={adding()} onClose={() => setAdding(false)} />}
      </Show>
    </>
  );
}
