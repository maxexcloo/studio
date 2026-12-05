import { useLibraryPages } from "./libraryPages";
import { Pages } from "./Pages";

export default function LibraryScreen() {
  return <Pages pages={useLibraryPages()} title="Library" />;
}
