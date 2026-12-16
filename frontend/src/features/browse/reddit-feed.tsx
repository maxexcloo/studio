import { createSignal, untrack } from "solid-js";

import type { RedditFeed } from "../../data/plugins/reddit/queries";
import { Button } from "../../ui/button";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextField } from "../../ui/text-field";

/** Subreddit names from names, r/ links or a feed's r/a+b, lowercased, each once. */
export const names = (text: string) => [
  ...new Set(
    text
      .split(/[\s,+]+/)
      .map((s) => s.replace(/^\/?r\//i, "").toLowerCase())
      .filter((s) => /^[a-z0-9_]{2,21}$/.test(s)),
  ),
];

/** New Feed or Edit Feed: its name and subreddits, with Cancel and Create or Save. */
export function FeedDialog(props: {
  /** The feed being edited, or the subreddits a new one starts with. */
  feed?: RedditFeed;
  subreddits: string[];
  busy: boolean;
  onSave: (name: string, subreddits: string[]) => void;
  onClose: () => void;
}) {
  const [name, setName] = createSignal(untrack(() => props.feed?.name ?? ""));
  const [text, setText] = createSignal(untrack(() => props.subreddits.join(", ")));
  const ready = () => !!name().trim() && names(text()).length > 0 && !props.busy;
  const save = () => ready() && props.onSave(name().trim(), names(text()));
  return (
    <Modal
      open
      onOpenChange={(o) => !o && props.onClose()}
      title={props.feed ? "Edit Feed" : "New Feed"}
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button disabled={!ready()} onClick={save}>
            {props.feed ? "Save" : "Create"}
          </Button>
        </DialogFooter>
      }
    >
      <div class="flex flex-col gap-4 px-6 pb-5">
        <TextField label="Name" value={name()} onChange={setName} autofocus />
        <TextField
          label="Subreddits"
          value={text()}
          onChange={setText}
          placeholder="pics, earthporn"
        />
        <p class="-mt-2 text-xs text-muted">Names or r/ links, separated by commas or spaces.</p>
      </div>
    </Modal>
  );
}
