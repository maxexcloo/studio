const CHUNK = 100;

/** Joins the IDs asked for in one turn, as by cards mounting together, into `read`s of up to 100. */
export function batched(read: (ids: string[]) => Promise<void>) {
  let batch: { ids: Set<number>; done: Promise<void> } | undefined;
  return (ids: number[]): Promise<void> => {
    if (!ids.length) return Promise.resolve();
    if (!batch) {
      const all = new Set<number>();
      const run = async () => {
        batch = undefined;
        const list = [...all].map(String);
        for (let i = 0; i < list.length; i += CHUNK) await read(list.slice(i, i + CHUNK));
      };
      batch = { ids: all, done: Promise.resolve().then(run) };
    }
    for (const id of ids) batch.ids.add(id);
    return batch.done;
  };
}
