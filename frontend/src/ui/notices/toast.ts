import { createSignal } from "solid-js";

type Kind = "message" | "success" | "error" | "loading";
type Options = {
  /** Replaces the notification with this id in place, as a loading one becomes its outcome. */
  id?: string | number;
  /** How long it shows, in ms: a little longer for an error; loading ones stay until replaced or dismissed. */
  duration?: number;
  action?: { label: string; onClick: () => void };
};
export type Notice = Required<Pick<Options, "id" | "duration">> &
  Pick<Options, "action"> & { kind: Kind; message: string };

const [notice, setNotice] = createSignal<Notice>();
let last = 0;

/** One notification at a time: a new one replaces the one showing. */
function show(kind: Kind, message: string, options: Options = {}) {
  const id = options.id ?? ++last;
  setNotice({
    id,
    duration: options.duration ?? (kind === "loading" ? Infinity : kind === "error" ? 5000 : 4000),
    action: options.action,
    kind,
    message,
  });
  return id;
}

/** The notification showing; `ui/notices/notice-slot.tsx` renders it, in a phone's header on top or desktop's corner. */
export { notice };

/** Shows a notification and returns its id. */
export const toast = Object.assign(
  (message: string, options?: Options) => show("message", message, options),
  {
    success: (message: string, options?: Options) => show("success", message, options),
    error: (message: string, options?: Options) => show("error", message, options),
    loading: (message: string, options?: Options) => show("loading", message, options),
    dismiss: (id: string | number) => setNotice((n) => (n?.id === id ? undefined : n)),
  },
);
