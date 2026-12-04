import { Button, IconButton, IconToggle, Menu, ThumbnailStrip, Toolbar, Viewer } from "@/kit";
import { generationOf } from "@/plugins/gallery/viewer/data";
import type { ViewerProps } from "@/plugins/gallery/viewer/types";
import { useViewer } from "@/plugins/gallery/viewer/useViewer";

import styles from "./Viewer.module.css";

/** Photos-style: quiet top bar, a set strip and one bottom toolbar with Iterate as the primary. */
export default function ViewerA(props: ViewerProps) {
  const viewer = useViewer(props);
  const { actions, item } = viewer;
  const set = generationOf(item).items;

  return (
    <>
      <Viewer
        actions={() => (
          <Menu
            actions={actions.menu([
              "animate",
              "edit",
              "compare",
              "share",
              "download",
              "dislike",
              "delete",
            ])}
            onAction={actions.run}
          >
            <IconButton icon="more" label="More Actions" tone="media" />
          </Menu>
        )}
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
            <Toolbar label="Item Actions">
              <IconToggle
                icon="like"
                isSelected={actions.rating === 1}
                label="Like"
                onChange={() => actions.run("like")}
                tone="media"
              />
              <span className={styles.narrow}>
                <IconButton icon="info" label="Details" onPress={viewer.showDetails} tone="media" />
              </span>
              <Button icon="imagine" onPress={() => actions.run("iterate")} variant="primary">
                Iterate
              </Button>
              <IconButton
                icon="download"
                label="Download"
                onPress={() => actions.run("download")}
                tone="media"
              />
              <IconToggle
                icon="compare"
                isSelected={viewer.comparing}
                label="Compare"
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
        panel={() => viewer.detailsPanel}
        renderSlide={viewer.slide}
      />
    </>
  );
}
