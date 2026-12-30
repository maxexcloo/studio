import { restarting, type StudioError, uploadStopped } from "../../api/client";
import { count } from "../../lib/values/format";

/**
 * Sends files one at a time, carrying on past one that fails, and says which failed and why. It ends
 * early only when Studio can't be reached or the upload is stopped, counting the files left unsent.
 */
export async function sendEach(
  list: File[],
  send: (file: File) => Promise<string | undefined>,
  reachable: () => Promise<boolean>,
) {
  const failed: string[] = [];
  let sent = 0,
    unsent = "";
  for (const file of list) {
    try {
      const error = await send(file);
      if (error) failed.push(`${file.name}: ${error}`);
      else sent++;
    } catch (e) {
      const { message, status } = e as StudioError;
      // A file refused partway reads as a lost connection, and a restart soon ends, so Studio is
      // asked before giving up.
      const lost = !status || restarting.has(status);
      if (!lost || (message !== uploadStopped && (await reachable()))) {
        failed.push(`${file.name}: ${status ? message : "The upload was cut off."}`);
        continue;
      }
      const left = list.length - sent - failed.length;
      unsent = `${count(left, "file")} ${left === 1 ? "wasn't" : "weren't"} sent: ${message}`;
      break;
    }
  }
  const refused =
    failed.length > 1 ? `${failed.length} files couldn't be imported. ${failed[0]}` : failed[0];
  return { sent, problem: [refused, unsent].filter(Boolean).join(". ") };
}
