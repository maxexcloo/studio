import { Download } from "lucide";
import { Show } from "solid-js";

import type { Source } from "../../data/plugin-cache/hides";
import { desktop } from "../../lib/screen/viewport";
import { BarDivider } from "../../ui/bars/action-bar";
import type { MenuItem } from "../../ui/menus/menu";
import { menuSection } from "../../ui/menus/menu-items";
import { BarAction } from "./bar-action";
import type { ExternalAction } from "./external-viewer";
import { actionRow, collectionRow, toggleHidden, type Hideable } from "./offer";
import { DislikeButton, LikeButton, MoreMenu } from "./offer-bar";

/**
 * What a selection bar does with what is chosen, laid out as the gallery's: importing by name, a
 * hairline, Like and Dislike, then ⋯, which holds the import too on a phone. A like or dislike
 * finishes the selection.
 */
export function SelectedActions(props: {
  source: Source;
  /** Importing what isn't here yet, none once it all is. */
  onImport?: () => unknown;
  importing: boolean;
  liked: boolean;
  /** Likes them all, or takes their likes back once every one is liked. */
  onLike: () => void;
  /** Add to Collection's rows for all of them together. */
  collections: () => MenuItem[];
  hides: () => Hideable[];
  /** Add to Dream Project's row, none while Dream is off. */
  project: MenuItem[];
  onDone: () => void;
}) {
  const imports = (): ExternalAction | undefined =>
    props.onImport && {
      label: "Import",
      icon: Download,
      busy: props.importing,
      run: props.onImport,
    };
  // A project chosen finishes the selection.
  const project = () =>
    props.project.map((row) => ({
      ...row,
      items: row.items?.map((r) => ({
        ...r,
        onSelect: () => {
          r.onSelect?.();
          props.onDone();
        },
      })),
    }));
  const more = () =>
    menuSection([
      collectionRow(props.collections()),
      ...project(),
      ...(!desktop() && imports() ? [actionRow(imports()!)] : []),
    ]);
  const disliked = () => props.hides().every((h) => h.hidden);
  return (
    <>
      <Show when={desktop() && imports()}>
        {(a) => (
          <>
            <BarAction action={a()} compact={false} />
            <BarDivider />
          </>
        )}
      </Show>
      <LikeButton
        on={props.liked}
        onClick={() => {
          props.onLike();
          props.onDone();
        }}
      />
      <DislikeButton
        on={disliked()}
        onClick={() => {
          toggleHidden(props.source, props.hides());
          props.onDone();
        }}
      />
      <MoreMenu items={more} />
    </>
  );
}
