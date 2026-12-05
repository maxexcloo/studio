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
import { offerUndo } from "./undo";

/** The view the latest touch started on, and when. */
let touched: { at: number; tag: number } | null = null;
/** A confirmation follows its tap at once; an older touch may belong to a view since removed. */
const RECENT_MS = 5000;

/**
 * Root's responder capture: remembers the view each touch starts on and never claims it, so an
 * iPad action sheet points at the control that asked for it. Navigation bar items are not React
 * Native views, so a sheet they start has no recent touch and iOS centres it instead.
 */
export function rememberTouch(event: GestureResponderEvent) {
  const tag = Number(event.nativeEvent.target);
  touched = tag ? { at: Date.now(), tag } : null;
  return false;
}

/** The recent touch's view, used once. */
function takeTouch() {
  const recent = touched && Date.now() - touched.at < RECENT_MS ? touched.tag : undefined;
  touched = null;
  return recent;
}

export const confirm: Confirm = ({ anchor, cancel = "Cancel", confirm: label, message, title }) =>
  new Promise((resolve) =>
    ActionSheetIOS.showActionSheetWithOptions(
      {
        anchor: anchor ?? takeTouch(),
        cancelButtonIndex: 1,
        destructiveButtonIndex: 0,
        message,
        options: [label, cancel],
        title,
      },
      (index) => resolve(index === 0),
    ),
  );

/** iOS alerts take no placeholder, so the message carries its hint. */
export const prompt: Prompt = ({ confirm: label, message, placeholder, title, value }) =>
  new Promise((resolve) =>
    Alert.prompt(
      title,
      message || placeholder,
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
export const notify: Notify = (message, kind = "success", undo) => {
  if (kind === "success") {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (undo) offerUndo({ message, undo });
    return;
  }
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  Alert.alert(message);
};

export const tap: Tap = () => void Haptics.selectionAsync();
