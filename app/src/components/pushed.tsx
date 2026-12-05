// Every pushed page's screen in one chunk: they share their pages, forms and data, which would
// otherwise join the bundle every page loads up front.
import { useLocalSearchParams } from "expo-router";

import { AccountEditor } from "./admin/AccountEditor";
import { GroupEditor } from "./admin/GroupEditor";
import CivitaiImage from "./plugins/CivitaiImage";
import CivitaiModel from "./plugins/CivitaiModel";
import RedditFeedEditor from "./plugins/RedditFeedEditor";
import RedditPostScreen from "./plugins/RedditPostScreen";

export { default as ChatsScreen } from "./ChatsScreen";
export { default as ComparisonList } from "./compare/ComparisonList";
export { default as ComparisonPage } from "./compare/ComparisonPage";
export { default as DreamDeck } from "./dream/Deck";
export { DreamViewScreen } from "./dream/DreamView";
export { DreamProjectEditor } from "./dream/ProjectEditor";
export { DreamProjectScreen, DreamResultsScreen } from "./dream/Project";
export { DreamProjectsScreen } from "./dream/Projects";
export { LibraryEditor } from "./LibraryEditor";
export { default as LibraryScreen } from "./LibraryScreen";
export { default as PageScreen } from "./PageScreen";
export { default as CivitaiBrowser } from "./plugins/CivitaiBrowser";
export { default as RedditBrowser } from "./plugins/RedditBrowser";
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

/** A Civitai model or image; one route for both keeps the entry small. */
export function CivitaiDetail() {
  const { kind } = useLocalSearchParams<{ kind: string }>();
  return kind === "models" ? <CivitaiModel /> : <CivitaiImage />;
}

/** A Reddit post or feed. */
export function RedditDetail() {
  const { kind } = useLocalSearchParams<{ kind: string }>();
  return kind === "feeds" ? <RedditFeedEditor /> : <RedditPostScreen />;
}
