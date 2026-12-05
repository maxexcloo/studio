// Notification links: a finished job opens its results in the viewer; anything else opens Create,
// where the run shows its progress or its error.
import { Redirect, useLocalSearchParams } from "expo-router";
import { useJob } from "studio-web";

export default function JobLink() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { entry, isPending } = useJob(Number(id));
  if (isPending) return null;
  const first = entry?.mediaIds[0];
  return first === undefined ? (
    <Redirect href="/create" />
  ) : (
    <Redirect href={{ params: { id: String(first), set: id }, pathname: "/viewer/[id]" }} />
  );
}
