import { For } from "solid-js";

import { useIdeaLists, useResetIdeaList, useSaveIdeaList } from "../../queries/dream-ideas";
import { EntryList } from "../../ui/entry-list";

/** Ideas: the lists Dream draws a new image idea's actions, places, styles and so on from. */
export default function Ideas() {
  const lists = useIdeaLists();
  const save = useSaveIdeaList();
  const reset = useResetIdeaList();
  return (
    <For each={lists.data} keyed={(l) => l.id}>
      {(l) => (
        <EntryList
          title={l().title}
          noun={l().name}
          empty={`No ${l().title}`}
          entries={l().entries ?? []}
          onSave={(entries) => save.mutate({ id: l().id, entries })}
          onDefault={l().changed ? () => reset.mutate(l().id) : undefined}
        />
      )}
    </For>
  );
}
