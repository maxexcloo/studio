import { createSignal } from "solid-js";

// The sheets load after the shell paints; the menus and keys that open them use these.
export const [installOpen, setInstallOpen] = createSignal(false);
export const openInstall = () => setInstallOpen(true);
export const [shortcutsOpen, setShortcutsOpen] = createSignal(false);
export const openShortcuts = () => setShortcutsOpen(true);
