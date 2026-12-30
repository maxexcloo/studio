// Web Push opt-in for this browser against Studio's VAPID routes. iPhone
// offers Push only in the installed app.
import { api } from "../api/client.ts";
import { ios, standalone } from "../lib/screen/viewport.ts";

const getRegistration = () => navigator.serviceWorker?.getRegistration();

/** "install" means the browser offers Push only once the app is on the Home Screen. */
export type PushStatus = "denied" | "install" | "off" | "on" | "unsupported";

const DEVICE = "studio-push-device";

/** This browser's device ID, once it has subscribed. */
export const deviceId = () => localStorage.getItem(DEVICE);

/** A stable ID for this browser, so subscribing again replaces its device record. */
function ensureDeviceId() {
  const known = localStorage.getItem(DEVICE);
  if (known) return known;
  const id = crypto.randomUUID();
  localStorage.setItem(DEVICE, id);
  return id;
}

function decodeKey(base64url: string) {
  const base64 = base64url.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (c) =>
    c.charCodeAt(0),
  );
}

const sameKey = (current: ArrayBuffer | null, key: Uint8Array) =>
  current?.byteLength === key.length && new Uint8Array(current).every((byte, i) => byte === key[i]);

export async function pushStatus(): Promise<PushStatus> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    return ios && !standalone ? "install" : "unsupported";
  }
  if (Notification.permission === "denied") return "denied";
  const registration = await getRegistration();
  if (!registration) return "unsupported";
  const id = localStorage.getItem(DEVICE);
  if (!id || !(await registration.pushManager.getSubscription())) return "off";
  // The server drops devices whose subscriptions expire, so it decides whether this one is on.
  const { devices } = await api.request("GET /api/plugins/push/subscriptions");
  return devices?.some((device) => device.id === id) ? "on" : "off";
}

/** Must run from a tap: browsers ask for permission only in response to the user. */
export async function enablePush(label: string) {
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error("Notifications are not allowed");
  const [{ publicKey }, registration] = await Promise.all([
    api.request("GET /api/plugins/push/key"),
    getRegistration(),
  ]);
  if (!registration) throw new Error("Notifications need the installed app");
  const key = decodeKey(publicKey);
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({
    applicationServerKey: key,
    userVisibleOnly: true,
  });
  const { endpoint = "", expirationTime, keys: browserKeys = {} } = subscription.toJSON();
  const body = {
    deviceId: ensureDeviceId(),
    label,
    subscription: {
      endpoint,
      expirationTime,
      keys: { auth: browserKeys.auth ?? "", p256dh: browserKeys.p256dh ?? "" },
    },
  };
  return api.request("POST /api/plugins/push/subscriptions", { body });
}

/** Ends this browser's subscription, once Studio has dropped its record or the session it goes with. */
export async function unsubscribePush() {
  const registration = await getRegistration();
  await (await registration?.pushManager.getSubscription())?.unsubscribe();
}

/** Forgets this browser's subscription whatever Studio answers. */
export async function disablePush() {
  const id = localStorage.getItem(DEVICE);
  try {
    if (id) await api.request("DELETE /api/plugins/push/subscriptions/{id}", { params: { id } });
  } finally {
    await unsubscribePush();
  }
}
