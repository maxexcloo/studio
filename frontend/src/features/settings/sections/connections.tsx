import { useQuery } from "@tanstack/solid-query";
import { For } from "solid-js";

import type { HttpapiConnection } from "../../../api/types.gen";
import { settingsQueries } from "../../../data/core";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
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
  const named = (name: string) => (list.data ?? []).filter((c) => c.name === name);
  const status = (c: HttpapiConnection) => {
    const h = health.data?.find((x) => x.id === c.id);
    if (!h || health.isFetching) return "Checking…";
    return h.healthy ? "Answers" : `Not answering: ${h.detail}`;
  };
  // Each service's rows: what uses it, with whether it answers, its key and its address where no
  // setting holds it, and Test.
  const rows = (name: string) => () => (
    <For each={named(name)} keyed={(c) => c.id}>
      {(c) => (
        <Row
          label={c().uses}
          hint={[
            status(c()),
            c().key
              ? `Key from ${c().key}`
              : c().variable
                ? `No key; ${c().variable} gives one`
                : "No key",
            !c().settings?.length && c().url,
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Test ${c().name} ${c().uses}`}
            disabled={health.isFetching}
            onClick={() => void health.refetch()}
          >
            Test
          </Button>
        </Row>
      )}
    </For>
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
    />
  );
}
