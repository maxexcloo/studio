import { createSignal, Loading, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { createSearch } from "../../lib/lists/search";
import { useUploadReferences } from "../../queries/jobs/references";
import { Modal } from "../../ui/layers/modal";
import { LoadingState } from "../../ui/marks/empty";
import { ErrorMessage } from "../../ui/marks/error-message";
import { toast } from "../../ui/notices/toast";
import { referenceFailed, referenceOf } from "../composer/draft/draft";
import {
  fresh,
  listOf,
  type PickerFilter,
  PickerBar,
  PICTURE_TYPES,
} from "../composer/references/reference-filters";
import { Grid } from "../composer/references/reference-grid";

/** Picks one picture from the gallery or uploads, as the composer's references do. */
export function PictureChooser(props: {
  /** The picture it chooses, by name; closed without one. */
  role?: string;
  /** Read as a picture is picked, so one that has to be waited for goes where it was picked for. */
  onPick: (id: number) => void;
  onClose: () => void;
}) {
  const [typed, q, setQ] = createSearch();
  const [filters, setFilters] = createSignal<PickerFilter>(fresh);
  const upload = useUploadReferences();
  const pick = async (items: StoreMedia[], add: boolean) => {
    const { onPick } = props;
    if (add && items[0]) onPick(await referenceOf(items[0]));
  };
  const files = async (list: FileList) => {
    const { onPick } = props;
    const results = (await upload.mutate([...list])) ?? [];
    const image = results.find((r) => r.media?.kind === "image")?.media;
    if (image) return onPick(image.id);
    const error = results.find((r) => r.error)?.error;
    toast.error(error ?? "Couldn't add the picture.");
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
