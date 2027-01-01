// Posting to Civitai as the rest of Studio sees it: the row in an item's and a selection's menus, and the
// links in Details. The shell puts both in their slots; the dialog (`post-dialog.tsx`) loads after it.
import { Upload } from "lucide";
import { createSignal, For } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { useObserved } from "../../queries/client/observed";
import { icon } from "../../ui/marks/icon";
import type { MenuItem } from "../../ui/menus/menu";
import { DetailLink, Row } from "../../ui/rows/row";
import { civitaiQueries } from "./cache";
import { POST_MOST, postsWith } from "./posts";

/** What the account posted from Studio, newest first; read without holding the menus that ask. */
export const useCivitaiPosts = (enabled: () => boolean) =>
  useObserved(() => ({
    ...civitaiQueries.posts(),
    enabled: enabled(),
    select: (r) => r.items ?? [],
  }));

/** The items Post to Civitai is open for; `done` runs once they are on their way. */
export const [posting, setPosting] = createSignal<{ items: StoreMedia[]; done?: () => void }>();

/** Post to Civitai for items, once a Civitai account is connected; none for sound, which Civitai doesn't take. */
export function usePostRows() {
  const me = useMe();
  const sync = useObserved(() => ({
    ...civitaiQueries.sync(),
    enabled: hasPlugin(me, "civitai"),
  }));
  return (items: StoreMedia[], done?: () => void): MenuItem[] => {
    if (!hasPlugin(me, "civitai") || !sync.data?.username) return [];
    if (!items.length || items.some((m) => m.kind === "audio")) return [];
    const many = items.length > POST_MOST;
    return [
      {
        label: "Post to Civitai…",
        description: many ? `Up to ${POST_MOST} items a post.` : undefined,
        disabled: many,
        icon: icon(Upload),
        onSelect: () => void setPosting({ items, done }),
      },
    ];
  };
}

/** Details' rows for where an item was posted on Civitai. */
export function Posted(props: { item: StoreMedia }) {
  const me = useMe();
  const posts = useCivitaiPosts(() => hasPlugin(me, "civitai"));
  const on = () => (hasPlugin(me, "civitai") ? postsWith(posts.data ?? [], props.item.id) : []);
  return (
    <For each={on()} keyed={(p) => p.id}>
      {(p) => (
        <Row dense label="On Civitai">
          <DetailLink href={p().url} target="_blank" rel="noreferrer">
            {p().state === "published" ? "Published" : "Draft"}
          </DetailLink>
        </Row>
      )}
    </For>
  );
}
