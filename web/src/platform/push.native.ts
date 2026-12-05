// Native iPhone Push: the raw APNs device token (not an Expo push token) registered with Studio's
// APNs route, notification links, and a badge that clears once the app is seen.
import { getIosPushNotificationServiceEnvironmentAsync } from "expo-application";
import { randomUUID } from "expo-crypto";
import * as Notifications from "expo-notifications";
import { deleteItemAsync, getItem, setItem } from "expo-secure-store";
import { useEffect, useEffectEvent } from "react";
import { AppState } from "react-native";

import { api } from "../api/client.ts";
import type { PushStatus } from "../push.ts";
import { sessionToken } from "./credentials.native.ts";

/** This installation's registration: a stable device ID and the label it was registered with. */
type Device = { id: string; label: string };
const DEVICE = "studio-push-device";

function savedDevice() {
  const saved = getItem(DEVICE);
  return saved ? (JSON.parse(saved) as Device) : undefined;
}

async function deviceToken() {
  const token = await Notifications.getDevicePushTokenAsync();
  if (typeof token.data !== "string") throw new Error("Push needs the iPhone app");
  return token.data;
}

/** The APNs environment of the app's signed aps-environment entitlement, which its tokens belong to. */
async function environment() {
  const signed = await getIosPushNotificationServiceEnvironmentAsync();
  if (!signed) throw new Error("Push needs an iPhone");
  return signed === "development" ? "sandbox" : "production";
}

/** Registering the same device ID again replaces the token Studio holds for it. */
const register = async (device: Device, token: string) =>
  api.request("POST /api/push/apns", {
    body: { deviceId: device.id, environment: await environment(), label: device.label, token },
  });

export async function pushStatus(): Promise<PushStatus> {
  if ((await Notifications.getPermissionsAsync()).status === "denied") return "denied";
  const list = await api.request("GET /api/push/subscriptions");
  if (!list.apnsEnabled) return "unsupported";
  const device = savedDevice();
  return device && list.devices?.some(({ id }) => id === device.id) ? "on" : "off";
}

/** Asks for permission when iOS has not asked yet. */
export async function enablePush(label: string) {
  if (!sessionToken()) throw new Error("Sign in to Studio");
  if (!(await Notifications.requestPermissionsAsync()).granted)
    throw new Error("Notifications are not allowed");
  const device = { id: savedDevice()?.id ?? randomUUID(), label };
  const result = await register(device, await deviceToken());
  setItem(DEVICE, JSON.stringify(device));
  return result;
}

/** Forgets this device's registration whatever Studio answers. */
export async function disablePush() {
  const device = savedDevice();
  if (!device) return;
  try {
    await api.request("DELETE /api/push/subscriptions/{id}", { params: { id: device.id } });
  } finally {
    await deleteItemAsync(DEVICE);
  }
}

/** iOS can issue a new token, such as after a restore, so a registered device sends it again. */
async function refreshToken(token?: string) {
  const device = savedDevice();
  if (!device || !sessionToken()) return;
  if ((await Notifications.getPermissionsAsync()).status !== "granted") return;
  await register(device, token ?? (await deviceToken()));
}

/** The badge is the account's unseen finished jobs, which Studio counts until the app is seen. */
async function clearBadge() {
  await Notifications.setBadgeCountAsync(0);
  if (sessionToken()) await api.request("POST /api/push/seen");
}

/** Studio sends raw APNs payloads, whose own keys only the push trigger carries. */
function link(response: Notifications.NotificationResponse) {
  const { trigger } = response.notification.request;
  const url = trigger && "type" in trigger && trigger.type === "push" && trigger.payload?.url;
  return typeof url === "string" ? url : undefined;
}

/** Mount once in the root layout: opens tapped notifications' links and keeps the token current. */
export function useNotifications(open: (url: string) => void) {
  // Clearing the remembered response means a tap is never followed twice.
  const follow = useEffectEvent((response: Notifications.NotificationResponse) => {
    Notifications.clearLastNotificationResponse();
    const url = link(response);
    if (url) open(url);
  });
  useEffect(() => {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldPlaySound: true,
        shouldSetBadge: false,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
    const launched = Notifications.getLastNotificationResponse();
    if (launched) follow(launched);
    void clearBadge().catch(() => {});
    void refreshToken().catch(() => {});
    const subscriptions = [
      Notifications.addNotificationResponseReceivedListener(follow),
      Notifications.addPushTokenListener(({ data }) => {
        if (typeof data === "string") void refreshToken(data).catch(() => {});
      }),
      AppState.addEventListener("change", (state) => {
        if (state === "active") void clearBadge().catch(() => {});
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, []);
}
