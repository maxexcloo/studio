import {
  type ActionId,
  actionProps,
  Button,
  IconButton,
  IconToggle,
  Menu,
  menuAction,
  RadialMenu,
  ThumbnailStrip,
  Viewer,
} from "@/kit";
import { generationOf } from "@/plugins/gallery/viewer/data";
import type { ViewerProps } from "@/plugins/gallery/viewer/types";
import { useViewer } from "@/plugins/gallery/viewer/useViewer";

import styles from "./Viewer.module.css";

/**
 * The long-press ring, clockwise from the top: making, then sending. Delete stays in More, since
 * every slot in an even ring sits beside two others.
 */
const RING = (["like", "edit", "animate", "download", "share"] as const satisfies ActionId[]).map(
  (id) => menuAction(id),
);

const iterate = actionProps("iterate");

/** Immersive: media only, a floating pill, actions fanned by long press, details pulled up. */
export default function ViewerB(props: ViewerProps) {
  const viewer = useViewer(props);
  const { actions, item } = viewer;
  const set = generationOf(item).items;

  return (
    <Viewer
      footer={() => (
        <>
          {viewer.videoBar}
          {set.length > 1 && (
            <div className={styles.narrow}>
              <ThumbnailStrip
                index={set.indexOf(item)}
                items={set}
                label="Results in This Set"
                onIndexChange={(position) => set[position] && viewer.select(set[position])}
              />
            </div>
          )}
          <div className={styles.pill}>
            <IconToggle
              {...actionProps("like")}
              isSelected={actions.rating === 1}
              onChange={() => actions.run("like")}
              tone="media"
            />
            <Button icon={iterate.icon} onPress={() => actions.run("iterate")} variant="primary">
              {iterate.label}
            </Button>
            <span className={styles.narrow}>
              <IconButton {...actionProps("details")} onPress={viewer.showDetails} tone="media" />
            </span>
            <Menu actions={actions.menu} onAction={actions.run}>
              <IconButton {...actionProps("more")} tone="media" />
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
      panel={() => viewer.details()}
      renderSlide={(entry, state) => (
        <div className={styles.media}>
          <RadialMenu actions={RING} label="Item Actions" onAction={actions.run}>
            {viewer.slide(entry, state)}
          </RadialMenu>
        </div>
      )}
    />
  );
}
