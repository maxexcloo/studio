import type { DreamEstimate as Estimate } from "../../../api/types.gen";
import { count } from "../../../lib/values/format";

/** A figure as an estimate gives it: to the nearest five once past twenty. */
const near = (n: number) => (n > 20 ? Math.round(n / 5) * 5 : n);

/** What comes of Dream's hours: nothing until the estimate is read. */
export function outcome(e: Estimate | undefined, held: boolean) {
  if (held) return "Paused for everyone.";
  if (!e) return "";
  if (!e.accounts) return "No account has Dream on.";
  return e.known
    ? `About ${count(near(e.images), "image")} and ${count(near(e.videos), "video")} a day.`
    : "An estimate shows once Dream has made more.";
}
