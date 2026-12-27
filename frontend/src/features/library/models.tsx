import { useNavigate, useSearchParams } from "@solidjs/router";
import {
  BookOpen,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  Images,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  PowerOff,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  WandSparkles,
} from "lucide";
import { createMemo, createSignal, Show, untrack } from "solid-js";

import { kept } from "../../lib/entry";
import { count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { useFirstFrame } from "../../lib/reveal";
import { desktop } from "../../lib/viewport";
import { noop } from "../../queries/client";
import { useFleet, useReloadRadiance, useRemoveFleetModel } from "../../queries/fleet";
import { useDuplicates, useRadianceAction } from "../../queries/library";
import { useCloudModels } from "../../queries/models";
import { hasPlugin, isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem, MoreButton } from "../../ui/menu";
import { byLabel } from "../../ui/menu-items";
import { ShowMenu } from "../../ui/show-menu";
import { SortMenu } from "../../ui/sort-menu";
import { toast } from "../../ui/toast";
import { Toolbar } from "../../ui/toolbar";
import { useBrowseItems } from "../browse/entries";
import { useInstalls } from "../civitai/civitai-actions";
import { ABOUT } from "../gallery/about";
import { showFacet } from "../gallery/state";
import { CloudModels, cloudModelRows } from "./cloud-models";
import { useModelInComposer } from "./compose";
import { AddFile } from "./downloads";
import { blank, openEditor } from "./editor";
import { FleetDialog, type FleetEdit } from "./fleet";
import { openGuide } from "./guide";
import { browseRow, useImportRecord, useRecordMenu } from "./menu";
import { ModelBulk } from "./model-bulk";
import { Duplicates } from "./model-duplicates";
import { useModelList } from "./model-list";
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
  type ModelSort,
} from "./model-view";
import { savedLine } from "./parts";
import { RadianceConfigDialog } from "./radiance-config";
import { reviewMark, useReviewedLink } from "./review";
import { selectable, SelectButton, Selected, useSelection } from "./selection";
import { TypeGroups, typeTitle } from "./type-groups";

const [sorting, setSorting] = persisted("library-models-sort", {
  by: "Name" as ModelSort,
  descending: false,
});

/** Models: Radiance's models with their state; administrators load, park and pin them. */
export function Models() {
  const navigate = useNavigate();
  const [q, setQ] = kept("models:q", "");
  const [card, setCard] = createSignal<Card>();
  const [type, setType] = kept("models:type", "");
  // A chooser's "Not Reviewed" opens here on them.
  const [search] = useSearchParams<{ reviewed?: string }>();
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
    cards,
    types,
    options,
    named,
    typeOf,
    nameOf,
    savedOf,
    uncensoredOf,
    keyOf,
    guideOf,
    usedOf,
    guides,
  } = useModelList(q, type, filters, sorting);
  const me = useMe();
  const cloud = useCloudModels();
  const [adding, setAdding] = createSignal(false);
  const [added, setAdded] = createSignal(0);
  const admin = () => isAdmin(me);
  const installs = useInstalls();
  const act = useRadianceAction();
  const fleet = useFleet();
  const reloadRadiance = useReloadRadiance();
  const [editingConfig, setEditingConfig] = createSignal(false);
  const [configRun, setConfigRun] = createSignal(0);
  const [edit, setEdit] = createSignal<FleetEdit>();
  const [removing, setRemoving] = createSignal<string>();
  // Each dialog keeps what it showed while it closes.
  const shownCard = createMemo((prev?: Card) => card() ?? prev);
  const edited = createMemo((prev?: FleetEdit) => edit() ?? prev);
  const removeEntry = useRemoveFleetModel();
  const fleetMap = createMemo(() => new Map((fleet()?.models ?? []).map((e) => [e.name, e])));
  const entryOf = (id: string) => fleetMap().get(id);
  const onFilter = (f: Facet, v?: string) => void setFilters((all) => ({ ...all, [f]: v }));
  const recordMenu = useRecordMenu();
  const dupes = useDuplicates(() => "models");
  const [merging, setMerging] = createSignal(false);
  const importRecord = useImportRecord("models");
  const selection = useSelection(() => cards().map((m) => m.id));
  // The toolbar mounts with the page, and the lists in tasks of their own.
  const framed = useFirstFrame();
  // The model's own items, A–Z, and its Radiance group's.
  const extras = (m: Card): MenuItem[] => [
    ...(output(m)
      ? [
          {
            label: "Show in Gallery",
            icon: <Icon of={Images} />,
            onSelect: () => showFacet(navigate, output(m)!, "model", m.id),
          },
        ]
      : []),
    {
      label: "Guide…",
      description: ABOUT.guide,
      icon: <Icon of={BookOpen} />,
      onSelect: () => openGuide(guides.data, keyOf(m.id), named(m.id)?.familyName ?? nameOf(m.id)),
    },
    {
      label: "Open Source Page",
      icon: <Icon of={ExternalLink} />,
      disabled: !named(m.id)?.civitai,
      onSelect: () => open(named(m.id)?.civitai, "_blank", "noreferrer"),
    },
    ...(admin()
      ? [
          {
            label: "Radiance Card…",
            description: "What Radiance says it can do.",
            icon: <Icon of={FileCode} />,
            onSelect: () => setCard(m),
          },
        ]
      : []),
  ];
  // Loading and the fleet file are file detail, an administrator's.
  const radiance = (m: Card): MenuItem[] =>
    !admin()
      ? []
      : [
          ...byLabel([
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
  const editModel = (m: Card) => {
    const saved = savedOf(m.id);
    openEditor(
      saved
        ? { entry: saved }
        : {
            entry: {
              ...blank("models"),
              id: m.id,
              name: nameOf(m.id),
              uncensored: uncensoredOf(m.id),
              data: { kind: output(m) ?? (m.capabilities?.chat ? "chat" : "image") },
            },
          },
    );
  };
  const menuFor = (m: Card): MenuItem[] => {
    const kind = output(m);
    const use = kind
      ? () => {
          useModelInComposer(kind, m.id);
          navigate("/create");
        }
      : undefined;
    const saved = savedOf(m.id);
    if (saved) return recordMenu(saved, extras(m), radiance(m), [], use);
    return [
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
      ...[byLabel(extras(m)), radiance(m)].flatMap((items) =>
        items.map((item, i) => (i ? item : { ...item, divider: true })),
      ),
    ];
  };
  const metaFor = (m: Card) => {
    const name = nameOf(m.id);
    return [
      admin() && reviewMark(savedOf(m.id)),
      savedOf(m.id)?.description?.trim(),
      // A phone's row has room for what the model is and when it changed, not its guide and runs.
      desktop() && guideOf(m.id),
      desktop() && usedOf(m.id),
      savedLine(savedOf(m.id)),
    ]
      .filter((v, i, all) => v && v !== name && all.indexOf(v) === i)
      .join(" · ");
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
              label={desktop() ? undefined : "New Model"}
              onClick={() => {
                setAdded((n) => n + 1);
                setAdding(true);
              }}
            >
              <Icon of={Plus} />
              <Show when={desktop()}>New Model</Show>
            </Button>
          </Show>
        }
        imports={
          <Menu
            label="More"
            placement="bottom-end"
            items={[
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
              ...importRecord(),
              ...(fleet()?.version
                ? [
                    {
                      label: "Edit radiance.yaml…",
                      icon: <Icon of={FileCode} />,
                      divider: true,
                      onSelect: () => {
                        setConfigRun((n) => n + 1);
                        setEditingConfig(true);
                      },
                    },
                    {
                      label: "Reload Radiance",
                      description: "Re-reads radiance.yaml now.",
                      icon: <Icon of={RefreshCw} />,
                      disabled: reloadRadiance.isPending,
                      onSelect: () =>
                        void reloadRadiance
                          .mutate()
                          .then(() => void toast.success("Radiance reloaded."), noop),
                    },
                  ]
                : []),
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
        select={
          <Show when={admin()}>
            <SelectButton selection={selection} disabled={!cards().length} />
          </Show>
        }
      />
      <ModelFilterChips filters={filters()} onFilter={onFilter} />
      <Show
        when={cards().length}
        fallback={
          <Show
            when={
              FACETS.some((f) => filters()[f]) || !cloudModelRows(cloud.data, q(), type()).length
            }
          >
            <Empty>
              {q().trim() || type() || FACETS.some((f) => filters()[f])
                ? "No Matches"
                : "No Models"}
            </Empty>
          </Show>
        }
      >
        <TypeGroups
          rows={framed() ? cards() : []}
          typeOf={typeOf}
          familyOf={(m) => named(m.id)?.familyName}
        >
          {(m) => (
            <RecordRow
              name={nameOf(m().id)}
              flags={[m().pinned && "Pinned", uncensoredOf(m().id) && "Uncensored"]}
              meta={metaFor(m())}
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
      <Show when={framed()}>
        <CloudModels
          q={q()}
          type={type()}
          filtered={FACETS.some((f) => filters()[f])}
          spaced={cards().length > 0}
        />
      </Show>
      <Duplicates open={merging()} onClose={() => setMerging(false)} />
      <Selected selection={selection} total={cards().length}>
        <ModelBulk
          cards={cards().filter((m) => selection.has(m.id))}
          savedOf={savedOf}
          nameOf={nameOf}
          uncensoredOf={uncensoredOf}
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
      <Show when={edited()} keyed>
        {(e) => <FleetDialog open={!!edit()} edit={e} onClose={() => setEdit(undefined)} />}
      </Show>
      <Confirm
        open={!!removing()}
        onOpenChange={(open) => !open && setRemoving(undefined)}
        title="Remove From Radiance"
        action="Remove"
        danger
        onConfirm={() => removeEntry.mutate({ name: removing()!, version: fleet()!.version })}
      >
        <p>Radiance stops serving {removing()}. Its file stays in Administration › Files.</p>
      </Confirm>
      {/* Each opening starts afresh; it stays mounted while closing. */}
      <Show when={added()} keyed>
        {(_run) => <AddFile kind="model" open={adding()} onClose={() => setAdding(false)} />}
      </Show>
      <Show when={configRun()} keyed>
        {(_run) => (
          <RadianceConfigDialog open={editingConfig()} onClose={() => setEditingConfig(false)} />
        )}
      </Show>
    </>
  );
}
