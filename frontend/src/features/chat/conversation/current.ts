import { createSignal } from "solid-js";

import { onAccountReset } from "../../../lib/saved/account-reset";

/** The open conversation; "new" is a chat not yet started, unset opens none. */
export const [current, setCurrent] = createSignal<string>();
/** The chat the page shows while another page or the phone list covers it, which a swipe onto Chat opens. */
export const [shown, setShown] = createSignal<string>();
/** Whether a narrow viewport's Chat page is currently showing the Chats list rather than an open thread. */
export const [chatAtList, setChatAtList] = createSignal(true);

onAccountReset(() => {
  setCurrent(undefined);
  setShown(undefined);
});
