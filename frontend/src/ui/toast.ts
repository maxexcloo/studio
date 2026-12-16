import { createSignal } from "solid-js";

type Kind = "message" | "success" | "error" | "loading";
type Options = {
  /** Replaces the notification with this id in place, as a loading one becomes its outcome. */
  id?: string | number;
  /** How long it shows, in ms; loading ones stay until replaced or dismissed. */
  duration?: number;
  action?: { label: string; onClick: () => void };
};
export type Notice = Required<Pick<Options, "id" | "duration">> &
  Pick<Options, "action"> & { kind: Kind; message: string };

const [notices, setNotices] = createSignal<Notice[]>([]);
let last = 0;

function show(kind: Kind, message: string, options: Options = {}) {
  const notice: Notice = {
    id: options.id ?? ++last,
    duration: options.duration ?? (kind === "loading" ? Infinity : 4000),
    action: options.action,
    kind,
    message,
  };
  setNotices((all) =>
    all.some((n) => n.id === notice.id)
      ? all.map((n) => (n.id === notice.id ? notice : n))
      : [...all, notice],
  );
  return notice.id;
}

/** The notifications showing, oldest first; `shell/toaster.tsx` renders them. */
export { notices };

/** Shows a notification and returns its id. */
export const toast = Object.assign(
  (message: string, options?: Options) => show("message", message, options),
  {
    success: (message: string, options?: Options) => show("success", message, options),
    error: (message: string, options?: Options) => show("error", message, options),
    loading: (message: string, options?: Options) => show("loading", message, options),
    dismiss: (id: string | number) => setNotices((all) => all.filter((n) => n.id !== id)),
  },
);
