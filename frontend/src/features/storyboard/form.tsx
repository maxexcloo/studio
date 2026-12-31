import { createSignal, Show } from "solid-js";

import type { StoryboardStoryboard } from "../../api/types.gen";
import { useMediaModels } from "../../queries/models/models";
import { useModelClasses } from "../../queries/models/work";
import { Button } from "../../ui/buttons/button";
import { Select } from "../../ui/fields/select";
import { TextArea, TextField } from "../../ui/fields/text-field";
import { DialogFooter } from "../../ui/layers/modal";
import { Sheet } from "../../ui/layers/sheet";
import { ErrorMessage } from "../../ui/marks/error-message";
import { toast } from "../../ui/notices/toast";
import { Labelled } from "../../ui/rows/group";
import { CharactersChip } from "../composer/characters/character-chip";
import { ModelSelect } from "../models/model-select";
import { ASPECTS } from "../models/profile";
import { useSaveStoryboard } from "./queries";

/** What the form starts from: a storyboard to edit, or what a new one begins with. */
export type StoryboardDraft = {
  id?: number;
  title?: string;
  brief?: string;
  characters?: number[];
  aspect?: string;
  imageModel?: string;
  videoModel?: string;
  /** Whether it has stills, which a new aspect puts out of date. */
  stills?: boolean;
};
const blank = {
  title: "",
  brief: "",
  characters: [] as number[],
  aspect: "16:9",
  imageModel: "",
  videoModel: "",
};

/** New Storyboard and Edit Storyboard: its title, the story its shots tell and who it is about and how it looks. */
export function StoryboardForm(props: {
  open: boolean;
  from: StoryboardDraft;
  onClose: () => void;
  onSaved?: (b: StoryboardStoryboard) => void;
}) {
  const save = useSaveStoryboard();
  const models = useMediaModels(),
    classes = useModelClasses();
  const [form, setForm] = createSignal(() => ({ ...blank, ...props.from }));
  const set = (patch: Partial<typeof blank>) => setForm((f) => ({ ...f, ...patch }));
  const id = () => props.from.id;
  const submit = () => {
    const { title, brief, characters, aspect, imageModel, videoModel } = form();
    void save
      .mutate({ id: id(), input: { title, brief, characters, aspect, imageModel, videoModel } })
      .then(
        (b) => {
          if (props.open) props.onSaved?.(b);
          props.onClose();
        },
        (e: Error) =>
          props.open || toast.error(`${title || "The storyboard"} wasn't saved. ${e.message}`),
      );
  };
  // A new one may leave its title to the text model; it needs something to be known by.
  const ready = () => !!form().title.trim() || (!id() && !!form().brief.trim());
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title={id() ? "Edit Storyboard" : "New Storyboard"}
      placement="right"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button disabled={!ready()} pending={save.isPending} onClick={submit}>
            {id() ? "Save" : "Create"}
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <TextField
          label="Title"
          value={form().title}
          maxLength={200}
          onChange={(title) => set({ title })}
        />
        <TextArea
          label="Brief"
          rows={5}
          value={form().brief}
          maxLength={8000}
          placeholder="The story or idea the shots tell"
          onChange={(brief) => set({ brief })}
        />
        <CastField
          value={form().characters}
          most={20}
          onChange={(characters) => set({ characters })}
        />
        <Select
          label="Aspect"
          value={form().aspect}
          options={[...ASPECTS.video]}
          onChange={(aspect) => set({ aspect })}
        />
        <Show when={props.from.stills && form().aspect !== props.from.aspect}>
          <p class="text-sm text-muted">Every still needs making again in the new aspect.</p>
        </Show>
        <Labelled label="Image Model">
          <ModelSelect
            label="Image Model"
            models={models.list("image")}
            classes={classes.rows("image")}
            value={form().imageModel || undefined}
            unset="Automatic"
            onChange={(id) => set({ imageModel: id ?? "" })}
          />
        </Labelled>
        <Labelled label="Video Model">
          <ModelSelect
            label="Video Model"
            models={models.list("video")}
            classes={classes.rows("video")}
            value={form().videoModel || undefined}
            unset="Automatic"
            onChange={(id) => set({ videoModel: id ?? "" })}
          />
        </Labelled>
        <Show when={save.error}>{(e) => <ErrorMessage>{e().message}</ErrorMessage>}</Show>
      </div>
    </Sheet>
  );
}

/** Which saved characters a storyboard or a shot shows. */
export const CastField = (props: {
  value: number[];
  /** The most it takes, for a whole story more than a shot. */
  most?: number;
  onChange: (ids: number[]) => void;
}) => (
  <Labelled label="Characters">
    <div class="flex">
      <CharactersChip
        field
        characters={props.value}
        most={props.most}
        onCharacters={(ids) => props.onChange(ids)}
      />
    </div>
  </Labelled>
);
