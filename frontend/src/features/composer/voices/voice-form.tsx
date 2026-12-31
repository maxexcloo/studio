import { createSignal, createUniqueId, Show } from "solid-js";

import { Button } from "../../../ui/buttons/button";
import { taken } from "../../../ui/dialogs/dialogs";
import { TextArea, TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { EachOpening } from "../../../ui/layers/opening";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { toast } from "../../../ui/notices/toast";
import { useSavedVoices, useSaveVoice } from "./queries";
import { keeping, setKeeping, type VoiceDraft } from "./voice";

/** Save Voice and Edit Voice, mounted once, so it outlives the menu that opened it. */
export const VoiceForm = () => (
  <EachOpening of={keeping()} onClose={() => setKeeping(undefined)}>
    {(voice, opening) => <Form {...opening} voice={voice} />}
  </EachOpening>
);

function Form(props: { voice: VoiceDraft; open: boolean; onClose: () => void }) {
  const form = createUniqueId();
  const save = useSaveVoice();
  const { voices } = useSavedVoices();
  const [name, setName] = createSignal(() => props.voice.name ?? "");
  const [said, setSaid] = createSignal(() => props.voice.transcript);
  const used = () => taken(voices(), props.voice.name)(name().trim());
  const submit = (e: Event) => {
    e.preventDefault();
    const { id, media } = props.voice,
      called = name().trim();
    void save.mutate({ id, media, name: called, transcript: said().trim() }).then(
      () => {
        props.onClose();
        if (!id) toast.success(`${called} is under Voice in the composer`);
      },
      (e: Error) => props.open || toast.error(`The voice wasn't saved. ${e.message}`),
    );
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={(o) => !o && props.onClose()}
      title={props.voice.id ? "Edit Voice" : "Save Voice"}
      size="lg"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={form}
            disabled={!name().trim() || !said().trim() || !!used() || save.isPending}
          >
            Save
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} onSubmit={submit} class="space-y-4">
        <TextField label="Name" value={name()} onChange={setName} maxLength={80} />
        <Show when={used()}>{(why) => <ErrorMessage>{why()}</ErrorMessage>}</Show>
        <TextArea
          label="Transcript"
          value={said()}
          onChange={setSaid}
          placeholder="What it says, word for word…"
          maxLength={2000}
          rows={3}
        />
        <Show when={save.error}>
          {(e) => <ErrorMessage>{(e() as Error).message}</ErrorMessage>}
        </Show>
      </form>
    </Modal>
  );
}
