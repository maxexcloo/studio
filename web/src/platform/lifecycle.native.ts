import { addNetworkStateListener, getNetworkStateAsync, type NetworkState } from "expo-network";
import { AppState } from "react-native";

import type { Lifecycle } from "../events/stream.ts";
import { onSessionChange } from "./credentials.native.ts";

const listeners = new Set<() => void>();
// Assumed online until the first report; a failed connection only backs off until it arrives.
let online = true;

function notify() {
  for (const listener of listeners) listener();
}

function report({ isConnected, isInternetReachable }: NetworkState) {
  online = (isInternetReachable ?? isConnected) !== false;
  notify();
}

addNetworkStateListener(report);
void getNetworkStateAsync().then(report);
AppState.addEventListener("change", notify);
// Signing in reopens a stream that stopped as signed out.
onSessionChange(notify);

/**
 * The app's network and foreground state. iOS reports "inactive" while the app is still on screen
 * (Control Centre, the app switcher), so only "background" closes the stream.
 */
export const lifecycle: Lifecycle = {
  online: () => online,
  subscribe(change) {
    listeners.add(change);
    return () => void listeners.delete(change);
  },
  visible: () => AppState.currentState !== "background",
};
