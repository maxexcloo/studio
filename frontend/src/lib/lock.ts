import { ios } from "./viewport";

/** iOS ignores `user-scalable=no`, so its page pinch (`gesture*` events) is cancelled here. */
export function lockPageGestures() {
  if (!ios) return;
  for (const type of ["gesturestart", "gesturechange"]) {
    document.addEventListener(type, (e) => e.preventDefault());
  }
}
