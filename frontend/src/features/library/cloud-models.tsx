import { BookOpen } from "lucide";
import { For, Show } from "solid-js";

import { count } from "../../lib/format";
import { modelLine } from "../../lib/record-line";
import { matches } from "../../lib/search";
import { byName } from "../../lib/sort";
import { useLibraryItems } from "../../queries/library";
import { useCloudModels, useFamilyName } from "../../queries/models";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { openGuide } from "./guide";

/** The cloud models, which take a guide like Radiance's; Models' search applies, its filters hide them. */
export function CloudModels(props: { q: string; filtered: boolean }) {
  const cloud = useCloudModels(),
    familyName = useFamilyName();
  const guides = useLibraryItems(() => "guides");
  const guideOf = (family: string) => guides.data?.find((g) => g.id === family)?.name;
  const guide = (m: { family: string; name: string }) => openGuide(guides.data, m.family, m.name);
  // A model offering images and videos is listed once, with both kinds.
  const rows = () => {
    const byId = new Map<string, { id: string; name: string; family: string; kinds: string[] }>();
    for (const m of cloud.data ?? []) {
      if (!matches(`${m.id} ${m.name}`, props.q)) continue;
      const row = byId.get(m.id) ?? { id: m.id, name: m.name, family: m.family, kinds: [] };
      row.kinds.push(m.kind === "video" ? "Video" : "Image");
      byId.set(m.id, row);
    }
    return [...byId.values()].sort(byName);
  };
  return (
    <Show when={!props.filtered && rows().length}>
      <Group title={count(rows().length, "Cloud Model")}>
        <For each={rows()} keyed={(m) => m.id}>
          {(m) => (
            <RecordRow
              name={m().name}
              meta={[
                modelLine({
                  // A family no model names is left out rather than shown as its stored ID.
                  family:
                    familyName(m().family) === m().family ? undefined : familyName(m().family),
                  kind: m().kinds.toSorted().join(" & "),
                  cloud: true,
                }),
                guideOf(m().family),
              ]
                .filter(Boolean)
                .join(" · ")}
              onOpen={() => guide(m())}
              menu={[
                {
                  label: "Guide…",
                  description: "How prompts are written for this model's family.",
                  icon: <Icon of={BookOpen} />,
                  onSelect: () => guide(m()),
                },
              ]}
            />
          )}
        </For>
      </Group>
    </Show>
  );
}
