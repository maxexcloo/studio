// Stock iOS confirmation (action sheet), share sheet (UIActivityViewController) and haptics.
import * as Haptics from "expo-haptics";
import { ActionSheetIOS, Share as NativeShare } from "react-native";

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

export const notify: Notify = (_message, kind = "success") =>
  void Haptics.notificationAsync(
    kind === "success"
      ? Haptics.NotificationFeedbackType.Success
      : Haptics.NotificationFeedbackType.Warning,
  );

export const tap: Tap = () => void Haptics.selectionAsync();
