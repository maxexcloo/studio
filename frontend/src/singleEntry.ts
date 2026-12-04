import type { HistoryRouterProps, Location } from "react-router";

const key = "studio-history";
/** How many left locations Back can return to. */
const kept = 50;

export function isIosStandalone() {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    (matchMedia("(display-mode: standalone)").matches &&
      (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)))
  );
}

/**
 * Keeps the app in one browser history entry: pushes replace it and remember the location they
 * left, and going back replaces it with a remembered one, so Studio's own Back still works but
 * the platform's has nothing to go back to.
 */
export function singleEntry(
  history: HistoryRouterProps["history"],
  storage?: Pick<Storage, "getItem" | "setItem">,
) {
  let behind: Location[] = [];
  try {
    storage ??= window.sessionStorage;
    const saved: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    if (
      Array.isArray(saved) &&
      saved.every(
        (entry) =>
          entry &&
          typeof entry.pathname === "string" &&
          entry.pathname.startsWith("/") &&
          !entry.pathname.startsWith("//") &&
          typeof entry.search === "string" &&
          typeof entry.hash === "string" &&
          typeof entry.key === "string",
      )
    )
      behind = saved.slice(-kept);
  } catch {
    /* Back still works for locations visited in this session. */
  }
  const save = () => {
    try {
      storage?.setItem(key, JSON.stringify(behind));
    } catch {
      /* A full storage only shortens Back after a reload. */
    }
  };
  const { replace } = history;
  history.push = (to, state) => {
    behind.push(history.location);
    behind.splice(0, behind.length - kept);
    save();
    replace(to, state);
  };
  history.go = (delta) => {
    if (delta >= 0 || behind.length < -delta) return;
    const [target] = behind.splice(behind.length + delta);
    save();
    replace(target);
  };
}
