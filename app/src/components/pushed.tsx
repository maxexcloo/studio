// Every pushed page's screen in one chunk: they share their pages, forms and data, which would
// otherwise join the bundle every page loads up front.
import { useLocalSearchParams } from "expo-router";

import { AccountEditor } from "./admin/AccountEditor";
import { GroupEditor } from "./admin/GroupEditor";

export { default as DreamDeck } from "./dream/Deck";
export { DreamViewScreen } from "./dream/DreamView";
export { DreamProjectEditor } from "./dream/ProjectEditor";
export { DreamProjectScreen, DreamResultsScreen } from "./dream/Project";
export { DreamProjectsScreen } from "./dream/Projects";
export { LibraryEditor } from "./LibraryEditor";
export { default as LibraryScreen } from "./LibraryScreen";
export { default as PageScreen } from "./PageScreen";
export { default as SettingsScreen } from "./SettingsScreen";
export { default as StatusScreen } from "./StatusScreen";

export function AccountScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <AccountEditor id={id} />;
}

export function GroupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <GroupEditor id={id} />;
}
