import type { StoreMedia } from "../../api/types.gen";
import { count } from "../../lib/values/format";
import { toast } from "../../ui/notices/toast";

/**
 * Imports several things three at a time, counting them off in a toast, and returns what arrived
 * and those that failed so they stay chosen for another try. The caller says when all arrived.
 */
export async function importEach<T>(
  things: T[],
  noun: string,
  run: (thing: T) => Promise<StoreMedia | StoreMedia[]>,
) {
  const queue = [...things];
  const total = queue.length;
  const failed: T[] = [];
  const items: StoreMedia[] = [];
  if (!total) return { failed, items };
  const id = toast.loading(`Importing ${count(total, noun)}…`);
  let finished = 0;
  const work = async () => {
    for (let thing = queue.shift(); thing !== undefined; thing = queue.shift()) {
      try {
        items.push(...[await run(thing)].flat());
      } catch {
        failed.push(thing);
      }
      finished++;
      if (finished < total) toast.loading(`Imported ${finished} of ${count(total, noun)}…`, { id });
    }
  };
  await Promise.all([work(), work(), work()]);
  if (failed.length) toast.error(`${count(failed.length, noun)} didn't import. Try again.`, { id });
  else toast.dismiss(id);
  return { failed, items };
}

/** One picture's ID once it is imported, under a notice; nothing where it didn't import. */
export async function importing(run: Promise<number>) {
  const id = toast.loading("Importing…");
  try {
    const item = await run;
    toast.dismiss(id);
    return item;
  } catch {
    toast.error("It didn't import. Try again.", { id });
  }
}
