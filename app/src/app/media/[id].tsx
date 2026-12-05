// Studio's share target answers with /media/{id} for the first file it imported: open it in the
// viewer, as a link to an item does.
import { Redirect, useLocalSearchParams } from "expo-router";

export default function MediaLink() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={{ params: { id }, pathname: "/viewer/[id]" }} />;
}
