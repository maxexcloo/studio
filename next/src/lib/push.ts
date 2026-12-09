import { api } from "../api/client";

/** "install" means the browser offers Push only once the app is on the Home Screen. */
export type PushStatus = "denied" | "install" | "off" | "on" | "unsupported";

const DEVICE = "studio-push-device";
const standalone = () =>
  matchMedia("(display-mode: standalone)").matches ||
  (navigator as { standalone?: boolean }).standalone === true;
const registration = () => navigator.serviceWorker?.getRegistration();

const decodeKey = (base64url: string) => {
  const base64 = base64url.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (c) =>
    c.charCodeAt(0),
  );
};
const sameKey = (current: ArrayBuffer | null, key: Uint8Array) =>
  current?.byteLength === key.length && new Uint8Array(current).every((b, i) => b === key[i]);

/** This browser's device ID, stable so subscribing again replaces its record. */
export const deviceId = () => localStorage.getItem(DEVICE);

export async function pushStatus(): Promise<PushStatus> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window))
    return /iPhone|iPad/.test(navigator.userAgent) && !standalone() ? "install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  const worker = await registration();
  if (!worker) return "unsupported";
  const id = deviceId();
  if (!id || !(await worker.pushManager.getSubscription())) return "off";
  // Studio drops devices whose subscriptions expire, so it decides whether this one is on.
  const { devices } = await api.request("GET /api/push/subscriptions");
  return devices?.some((d) => d.id === id) ? "on" : "off";
}

/** Must run from a tap: browsers ask for permission only in response to the user. */
export async function enablePush(label: string) {
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error("Notifications are not allowed");
  const [{ publicKey }, worker] = await Promise.all([
    api.request("GET /api/push/key"),
    registration(),
  ]);
  if (!worker) throw new Error("Notifications need the installed app");
  const key = decodeKey(publicKey);
  let subscription = await worker.pushManager.getSubscription();
  if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await worker.pushManager.subscribe({
    applicationServerKey: key,
    userVisibleOnly: true,
  });
  const { endpoint = "", expirationTime, keys = {} } = subscription.toJSON();
  const id = deviceId() ?? crypto.randomUUID();
  localStorage.setItem(DEVICE, id);
  await api.request("POST /api/push/subscriptions", {
    body: {
      deviceId: id,
      label,
      subscription: {
        endpoint,
        expirationTime,
        keys: { auth: keys.auth ?? "", p256dh: keys.p256dh ?? "" },
      },
    },
  });
}

/** Forgets this browser's subscription whatever Studio answers. */
export async function disablePush() {
  const id = deviceId();
  try {
    if (id) await api.request("DELETE /api/push/subscriptions/{id}", { params: { id } });
  } finally {
    await (await (await registration())?.pushManager.getSubscription())?.unsubscribe();
  }
}
