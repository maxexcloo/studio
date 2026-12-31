// Which voice is being saved or changed. The form (`voice-form.tsx`) loads after the shell.
import { createSignal } from "solid-js";

/** A voice to save from the audio `media`, or with an `id` the saved one to change. */
export type VoiceDraft = { id?: number; name?: string; media: number; transcript: string };
export const [keeping, setKeeping] = createSignal<VoiceDraft>();
/** Save Voice: names a clip and what it says, to clone it again. */
export const openVoice = (voice: VoiceDraft) => void setKeeping({ ...voice });
