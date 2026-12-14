import { createSignal, lazy, Loading, Show } from "solid-js";

const Dialog = lazy(() => import("./save-person-dialog"));

const [open, setOpen] = createSignal<number[]>();
/** Saves images as a person, with the assistant's name ideas and description where it is on. */
export const openSavePerson = (ids: number[]) => setOpen(ids);

export const SavePerson = () => (
  <Show when={open()}>
    {(ids) => (
      <Loading>
        <Dialog ids={ids()} onClose={() => setOpen()} />
      </Loading>
    )}
  </Show>
);
