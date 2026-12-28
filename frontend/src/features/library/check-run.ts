type Step = { title: string; next: () => Promise<void> };

let run = 0;
/** Ends the run under way, so what it is still reading never opens. */
export const stopRun = () => void run++;

/**
 * Opens each record in the editor in turn, reading it first, which can take a while. The run ends
 * once another starts or the editor no longer shows what it did: closed, or opened on another.
 */
export function checkEach<R extends object>(
  ids: string[],
  on: {
    /** Reads a record to open, or nothing for one that no longer waits. */
    read: (id: string) => Promise<R> | undefined;
    /** What the editor shows. */
    shown: () => object | undefined;
    open: (request?: R & { step: Step }) => void;
  },
): Promise<void> {
  const mine = ++run;
  const from = async (at: number, was: object | undefined): Promise<void> => {
    const over = () => mine !== run || on.shown() !== was;
    if (over()) return;
    let n = at,
      reading: Promise<R> | undefined;
    while (n < ids.length && !(reading = on.read(ids[n]!))) n++;
    if (!reading) return on.open(undefined);
    const record = await reading;
    if (over()) return;
    const request = {
      ...record,
      step: {
        title: `Check LoRA ${n + 1} of ${ids.length}`,
        next: () => from(n + 1, request),
      },
    };
    on.open(request);
  };
  return from(0, on.shown());
}
