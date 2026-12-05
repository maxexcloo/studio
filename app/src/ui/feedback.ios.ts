// Stock iOS confirmation (action sheet), text prompt (alert), share sheet
// (UIActivityViewController) and haptics.
import * as Haptics from "expo-haptics";
import {
  ActionSheetIOS,
  Alert,
  type GestureResponderEvent,
  Share as NativeShare,
} from "react-native";

import type { Confirm, Notify, Prompt, Share, Tap } from "./types";

let touched: number | null = null;

/**
 * Root's responder capture: remembers the view each touch starts on and never claims it, so an
 * iPad action sheet points at the control that asked for it.
 */
export function rememberTouch(event: GestureResponderEvent) {
  touched = Number(event.nativeEvent.target) || null;
  return false;
}

export const confirm: Confirm = ({ anchor, confirm: label, message, title }) =>
  new Promise((resolve) =>
    ActionSheetIOS.showActionSheetWithOptions(
      {
        anchor: anchor ?? touched ?? undefined,
        cancelButtonIndex: 1,
        destructiveButtonIndex: 0,
        message,
        options: [label, "Cancel"],
        title,
      },
      (index) => resolve(index === 0),
    ),
  );

/** iOS alerts take no placeholder, so the message carries any hint. */
export const prompt: Prompt = ({ confirm: label, message, title, value }) =>
  new Promise((resolve) =>
    Alert.prompt(
      title,
      message,
      [
        { onPress: () => resolve(null), style: "cancel", text: "Cancel" },
        { isPreferred: true, onPress: (text) => resolve(text?.trim() || null), text: label },
      ],
      "plain-text",
      value,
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
