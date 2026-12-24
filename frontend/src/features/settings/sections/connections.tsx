import { useQuery } from "@tanstack/solid-query";
import { For } from "solid-js";

import type { HttpapiConnection } from "../../../api/types.gen";
import { settingsQueries } from "../../../data/core";
import { Button } from "../../../ui/button";
import { Row, RowValue } from "../../../ui/row";
import { Placed } from "./plugins";

/**
 * Administration › Connections: each outside service Studio and its running plugins reach, named
 * by its host, with what uses it, whether it answers and the settings that say how to reach it.
 */
export default function Connections() {
  const list = useQuery(() => settingsQueries.connections());
  const health = useQuery(() => settingsQueries.connectionHealth());
  const named = (name: string) => (list.data ?? []).filter((c) => c.name === name);
  const status = (c: HttpapiConnection) => {
    const h = health.data?.find((x) => x.id === c.id);
    if (!h || health.isFetching) return "Checking…";
    return h.healthy ? "Answers" : `Not answering: ${h.detail}`;
  };
  // Each host's rows: what uses it and whether it answers, with Test, and its address where no
  // setting holds it.
  const rows = (name: string) => () => (
    <For each={named(name)} keyed={(c) => c.id}>
      {(c) => (
        <>
          <Row label={c().uses} hint={status(c())}>
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Test ${c().uses}`}
              disabled={health.isFetching}
              onClick={() => void health.refetch()}
            >
              Test
            </Button>
          </Row>
          {!c().settings?.length && (
            <Row label="Address">
              <RowValue text={c().url} />
            </Row>
          )}
        </>
      )}
    </For>
  );
  return (
    <Placed
      section="connections"
      titled
      // A setting saying how to reach a service sits with it, and a plugin's others with its first.
      groupOf={(key) =>
        (
          list.data?.find((c) => c.settings?.includes(key)) ??
          list.data?.find((c) => c.plugin && key.startsWith(`plugins.${c.plugin}.`))
        )?.name ?? ""
      }
      lead={Object.fromEntries(
        [...new Set((list.data ?? []).map((c) => c.name))].map((n) => [n, rows(n)]),
      )}
    />
  );
}
