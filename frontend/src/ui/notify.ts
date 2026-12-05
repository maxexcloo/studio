import { notifications } from "@mantine/notifications";

/** The one failure notice: a compact, timed banner below the header. */
export function failure(error: unknown) {
  notifications.show({
    color: "red",
    message: error instanceof Error ? error.message : String(error),
    position: "top-right",
    role: "alert",
    autoClose: 8000,
  });
}
