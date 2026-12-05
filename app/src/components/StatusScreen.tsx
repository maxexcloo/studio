// Status, one tap from every space as legacy had it: the queue's counts and the services Studio
// depends on. Queue events keep the counts current; services are read each time it opens.
import { router } from "expo-router";

import { useQueue } from "@/data/queue";
import { useServices } from "@/data/settings";
import { FormView } from "@/ui/Form";
import { Header } from "@/ui/Header";
import { Screen } from "@/ui/Screen";
import type { Field, FormSection, Tone } from "@/ui/types";

const TONES: Record<string, Tone> = {
  configured: "ok",
  offline: "bad",
  ready: "ok",
  unavailable: "warn",
};

const NAMES: Record<string, string> = {
  cloud: "Cloud",
  images: "Images",
  text: "Text",
  videos: "Videos",
};

const titled = (state: string) => state.charAt(0).toUpperCase() + state.slice(1);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export default function StatusScreen() {
  const queue = useQueue().state;
  const services = useServices();
  const counts = queue.data;
  const count = (value: number | undefined) => (value === undefined ? "…" : String(value));
  const held = counts?.held ? "Held for Everyone" : counts?.paused ? "Paused" : undefined;
  const sections: FormSection[] = [
    {
      fields: [
        { id: "running", kind: "value", label: "Running", value: count(counts?.running) },
        { id: "waiting", kind: "value", label: "Waiting", value: count(counts?.queued) },
        {
          id: "failed",
          kind: "value",
          label: "Failed",
          tone: counts?.failed ? "bad" : undefined,
          value: count(counts?.failed),
        },
        ...(held ? [{ id: "held", kind: "value" as const, label: "Queue", value: held }] : []),
        {
          id: "open",
          kind: "link",
          label: "Queue Settings",
          onPress: () => router.push({ params: { id: "queue" }, pathname: "/page/[id]" }),
        },
      ],
      footer: queue.isError ? "The queue could not load." : undefined,
      id: "queue",
      title: "Queue",
    },
    {
      fields: (services.data ?? []).map((service): Field => ({
        description: [
          plural(service.models, "Model"),
          service.running ? `${service.running} Running` : "",
          service.queued ? `${service.queued} Waiting` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        id: service.id,
        kind: "value",
        label: NAMES[service.id] ?? titled(service.id),
        tone: TONES[service.state],
        value: titled(service.state),
      })),
      footer: services.isError ? "Service status could not load." : undefined,
      id: "services",
      title: "Services",
    },
  ];
  return (
    <Screen below grouped>
      <Header large title="Status" />
      <FormView sections={sections} />
    </Screen>
  );
}
