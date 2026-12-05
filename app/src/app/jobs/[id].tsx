// Notification links: a finished job opens its results in the viewer; anything else opens Create,
// where the run shows its progress or its error.
import { Redirect, useLocalSearchParams } from "expo-router";
import { useJob } from "studio-web";

import { Loading } from "@/ui/Loading";

export default function JobLink() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { entry, isPending } = useJob(Number(id));
  if (isPending) return <Loading />;
  const first = entry?.mediaIds[0];
  // The viewer pages the run's set: the job's own set unless it saved into another one.
  const set = entry?.job.setId || id;
  return first === undefined ? (
    <Redirect href="/create" />
  ) : (
    <Redirect href={{ params: { id: String(first), set }, pathname: "/viewer/[id]" }} />
  );
}
