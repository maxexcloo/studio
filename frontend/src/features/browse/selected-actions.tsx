import { Download } from "lucide";
import { Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { ActionButton, BarDivider } from "../../ui/action-bar";
import { DISLIKE, Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { BarAction } from "./bar-action";
import type { ExternalAction } from "./external-viewer";
import type { Source } from "./hides";
import { actionRow, toggleHidden, type Hideable } from "./offer";
import { LikeMenu, MoreMenu } from "./offer-bar";

/**
 * What a selection bar does with what is chosen, laid out as the gallery's: importing by name, a
 * hairline, Like and Dislike, then ⋯, which holds the import too on a phone.
 */
export function SelectedActions(props: {
  source: Source;
  /** Importing what isn't here yet, none once it all is. */
  onImport?: () => unknown;
  importing: boolean;
  liked: boolean;
  /** Like's rows for all of them together. */
  collections: () => MenuItem[];
  hides: () => Hideable[];
  /** Add to Project's row, none while Dream is off. */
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
  const more = () => [...(!desktop() && imports() ? [actionRow(imports()!)] : []), ...project()];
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
      <LikeMenu liked={props.liked} items={() => props.collections()} />
      <ActionButton
        label={disliked() ? "Undo Dislike" : "Dislike"}
        on={disliked()}
        mark
        onClick={() => {
          toggleHidden(props.source, props.hides());
          props.onDone();
        }}
      >
        <Icon of={DISLIKE} class={disliked() ? "fill-danger text-danger" : undefined} />
      </ActionButton>
      <Show when={more().length}>
        <MoreMenu items={more} />
      </Show>
    </>
  );
}
