import { createSignal } from "solid-js";

const midnight = (days: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).getTime();
};
const [today, setToday] = createSignal(midnight(0));
/** The day it is, as its midnight, which follows the clock while a tab stays open. */
export { today };

let timer: ReturnType<typeof setTimeout> | undefined;
function check() {
  setToday(midnight(0));
  clearTimeout(timer);
  timer = setTimeout(check, midnight(1) - Date.now());
}
check();
// A device that slept through midnight may hold its timers back.
document.addEventListener("visibilitychange", check);
