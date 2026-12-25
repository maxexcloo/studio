import { BookOpen, Pencil } from "lucide";
import { For, Show, snapshot } from "solid-js";

import { matches } from "../../lib/search";
import { byName } from "../../lib/sort";
import { useLibraryItems } from "../../queries/library";
import { KINDS, useCloudModels, useFamilyName } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Group, GroupHeader, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { ABOUT } from "../gallery/about";
import { blank, openEditor } from "./editor";
import { openGuide } from "./guide";
import { typeOrder, typeTitle } from "./type-groups";

/** The cloud models, which take a guide like Radiance's; Models' search and Show apply, its filters hide them. */
export function CloudModels(props: { q: string; type: string; filtered: boolean }) {
  const cloud = useCloudModels(),
    familyName = useFamilyName();
  const guides = useLibraryItems(() => "guides");
  const guideOf = (family: string) => guides.data?.find((g) => g.id === family)?.name;
  const guide = (m: { family: string; name: string }) => openGuide(guides.data, m.family, m.name);
  const me = useMe();
  const records = useLibraryItems(() => "models");
  // An administrator's row opens the model's record, made on its first save; a record the
  // Library named by its ID opens under the cloud's own name.
  const edit = (m: { id: string; name: string; kinds: string[] }) => {
    const saved = records.data?.find((r) => r.id === m.id);
    openEditor({
      entry: {
        ...(snapshot(saved) ?? {
          ...blank("models"),
          id: m.id,
          data: { kind: m.kinds.includes("Image") ? "image" : "video" },
        }),
        ...(saved && saved.name !== m.id ? {} : { name: m.name }),
      },
    });
  };
  const rows = () => {
    const byId = new Map<string, { id: string; name: string; family: string; kinds: string[] }>();
    for (const m of cloud.data ?? []) {
      if (!matches(`${m.id} ${m.name}`, props.q)) continue;
      const row = byId.get(m.id) ?? { id: m.id, name: m.name, family: m.family, kinds: [] };
      row.kinds.push(KINDS[m.kind]);
      byId.set(m.id, row);
    }
    return [...byId.values()]
      .filter((m) => !props.type || m.kinds.includes(props.type))
      .sort(byName);
  };
  // A model offering images and videos is listed under each.
  const types = () =>
    [...new Set(rows().flatMap((m) => m.kinds))]
      .filter((t) => !props.type || t === props.type)
      .sort(typeOrder);
  return (
    <Show when={!props.filtered && rows().length}>
      <div class="pt-5">
        <Group title="Cloud" note={rows().length}>
          <For each={types()}>
            {(type) => (
              <>
                <GroupHeader
                  sub
                  title={typeTitle(type)}
                  note={rows().filter((m) => m.kinds.includes(type)).length}
                />
                <For each={rows().filter((m) => m.kinds.includes(type))} keyed={(m) => m.id}>
                  {(m) => (
                    <RecordRow
                      name={m().name}
                      meta={[
                        // A family no model names is left out rather than shown as its stored ID.
                        familyName(m().family) !== m().family && familyName(m().family),
                        guideOf(m().family),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      onOpen={() => (isAdmin(me) ? edit(m()) : guide(m()))}
                      menu={[
                        ...(isAdmin(me)
                          ? [
                              {
                                label: "Edit",
                                icon: <Icon of={Pencil} />,
                                onSelect: () => edit(m()),
                              },
                            ]
                          : []),
                        {
                          label: "Guide…",
                          description: ABOUT.guide,
                          icon: <Icon of={BookOpen} />,
                          onSelect: () => guide(m()),
                        },
                      ]}
                    />
                  )}
                </For>
              </>
            )}
          </For>
        </Group>
      </div>
    </Show>
  );
}
