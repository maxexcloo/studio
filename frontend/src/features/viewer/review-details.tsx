import { ArrowUpRight, Flag } from "lucide";
import { Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { Sheet } from "../../ui/sheet";
import { Details } from "./details";
import { useOpenViewer } from "./link";

/** A result's details, as the viewer gives them; a link in them leaves the sheet for its page. */
export const Shown = (props: { media: StoreMedia; onLeave: () => void }) => (
  <div onClick={(e) => (e.target as Element).closest("a") && props.onLeave()}>
    <Details item={props.media} />
  </div>
);

/** A deck of gallery items' Details, Review's or a storyboard's stills': the shown result's, with Open and Report under its ⋯. */
export function ReviewDetails(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  media?: StoreMedia;
  onReport: () => void;
}) {
  const openViewer = useOpenViewer();
  const leaving = (run: () => void) => () => {
    props.onOpenChange(false);
    run();
  };
  return (
    <Sheet
      open={props.open && !!props.media}
      onOpenChange={props.onOpenChange}
      title="Details"
      placement="right"
      reopens
      actions={
        <Menu
          label="More"
          trigger={(p) => <MoreButton {...p} size="sm" />}
          items={[
            {
              label: "Open",
              icon: <Icon of={ArrowUpRight} />,
              onSelect: leaving(() => openViewer(props.media!)),
            },
            {
              label: "Report…",
              icon: <Icon of={Flag} />,
              divider: true,
              onSelect: leaving(props.onReport),
            },
          ]}
        />
      }
    >
      <Show when={props.media}>
        {(m) => <Shown media={m()} onLeave={() => props.onOpenChange(false)} />}
      </Show>
    </Sheet>
  );
}
