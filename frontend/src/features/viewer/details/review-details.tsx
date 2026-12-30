import { ArrowUpRight } from "lucide";
import { Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { useOpenViewer } from "../../../app/viewer/viewer-link";
import { Sheet } from "../../../ui/layers/sheet";
import { Icon } from "../../../ui/marks/icon";
import { Menu, MoreButton } from "../../../ui/menus/menu";
import { divide, useItemActions } from "../../items/menus/actions";
import { Details } from "./details";

/** A result's details, as the viewer gives them; a link in them leaves the sheet for its page. */
export const Shown = (props: { media: StoreMedia; onLeave: () => void }) => (
  <div onClick={(e) => (e.target as Element).closest("a") && props.onLeave()}>
    <Details item={props.media} />
  </div>
);

/** What a deck's Details offers of an item's actions, the deck's own bar holding the rest. */
const OFFERED = ["open-0", "collection", "project", "character", "chat", "iterate", "report"];

/**
 * A deck of gallery items' Details, Review's or a storyboard's stills': the shown result's, with Open,
 * its organising, Character, Chat About This, Continue in Iterate and Report from the item's own menu under its ⋯.
 */
export function ReviewDetails(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  media?: StoreMedia;
  onReport: () => void;
}) {
  const openViewer = useOpenViewer();
  const actions = useItemActions();
  const leave = (run?: () => void) => () => {
    props.onOpenChange(false);
    run?.();
  };
  /** Collecting stays on the card; what leads elsewhere closes the sheet first. */
  const items = (m: StoreMedia) => {
    const open = { label: "Open", icon: <Icon of={ArrowUpRight} />, onSelect: () => openViewer(m) };
    const rows = actions.context(m, { open: [open] }).filter((a) => OFFERED.includes(a.id));
    for (const row of rows)
      if (row.id === "report") row.onSelect = leave(props.onReport);
      else if (["open-0", "chat", "iterate"].includes(row.id)) row.onSelect = leave(row.onSelect);
    return divide(rows);
  };
  return (
    <Sheet
      open={props.open && !!props.media}
      onOpenChange={props.onOpenChange}
      title="Details"
      placement="right"
      reopens
      actions={
        <Show when={props.media}>
          {(m) => (
            <Menu
              label="More"
              trigger={(p) => <MoreButton {...p} size="sm" />}
              items={() => items(m())}
            />
          )}
        </Show>
      }
    >
      <Show when={props.media}>
        {(m) => <Shown media={m()} onLeave={() => props.onOpenChange(false)} />}
      </Show>
    </Sheet>
  );
}
