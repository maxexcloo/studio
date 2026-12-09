import { ArrowUp } from "lucide";
import { createSignal, untrack } from "solid-js";

import type { Media } from "../../api/media";
import { ActionButton } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { TextArea } from "../../ui/text-field";
import type { useItemActions } from "../gallery/actions";

// Each item keeps its edit while the viewer steps away and back.
const drafts = new Map<number, string>();

/** The item's prompt over the actions: edit it and Generate runs the item again with it. */
export function PromptField(props: {
  item: Media;
  actions: ReturnType<typeof useItemActions>;
  onDone: () => void;
}) {
  const [text, setText] = createSignal(
    untrack(() => drafts.get(props.item.id) ?? props.item.prompt),
  );
  const changed = () => !!text().trim() && text().trim() !== props.item.prompt.trim();
  const edit = (v: string) => {
    drafts.set(props.item.id, v);
    setText(v);
  };
  const generate = () => {
    if (!changed()) return;
    props.actions.again(props.item, { prompt: text().trim() });
    drafts.delete(props.item.id);
    props.onDone();
  };
  return (
    <div class="pointer-events-auto flex w-full max-w-3xl items-end gap-1 rounded-3xl bg-[#121212] p-1 pl-4 text-white [&>.textfield]:flex-1">
      <TextArea
        label="Prompt"
        value={text()}
        onChange={edit}
        placeholder="Prompt…"
        rows={1}
        enterkeyhint="send"
        class="max-h-32 border-0! bg-transparent! px-0! py-2 text-sm text-white shadow-none!"
        ref={(el) => requestAnimationFrame(() => el.focus())}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
          e.preventDefault();
          generate();
        }}
      />
      <ActionButton label="Generate" on={changed()} disabled={!changed()} onClick={generate}>
        <Icon of={ArrowUp} />
      </ActionButton>
    </div>
  );
}
