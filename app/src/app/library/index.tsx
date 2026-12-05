import { Pages } from "@/components/Pages";
import { useLibraryPages } from "@/components/pages";

export default function Library() {
  return <Pages pages={useLibraryPages()} title="Library" />;
}
