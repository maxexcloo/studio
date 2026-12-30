import { Show, createEffect, createSignal, untrack } from "solid-js";

import type { TasteRef, TasteSide } from "../../api/types.gen";
import { sortedBy } from "../../lib/lists/sort";
import { Chip } from "../../ui/buttons/chips";
import { TextArea } from "../../ui/fields/text-field";
import { Group } from "../../ui/rows/group";
import { TagList } from "../../ui/rows/tag-list";
import { AddRefs } from "./add-refs";
import { KIND, sameRef, TRAITS, useRefName } from "./names";

/** A rule is a like marked always or a dislike marked never; it lists under Always or Never, not with the rest of its side. */
const isRule = (r: TasteRef) => !!(r.always || r.never);

/** The values of a list as chips, each with its kind and a remove button. */
function RefChips(props: { refs: TasteRef[]; onRemove: (ref: TasteRef) => void }) {
  const refName = useRefName();
  return (
    <Show when={props.refs.length}>
      <TagList items={sortedBy(props.refs, (r) => `${KIND[r.kind]} ${refName(r.kind, r.id)}`)}>
        {(r) => (
          <Chip removeLabel={`Remove ${refName(r.kind, r.id)}`} onRemove={() => props.onRemove(r)}>
            <span class="text-muted">{KIND[r.kind]}</span>
            {refName(r.kind, r.id)}
          </Chip>
        )}
      </TagList>
    </Show>
  );
}

/** The side's refs with one added or taken off; a trait takes the place of its opposite. */
const toggled = (refs: TasteRef[], ref: TasteRef) => {
  const opposite =
    ref.kind === "traits" ? TRAITS.find((t) => t.id === ref.id)?.opposite : undefined;
  return refs.some((r) => sameRef(r, ref) && isRule(r) === isRule(ref))
    ? refs.filter((r) => !sameRef(r, ref))
    : [
        ...refs.filter(
          (r) => !sameRef(r, ref) && !sameRef(r, { kind: "traits", id: opposite ?? "" }),
        ),
        ref,
      ];
};

/** One side's free text, saved as you type, and the families, LoRAs, models, resolutions, roles, shapes, traits and words added to it. */
export function Side(props: {
  title: string;
  side: TasteSide;
  placeholder: string;
  onSave: (side: TasteSide) => void;
}) {
  // The profile seeds the text; typing stays local so a save landing mid-word can't rewind it.
  const [text, setText] = createSignal(untrack(() => props.side.text));
  let timer = 0;
  let box!: HTMLDivElement;
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = 0;
      props.onSave({ ...props.side, text: v });
    }, 500);
  };
  // Text changed elsewhere (Clear, a chat, another device) replaces what the box holds unless it
  // is being typed in, so the next chip doesn't save the old text back.
  createEffect(
    () => props.side.text,
    (saved) => {
      if (!timer && !box.contains(document.activeElement)) setText(saved);
    },
  );
  const all = () => props.side.refs ?? [];
  const refs = () => all().filter((r) => !isRule(r));
  const save = (next: TasteRef[]) => props.onSave({ ...props.side, text: text(), refs: next });
  return (
    <Group
      title={props.title}
      action={
        <AddRefs
          title={props.title}
          refs={refs()}
          onToggle={(picked) => save(picked.reduce(toggled, all()))}
        />
      }
    >
      <div ref={box} class="space-y-3 py-3">
        <TextArea
          hideLabel
          label={props.title}
          value={text()}
          onChange={type}
          placeholder={props.placeholder}
          rows={2}
        />
        <RefChips refs={refs()} onRemove={(r) => save(all().filter((x) => x !== r))} />
      </div>
    </Group>
  );
}

/**
 * Always or Never: the side's rules, which apply everywhere. Always takes words, as only a prompt
 * can always include something; Never takes whatever Dislikes does.
 */
export function Rule(props: {
  title: "Always" | "Never";
  side: TasteSide;
  onSave: (side: TasteSide) => void;
}) {
  const mark = () => (props.title === "Always" ? { always: true } : { never: true });
  const all = () => props.side.refs ?? [];
  const refs = () => all().filter(isRule);
  const save = (next: TasteRef[]) => props.onSave({ ...props.side, refs: next });
  return (
    <Group
      title={props.title}
      action={
        <AddRefs
          title={props.title}
          refs={refs()}
          label="Add Word"
          wordsOnly={props.title === "Always"}
          onToggle={(picked) => {
            const own = mark();
            save(picked.reduce((list, ref) => toggled(list, { ...ref, ...own }), all()));
          }}
        />
      }
    >
      <Show when={refs().length}>
        <div class="py-3">
          <RefChips refs={refs()} onRemove={(r) => save(all().filter((x) => x !== r))} />
        </div>
      </Show>
    </Group>
  );
}
