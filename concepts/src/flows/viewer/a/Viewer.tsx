import {
  actionProps,
  Button,
  IconButton,
  IconToggle,
  Menu,
  ThumbnailStrip,
  Toolbar,
  Viewer,
} from "@/kit";
import { generationOf } from "@/plugins/gallery/viewer/data";
import type { ViewerProps } from "@/plugins/gallery/viewer/types";
import { useViewer } from "@/plugins/gallery/viewer/useViewer";

import styles from "./Viewer.module.css";

const iterate = actionProps("iterate");

/** Photos-style: quiet top bar, a set strip and one bottom toolbar with Iterate as the primary. */
export default function ViewerA(props: ViewerProps) {
  const viewer = useViewer(props);
  const { actions, item } = viewer;
  const set = generationOf(item).items;

  return (
    <Viewer
      actions={() => (
        <Menu actions={actions.menu} onAction={actions.run}>
          <IconButton {...actionProps("more")} tone="media" />
        </Menu>
      )}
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
          <Toolbar label="Item Actions">
            <IconToggle
              {...actionProps("like")}
              isSelected={actions.rating === 1}
              onChange={() => actions.run("like")}
              tone="media"
            />
            <span className={styles.narrow}>
              <IconButton {...actionProps("details")} onPress={viewer.showDetails} tone="media" />
            </span>
            <Button icon={iterate.icon} onPress={() => actions.run("iterate")} variant="primary">
              {iterate.label}
            </Button>
            <IconButton
              {...actionProps("download")}
              onPress={() => actions.run("download")}
              tone="media"
            />
            <IconToggle
              {...actionProps("compare")}
              isSelected={viewer.comparing}
              onChange={() => actions.run("compare")}
              tone="media"
            />
          </Toolbar>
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
      renderSlide={viewer.slide}
    />
  );
}
