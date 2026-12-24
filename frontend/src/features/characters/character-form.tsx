import { useMutation } from "@tanstack/solid-query";
import { X } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreCharacter, StoreMedia } from "../../api/types.gen";
import { createSearch } from "../../lib/search";
import { saveCharacter } from "../../queries/characters";
import { useUploadReferences } from "../../queries/composer";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { ErrorMessage } from "../../ui/error-message";
import { Labelled } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { Sheet } from "../../ui/sheet";
import { TextArea, TextField } from "../../ui/text-field";
import { referenceFailed, referenceOf } from "../composer/draft";
import {
  fresh,
  listOf,
  type PickerFilter,
  PickerBar,
  PICTURE_TYPES,
} from "../composer/reference-filters";
import { Grid } from "../composer/reference-grid";

type Role = "face" | "body" | "scene";
export const ROLES: { role: Role; label: string }[] = [
  { role: "face", label: "Face" },
  { role: "body", label: "Full Body" },
  { role: "scene", label: "Scene" },
];

type Form = { name: string; appearance: string } & Record<Role, number>;
const formOf = (c?: StoreCharacter): Form => ({
  name: c?.name ?? "",
  appearance: c?.appearance ?? "",
  face: c?.face ?? 0,
  body: c?.body ?? 0,
  scene: c?.scene ?? 0,
});

/** New Character and Edit Character. Appearance is text for generation models, so American English. */
export function CharacterForm(props: { character?: StoreCharacter | "new"; onClose: () => void }) {
  const existing = () => (props.character === "new" ? undefined : props.character);
  const [form, setForm] = createSignal<Form>(() => formOf(existing()));
  const [choosing, setChoosing] = createSignal<Role>();
  const save = useMutation(() => ({
    mutationFn: saveCharacter,
    meta: { inlineError: true },
    onSuccess: () => props.onClose(),
  }));
  const close = () => {
    save.reset();
    props.onClose();
  };
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const submit = () => {
    const f = form();
    save.mutate({
      id: existing()?.id,
      input: {
        name: f.name.trim(),
        appearance: f.appearance.trim(),
        face: f.face || undefined,
        body: f.body || undefined,
        scene: f.scene || undefined,
      },
    });
  };
  return (
    <Sheet
      open={!!props.character}
      onOpenChange={(open) => !open && close()}
      title={existing() ? "Edit Character" : "New Character"}
      placement="right"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!form().name.trim() || !form().appearance.trim() || save.isPending}
            onClick={submit}
          >
            {existing() ? "Save" : "Create"}
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <TextField
          label="Name"
          value={form().name}
          onChange={(name) => set({ name })}
          placeholder="Mara"
        />
        <Labelled label="Appearance">
          <TextArea
            label="Appearance"
            value={form().appearance}
            onChange={(appearance) => set({ appearance })}
            rows={3}
            maxLength={2000}
            placeholder="a tall woman in her thirties with short silver hair and green eyes"
          />
        </Labelled>
        <Labelled label="Pictures">
          <ol class="grid grid-cols-3 gap-2">
            <For each={ROLES}>
              {(r) => (
                <li class="min-w-0 text-center">
                  <Show
                    when={form()[r.role]}
                    fallback={
                      <button
                        type="button"
                        aria-label={`Choose ${r.label}`}
                        onClick={() => setChoosing(r.role)}
                        class="grid aspect-square w-full cursor-pointer place-items-center rounded-md border border-dashed border-border text-xs text-muted"
                      >
                        {r.label}
                      </button>
                    }
                  >
                    {(id) => (
                      <div class="relative aspect-square overflow-hidden rounded-md">
                        <button
                          type="button"
                          aria-label={`Replace ${r.label}`}
                          onClick={() => setChoosing(r.role)}
                          class="size-full cursor-pointer"
                        >
                          <img src={thumbUrl({ id: id() })} alt="" class="size-full object-cover" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${r.label}`}
                          title={`Remove ${r.label}`}
                          onClick={() => set({ [r.role]: 0 })}
                          class="absolute top-0.5 right-0.5 grid size-7 place-items-center rounded-full bg-scrim text-on-media"
                        >
                          <Icon of={X} />
                        </button>
                      </div>
                    )}
                  </Show>
                  <p class="mt-1 text-xs text-muted">{r.label}</p>
                </li>
              )}
            </For>
          </ol>
        </Labelled>
        <Show when={save.error}>{(err) => <ErrorMessage>{err().message}</ErrorMessage>}</Show>
      </div>
      <PictureChooser
        role={ROLES.find((r) => r.role === choosing())?.label}
        onPick={(id) => {
          set({ [choosing()!]: id });
          setChoosing(undefined);
        }}
        onClose={() => setChoosing(undefined)}
      />
    </Sheet>
  );
}

/** Picks one picture from the gallery or uploads, as the composer's references do. */
function PictureChooser(props: {
  role?: string;
  onPick: (id: number) => void;
  onClose: () => void;
}) {
  const [typed, q, setQ] = createSearch();
  const [filters, setFilters] = createSignal<PickerFilter>(fresh);
  const upload = useUploadReferences();
  const pick = async (items: StoreMedia[], add: boolean) => {
    if (add && items[0]) props.onPick(await referenceOf(items[0]));
  };
  const files = async (list: FileList) => {
    const results = (await upload.mutate([...list])) ?? [];
    const image = results.find((r) => r.media?.kind === "image")?.media;
    if (image) props.onPick(image.id);
  };
  return (
    <Modal
      open={!!props.role}
      onOpenChange={(open) => !open && props.onClose()}
      title={`Choose ${props.role ?? ""}`}
      size="xl"
      top
    >
      <div class="flex flex-col gap-3 md:h-[min(36rem,70vh)]">
        <PickerBar
          noun="Pictures"
          q={typed()}
          onSearch={setQ}
          filters={filters()}
          onFilters={setFilters}
          types={PICTURE_TYPES}
          accept="image/*"
          uploading={upload.isPending}
          onFiles={(list) => void files(list).catch(referenceFailed)}
        />
        <Show when={upload.error}>{(err) => <ErrorMessage>{err().message}</ErrorMessage>}</Show>
        <Loading fallback={<LoadingState label="Loading Pictures" />}>
          <Grid
            label="Pictures"
            filter={listOf(filters(), q())}
            picked={[]}
            onPick={(items, add) => void pick(items, add).catch(referenceFailed)}
          />
        </Loading>
      </div>
    </Modal>
  );
}
