import { createSignal, For, Show } from "solid-js";

import { count } from "../../lib/format";
import { useLibraryItems } from "../../queries/library";
import { useCloudModels } from "../../queries/models";
import { Group, RecordRow } from "../../ui/group";
import { GuideDialog } from "./guide-dialog";

/** The cloud models, which take a guide like Radiance's; Models' search applies, its filters hide them. */
export function CloudModels(props: { q: string; filtered: boolean }) {
  const cloud = useCloudModels();
  const bindings = useLibraryItems(() => "guide-bindings");
  const guides = useLibraryItems(() => "guides");
  const [guiding, setGuiding] = createSignal<string>();
  const bindingOf = (id: string) => bindings.data?.find((b) => b.id === id);
  const guideOf = (id: string) => {
    const g = (bindingOf(id)?.data as { guide?: string } | undefined)?.guide;
    return guides.data?.find((e) => e.id === g)?.name;
  };
  // A model offering images and videos is listed once, with both kinds.
  const rows = () => {
    const search = props.q.trim().toLowerCase();
    const byId = new Map<string, { id: string; name: string; kinds: string[] }>();
    for (const m of cloud.data ?? []) {
      if (!`${m.id} ${m.name}`.toLowerCase().includes(search)) continue;
      const row = byId.get(m.id) ?? { id: m.id, name: m.name, kinds: [] };
      row.kinds.push(m.kind === "video" ? "Video" : "Image");
      byId.set(m.id, row);
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  };
  return (
    <>
      <Show when={!props.filtered && rows().length}>
        <Group title={count(rows().length, "Cloud Model")}>
          <For each={rows()} keyed={(m) => m.id}>
            {(m) => (
              <RecordRow
                name={m().name}
                meta={["Cloud", ...m().kinds, guideOf(m().id)].filter(Boolean).join(" · ")}
                onOpen={() => setGuiding(m().id)}
                menu={[{ label: "Guide…", onSelect: () => setGuiding(m().id) }]}
              />
            )}
          </For>
        </Group>
      </Show>
      <Show when={guiding()} keyed>
        {(id) => (
          <GuideDialog model={id} binding={bindingOf(id)} onClose={() => setGuiding(undefined)} />
        )}
      </Show>
    </>
  );
}
