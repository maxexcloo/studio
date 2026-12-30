// Uploads from this browser, which Activity lists while they run; a failed one stays until cleared.
import { createSignal } from "solid-js";

import { upload } from "../../api/client";

export type Upload = { id: number; name: string; sent: number; error?: string; stop: () => void };
const [uploads, setUploads] = createSignal<Upload[]>([]);
export { uploads };
export const clearUpload = (id: number) => setUploads((l) => l.filter((u) => u.id !== id));
const patch = (id: number, change: Partial<Upload>) =>
  setUploads((l) => l.map((u) => (u.id === id ? { ...u, ...change } : u)));
let next = 1;

/** `upload`, listed in Activity as `name` with its progress, Stop, and any failure until cleared. */
export function sendUpload<R extends Parameters<typeof upload>[0]>(
  route: R,
  target: string,
  body: FormData | Blob,
  name: string,
) {
  const id = next++,
    stop = new AbortController();
  setUploads((l) => [...l, { id, name, sent: 0, stop: () => stop.abort() }]);
  return upload(route, target, body, (sent) => patch(id, { sent }), stop.signal).then(
    (response) => {
      clearUpload(id);
      return response;
    },
    (error: Error) => {
      if (stop.signal.aborted) clearUpload(id);
      else patch(id, { error: error.message });
      throw error;
    },
  );
}
