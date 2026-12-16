import { Plus } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { count } from "../../lib/format";
import { useLibraryItems } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { blank, openEditor } from "./editor";
import { useRecordMenu } from "./menu";
import { dataOf, Toolbar, useCanEdit } from "./parts";

/** Guides: how to prompt each model family, and which models use each. */
export function Guides() {
  const [q, setQ] = createSignal("");
  const guides = useLibraryItems(() => "guides");
  const bindings = useLibraryItems(() => "guide-bindings");
  const models = useModels();
  const menu = useRecordMenu();
  const canEdit = useCanEdit();
  const shown = () =>
    (guides.data ?? []).filter((g) =>
      `${g.name} ${g.id} ${g.description}`.toLowerCase().includes(q().trim().toLowerCase()),
    );
  const used = (id: string) =>
    (bindings.data ?? [])
      .filter((b) => (b.data as { guide?: string }).guide === id)
      .map((b) => modelName(models.data, (b.data as { model: string }).model));
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Guides"
        action={
          <Show when={canEdit("guides")}>
            <Button
              variant="secondary"
              onClick={() =>
                openEditor({
                  entry: { ...blank("guides"), data: { instruction: "" } },
                  isNew: true,
                })
              }
            >
              <Icon of={Plus} />
              New Guide
            </Button>
          </Show>
        }
      />
      <Show
        when={shown().length}
        fallback={<Empty>{q().trim() ? "No guides match." : "No guides yet."}</Empty>}
      >
        <Group title={count(shown().length, "Guide")}>
          <For each={shown()}>
            {(g) => (
              <RecordRow
                name={g.name}
                meta={g.description || dataOf(g).instruction?.slice(0, 80)}
                onOpen={() => openEditor({ entry: g })}
                menu={menu(g)}
                trailing={
                  <span class="shrink-0 text-xs text-muted" title={used(g.id).join(", ")}>
                    {used(g.id).length
                      ? `${used(g.id).length} ${used(g.id).length === 1 ? "Model" : "Models"}`
                      : "No Models"}
                  </span>
                }
              />
            )}
          </For>
        </Group>
      </Show>
    </>
  );
}
