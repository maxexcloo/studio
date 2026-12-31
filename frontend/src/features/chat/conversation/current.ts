import { createSignal } from "solid-js";

import { inSession, listing, trail, trailPath } from "../../../app/openers/trails";
import { onAccountReset } from "../../../lib/saved/account-reset";
import { wide } from "../../../lib/screen/viewport";

/** The open conversation; "new" is a chat not yet started, unset opens none. */
export const [current, setCurrent] = createSignal<string>();
/** The chat the page shows while another page or the phone list covers it, which a swipe onto Chat opens. */
export const [shown, setShown] = createSignal<string>();
/** Where Chat's page is, which its tab and a swipe return to: the open chat or session, or the list. */
export const chatPath = () => {
  if (wide() || listing()) return "/chat";
  return inSession() ? trailPath(trail()) : shown() ? `/chat/${shown()}` : "/chat";
};

onAccountReset(() => {
  setCurrent(undefined);
  setShown(undefined);
});
