import { useQuery } from "@tanstack/solid-query";
import { ExternalLink } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { HttpapiConnection } from "../../../api/types.gen";
import { settingsQueries } from "../../../data/core";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Spinner } from "../../../ui/empty";
import { EnvCallout } from "../../../ui/env-callout";
import { Icon } from "../../../ui/icon";
import { Row } from "../../../ui/row";
import { CloudCredit } from "./cloud-credit";
import { Placed } from "./plugins";

/**
 * Administration › Connections: each outside service Studio and its running plugins reach, by
 * name, with what uses it, whether it answers, its key's variable and the settings that say how to
 * reach it, and the cloud's credit while Cloud runs.
 */
export default function Connections() {
  const me = useMe();
  const list = useQuery(() => settingsQueries.connections());
  const health = useQuery(() => settingsQueries.connectionHealth());
  const [testingId, setTestingId] = createSignal<string | null>(null);
  const named = (name: string) => (list.data ?? []).filter((c) => c.name === name);
  const checking = (c: HttpapiConnection) =>
    health.isFetching || !health.data?.find((x) => x.id === c.id);
  const statusText = (c: HttpapiConnection) => {
    const h = health.data?.find((x) => x.id === c.id);
    if (!h || health.isFetching) return "Checking…";
    return h.healthy ? "Answers" : `Not answering: ${h.detail}`;
  };
  const test = (id: string) => {
    setTestingId(id);
    void health.refetch().finally(() => setTestingId(null));
  };
  // Each service's rows: what uses it, with whether it answers, its key and its address where no
  // setting holds it, and Test.
  const rows = (name: string) => () => (
    <For each={named(name)} keyed={(c) => c.id}>
      {(c) => (
        <Row
          label={c().uses}
          hint={
            <>
              <span class="inline-flex flex-wrap items-center gap-1.5">
                <Show when={checking(c())}>
                  <Spinner class="size-3.5" />
                </Show>
                <span>
                  {[
                    statusText(c()),
                    c().key ? `Key from ${c().key}` : "No key",
                    !c().settings?.length && c().url,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <Show when={!c().key && c().variable}>
                {(env) => (
                  <EnvCallout
                    tone="muted"
                    name={env()}
                    lead="Optional key variable"
                    trail="in your environment."
                  />
                )}
              </Show>
            </>
          }
        >
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Test ${c().name} ${c().uses}`}
            pending={health.isFetching && testingId() === c().id}
            disabled={health.isFetching}
            onClick={() => test(c().id)}
          >
            Test
          </Button>
        </Row>
      )}
    </For>
  );
  const openLink = (href: string, ariaLabel: string) => (
    <Button
      as="a"
      size="sm"
      variant="secondary"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={ariaLabel}
    >
      Open
      <Icon of={ExternalLink} class="size-3.5 opacity-70" />
    </Button>
  );
  return (
    <Placed
      section="connections"
      // A setting saying how to reach a service sits with it, and a plugin's others with its first.
      groupOf={(key) =>
        (
          list.data?.find((c) => c.settings?.includes(key)) ??
          list.data?.find((c) => c.plugin && key.startsWith(`plugins.${c.plugin}.`))
        )?.name ?? (key.startsWith("agent.") ? "Studio Agent" : "")
      }
      own={hasPlugin(me, "cloud") ? { "Cloud Credit": CloudCredit } : undefined}
      lead={Object.fromEntries(
        [...new Set((list.data ?? []).map((c) => c.name))].map((n) => [n, rows(n)]),
      )}
      trail={
        named("Radiance").length
          ? {
              Radiance: () => (
                <Row
                  label="Dashboard"
                  hint="Opens Radiance's built-in dashboard in a new tab using Studio's configured key."
                >
                  {openLink("/admin/radiance/", "Open Radiance Dashboard")}
                </Row>
              ),
            }
          : undefined
      }
    />
  );
}
