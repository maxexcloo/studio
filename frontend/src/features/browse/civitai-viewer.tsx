import { createSignal } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { useCivitaiImport, useCivitaiMetadata } from "../../queries/browse";
import { toast } from "../../ui/toast";
import { Embedded } from "./embedded";
import { ExternalViewer, type ExternalItem } from "./external-viewer";
import { useImported, USES } from "./use";

function Details(props: { item: CivitaiItem }) {
  const embedded = useCivitaiMetadata(() => props.item.id);
  const meta = () =>
    (props.item.meta ?? {}) as { steps?: number; cfgScale?: number; sampler?: string };
  return (
    <div class="flex flex-col gap-4 pb-4 text-sm">
      <Embedded metadata={embedded.data?.metadata} />
      <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 tabular-nums">
        <dt class="text-muted">Base</dt>
        <dd>{props.item.baseModel}</dd>
        <dt class="text-muted">Steps</dt>
        <dd>{meta().steps}</dd>
        <dt class="text-muted">Guidance</dt>
        <dd>{meta().cfgScale}</dd>
        <dt class="text-muted">Sampler</dt>
        <dd>{meta().sampler}</dd>
        <dt class="text-muted">Reactions</dt>
        <dd>
          {props.item.stats?.likeCount} likes · {props.item.stats?.heartCount} hearts ·{" "}
          {props.item.stats?.commentCount} comments
        </dd>
      </dl>
    </div>
  );
}

/** Civitai's images and videos in the viewer, stepping through the listing as it loads. */
export function CivitaiViewer(props: {
  items: CivitaiItem[];
  start: number;
  onMore?: () => void;
  onClose: () => void;
}) {
  const importer = useCivitaiImport(),
    done = useImported();
  const [busy, setBusy] = createSignal(false);
  const items = (): ExternalItem[] =>
    props.items.map((m) => ({
      key: String(m.id),
      kind: m.kind === "video" ? "video" : "image",
      url: m.url,
      thumbnail: m.thumbnail,
      title: `${m.kind === "video" ? "Video" : "Image"} by ${m.username}`,
    }));
  return (
    <ExternalViewer
      items={items()}
      start={props.start}
      onClose={props.onClose}
      onChange={(i) => i > props.items.length - 4 && props.onMore?.()}
      actions={(i) =>
        USES.map((u) => ({
          label: u.label,
          icon: u.icon,
          busy: busy(),
          run: async () => {
            setBusy(true);
            try {
              done(await importer.mutate(props.items[i]!.id), u.use);
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Couldn't import");
            } finally {
              setBusy(false);
            }
          },
        }))
      }
      details={(i) => <Details item={props.items[i]!} />}
    />
  );
}
