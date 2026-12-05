// Stock iOS confirmation (action sheet), share sheet (UIActivityViewController) and haptics.
import * as Haptics from "expo-haptics";
import { ActionSheetIOS, Alert, Share as NativeShare } from "react-native";

import type { Confirm, Notify, Share, Tap } from "./types";

export const confirm: Confirm = ({ anchor, confirm: label, message, title }) =>
  new Promise((resolve) =>
    ActionSheetIOS.showActionSheetWithOptions(
      {
        anchor: anchor ?? undefined,
        cancelButtonIndex: 1,
        destructiveButtonIndex: 0,
        message,
        options: [label, "Cancel"],
        title,
      },
      (index) => resolve(index === 0),
    ),
  );

export const share: Share = async ({ title, url }) => {
  await NativeShare.share({ title, url });
};

/** Success is a haptic beside the change in place; a failure not shown inline is a native alert. */
export const notify: Notify = (message, kind = "success") => {
  if (kind === "success") {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    return;
  }
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  Alert.alert(message);
};

export const tap: Tap = () => void Haptics.selectionAsync();
