import { useQuery } from "@tanstack/solid-query";
import { Circle, CircleCheck, CircleX, ExternalLink } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { HttpapiConnectionHealth } from "../../../api/types.gen";
import { settingsQueries } from "../../../data/cache/settings";
import { testConnections } from "../../../queries/admin";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Toolbar } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { EnvCallout } from "../../../ui/notices/env-callout";
import { Row } from "../../../ui/rows/row";
import { Stats } from "../../../ui/rows/stat-table";
import { Placed } from "../config/placed";
import { CloudCredit } from "./cloud-credit";

/** Test's mark: a shape and a word as well as a colour. */
const STATES = {
  bad: { icon: CircleX, label: "Failed", tone: "text-danger" },
  good: { icon: CircleCheck, label: "Working", tone: "text-success" },
  unchecked: { icon: Circle, label: "Not Tested", tone: "text-muted" },
};

/**
 * Administration › Connections: each outside service Studio and its running plugins reach, by
 * name, with what uses it, its key's variable, whether it worked when last tested, the settings that
 * say how to reach it, and the cloud's credit while Cloud runs.
 */
export default function Connections() {
  const me = useMe();
  const list = useQuery(() => settingsQueries.connections());
  const [results, setResults] = createSignal<Record<string, HttpapiConnectionHealth>>({});
  const [testing, setTesting] = createSignal<readonly string[]>([]);
  const [testingAll, setTestingAll] = createSignal(false);
  const named = (name: string) => (list.data ?? []).filter((c) => c.name === name);

  // Tests one connection, or every one; a request that fails itself marks what it asked about.
  const test = async (id?: string) => {
    const ids = id ? [id] : (list.data ?? []).map((c) => c.id);
    setTesting((t) => [...t, ...ids]);
    const found = await testConnections(id).catch((error: Error) =>
      ids.map((id) => ({ id, healthy: false, detail: error.message })),
    );
    setResults((r) => ({ ...r, ...Object.fromEntries(found.map((h) => [h.id, h])) }));
    // One id goes for each test that asked, as Test All may overlap one already under way.
    setTesting((t) => ids.reduce((left, id) => left.toSpliced(left.indexOf(id), 1), [...t]));
  };
  const testAll = async () => {
    setTestingAll(true);
    await test();
    setTestingAll(false);
  };

  // Each service's rows: what uses it, its key and its address where no setting holds it, and Test.
  const rows = (name: string) => () => (
    <For each={named(name)} keyed={(c) => c.id}>
      {(c) => {
        const result = () => results()[c().id];
        const busy = () => testing().includes(c().id);
        const state = () => STATES[result() ? (result()!.healthy ? "good" : "bad") : "unchecked"];
        return (
          <Row
            label={c().uses}
            hint={
              <>
                <Stats
                  layout="inline"
                  stats={[
                    ["Key", c().key || "None"],
                    ["Address", c().settings?.length ? undefined : c().url],
                  ]}
                />
                <Show when={result() && !result()!.healthy && result()!.detail}>
                  {(detail) => <span class="block text-danger">{detail()}</span>}
                </Show>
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
              aria-label={`Test ${c().name} ${c().uses}, ${state().label}`}
              title={state().label}
              pending={busy()}
              onClick={() => void test(c().id)}
            >
              <Show when={!busy()}>
                <Icon of={state().icon} class={["shrink-0", state().tone]} />
              </Show>
              Test
            </Button>
          </Row>
        );
      }}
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
    <>
      <Toolbar
        noun="Connections"
        primary={
          <Button
            variant="secondary"
            pending={testingAll()}
            disabled={!list.data?.length}
            onClick={() => void testAll()}
          >
            Test All
          </Button>
        }
      />
      <Placed
        section="connections"
        // A setting saying how to reach a service sits with it, and a plugin's others with its first.
        groupOf={(key) =>
          (
            list.data?.find((c) => c.settings?.includes(key)) ??
            list.data?.find((c) => c.plugin && key.startsWith(`plugins.${c.plugin}.`))
          )?.name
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
    </>
  );
}
