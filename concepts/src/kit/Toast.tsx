import {
  Button,
  Text,
  UNSTABLE_Toast as AriaToast,
  UNSTABLE_ToastContent as ToastContent,
  UNSTABLE_ToastQueue as ToastQueue,
  UNSTABLE_ToastRegion as AriaToastRegion,
} from "react-aria-components";

import { Icon } from "./Icon";

import styles from "./Toast.module.css";

export type ToastMessage = {
  /** One action, such as Undo or Retry; the toast stays longer when it has one. */
  action?: { label: string; onAction: () => void };
  description?: string;
  kind?: "failed" | "info" | "success";
  title: string;
};

const queue = new ToastQueue<ToastMessage>({ maxVisibleToasts: 1 });
let shown: string | undefined;

/**
 * Shows a brief, explained message below the top bar; returns a dismiss function. One toast
 * shows at a time: a new one replaces the last, so messages never stack or repeat.
 */
export function toast(content: ToastMessage) {
  if (shown) queue.close(shown);
  const key = queue.add(content, { timeout: content.action ? 8000 : 4000 });
  shown = key;
  return () => queue.close(key);
}

/** Renders queued toasts. The shell mounts it once. */
export function ToastRegion() {
  return (
    <AriaToastRegion className={styles.region} queue={queue}>
      {({ toast: item }) => (
        <AriaToast className={styles.toast} data-kind={item.content.kind ?? "info"} toast={item}>
          {item.content.kind === "failed" && <Icon name="warning" size="small" />}
          {item.content.kind === "success" && <Icon name="check" size="small" />}
          <ToastContent className={styles.content}>
            <Text slot="title">{item.content.title}</Text>
            {item.content.description && (
              <Text className={styles.description} slot="description">
                {item.content.description}
              </Text>
            )}
          </ToastContent>
          {item.content.action && (
            <Button
              className={styles.action}
              onPress={() => {
                item.content.action?.onAction();
                queue.close(item.key);
              }}
            >
              {item.content.action.label}
            </Button>
          )}
          <Button aria-label="Dismiss" className={styles.close} slot="close">
            <Icon name="close" size="small" />
          </Button>
        </AriaToast>
      )}
    </AriaToastRegion>
  );
}
