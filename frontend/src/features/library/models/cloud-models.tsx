import { useNavigate } from "@solidjs/router";
import { BookOpen, Eye, EyeOff, Images, Pencil, WandSparkles } from "lucide";
import { For, Show, snapshot } from "solid-js";

import { galleryOf, showFacet } from "../../../app/gallery/gallery-state";
import { openEditor } from "../../../app/openers/record-editor";
import { matches } from "../../../lib/lists/search";
import { byName } from "../../../lib/lists/sort";
import { useLibraryItems } from "../../../queries/library/library";
import { KINDS, useCloudModels, useFamilyName } from "../../../queries/models/models";
import { Icon } from "../../../ui/marks/icon";
import { menuSection } from "../../../ui/menus/menu-items";
import { Group, RecordRow } from "../../../ui/rows/group";
import { useModelInComposer } from "../../composer/draft/library-record";
import { ABOUT } from "../../items/menus/about";
import { typeOrder, typeTitle } from "../list/type-groups";
import { openGuide } from "../record/editor";
import { modelRecord, turnedOn, useTurnModels } from "./model-list";

const kindFor = (type: string): "audio" | "image" | "video" | undefined =>
  type === "Image" ? "image" : type === "Video" ? "video" : type === "Audio" ? "audio" : undefined;

export function cloudModelRows(
  models: readonly { id: string; name: string; family: string; kind: string }[] | undefined,
  q: string,
  type: string,
) {
  const byId = new Map<string, { id: string; name: string; family: string; kinds: string[] }>();
  for (const m of models ?? []) {
    if (!matches(`${m.id} ${m.name}`, q)) continue;
    const row = byId.get(m.id) ?? { id: m.id, name: m.name, family: m.family, kinds: [] };
    row.kinds.push(KINDS[m.kind]);
    byId.set(m.id, row);
  }
  return [...byId.values()].filter((m) => !type || m.kinds.includes(type)).sort(byName);
}

/** The cloud models, which take a guide like Radiance's; Models' search and Show apply, its filters hide them. */
export function CloudModels(props: { q: string; type: string; filtered: boolean }) {
  const navigate = useNavigate();
  const cloud = useCloudModels(),
    familyName = useFamilyName();
  const guides = useLibraryItems(() => "guides");
  const guideOf = (family: string) => guides.data?.find((g) => g.id === family)?.name;
  const guide = (m: { family: string; name: string }) => openGuide(guides.data, m.family, m.name);
  const records = useLibraryItems(() => "models");
  // A row opens the model's record, made on its first save; a record the
  // Library named by its ID opens under the cloud's own name.
  type Row = { id: string; name: string; kinds: string[] };
  const savedOf = (id: string) => records.data?.find((r) => r.id === id);
  const recordOf = (m: Row) =>
    modelRecord(snapshot(savedOf(m.id)), {
      id: m.id,
      kind: m.kinds.includes("Image") ? "image" : "video",
      name: m.name,
    });
  const turn = useTurnModels();
  const edit = (m: Row) => {
    const saved = savedOf(m.id);
    openEditor({
      entry: {
        ...recordOf(m),
        ...(saved && saved.name !== m.id ? {} : { name: m.name }),
      },
    });
  };
  const rows = () => cloudModelRows(cloud.data, props.q, props.type);
  // A model offering images and videos is listed under each.
  const types = () =>
    [...new Set(rows().flatMap((m) => m.kinds))]
      .filter((t) => !props.type || t === props.type)
      .sort(typeOrder);
  return (
    <Show when={!props.filtered && rows().length}>
      <For each={types()}>
        {(type) => {
          const kind = kindFor(type);
          const list = () => rows().filter((m) => m.kinds.includes(type));
          return (
            <Group
              collapsible
              title={types().length > 1 ? `Cloud · ${typeTitle(type)}` : "Cloud"}
              note={list().length}
            >
              <For each={list()} keyed={(m) => m.id}>
                {(m) => (
                  <RecordRow
                    name={m().name}
                    flags={[!turnedOn(savedOf(m().id)) && "Disabled"]}
                    meta={[
                      // A family no model names is left out rather than shown as its stored ID.
                      familyName(m().family) !== m().family && familyName(m().family),
                      guideOf(m().family),
                    ]
                      // The name often says the family, or its guide, already.
                      .filter((v, i, all) => v && !m().name.includes(v) && all.indexOf(v) === i)
                      .join(" · ")}
                    onOpen={() => edit(m())}
                    menu={() => [
                      ...menuSection([
                        {
                          label: turnedOn(savedOf(m().id)) ? "Disable" : "Enable",
                          slot: "Disable",
                          description: turnedOn(savedOf(m().id))
                            ? "Leaves it out of model pickers."
                            : "Offers it in model pickers.",
                          icon: <Icon of={turnedOn(savedOf(m().id)) ? EyeOff : Eye} />,
                          onSelect: () => turn([recordOf(m())], !turnedOn(savedOf(m().id))),
                        },
                        {
                          label: "Edit",
                          icon: <Icon of={Pencil} />,
                          onSelect: () => edit(m()),
                        },
                        {
                          label: "Guide…",
                          description: ABOUT.guide,
                          icon: <Icon of={BookOpen} />,
                          onSelect: () => guide(m()),
                        },
                        ...(kind
                          ? [
                              {
                                label: "Use in Composer",
                                description: ABOUT.inComposer,
                                icon: <Icon of={WandSparkles} />,
                                onSelect: () => {
                                  useModelInComposer(kind, m().id);
                                  navigate("/create");
                                },
                              },
                            ]
                          : []),
                      ]),
                      // Where it leads, as a local model's.
                      ...(kind
                        ? [
                            {
                              label: "Show in Gallery",
                              icon: <Icon of={Images} />,
                              divider: true,
                              onSelect: () => showFacet(navigate, galleryOf(kind), "model", m().id),
                            },
                          ]
                        : []),
                    ]}
                  />
                )}
              </For>
            </Group>
          );
        }}
      </For>
    </Show>
  );
}
