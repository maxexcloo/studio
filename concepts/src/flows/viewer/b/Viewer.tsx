import { Button, IconButton, IconToggle, Menu, RadialMenu, ThumbnailStrip, Viewer } from "@/kit";
import type { ActionId } from "@/plugins/gallery/viewer/actions";
import { generationOf } from "@/plugins/gallery/viewer/data";
import type { ViewerProps } from "@/plugins/gallery/viewer/types";
import { useViewer } from "@/plugins/gallery/viewer/useViewer";

import styles from "./Viewer.module.css";

/** The long-press ring: RadialMenu holds up to six; the More menu has the rest. */
const RING: ActionId[] = ["like", "animate", "edit", "share", "download", "delete"];
const MORE: ActionId[] = [...RING.slice(1, -1), "compare", "dislike", "delete"];

/** Immersive: media only, a floating pill, actions fanned by long press, details pulled up. */
export default function ViewerB(props: ViewerProps) {
  const viewer = useViewer(props);
  const { actions, item } = viewer;
  const set = generationOf(item).items;

  return (
    <>
      <Viewer
        footer={() => (
          <>
            {viewer.videoBar}
            {set.length > 1 && (
              <ThumbnailStrip
                index={set.indexOf(item)}
                items={set}
                label="Results in This Set"
                onIndexChange={(position) => set[position] && viewer.select(set[position])}
              />
            )}
            <div className={styles.pill}>
              <IconToggle
                icon="like"
                isSelected={actions.rating === 1}
                label="Like"
                onChange={() => actions.run("like")}
                tone="media"
              />
              <Button icon="imagine" onPress={() => actions.run("iterate")} variant="primary">
                Iterate
              </Button>
              <span className={styles.narrow}>
                <IconButton icon="info" label="Details" onPress={viewer.showDetails} tone="media" />
              </span>
              <Menu actions={actions.menu(MORE)} onAction={actions.run}>
                <IconButton icon="more" label="More Actions" tone="media" />
              </Menu>
            </div>
            <p className={styles.hint}>Hold for actions</p>
          </>
        )}
        index={props.index}
        isOpen={props.isOpen}
        items={props.items}
        onIndexChange={viewer.go}
        onOpenChange={props.onOpenChange}
        origin={props.origin}
        ref={viewer.viewer}
        panel={() => viewer.detailsPanel}
        renderSlide={(entry, state) => (
          <div className={styles.media}>
            <RadialMenu
              actions={RING.map(actions.action)}
              label="Item Actions"
              onAction={actions.run}
            >
              {viewer.slide(entry, state)}
            </RadialMenu>
          </div>
        )}
      />
    </>
  );
}
