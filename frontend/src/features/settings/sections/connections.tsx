import { useQuery } from "@tanstack/solid-query";
import { ExternalLink } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { api } from "../../../api/client";
import type { HttpapiConnectionHealth } from "../../../api/types.gen";
import { settingsQueries } from "../../../data/core";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { EnvCallout } from "../../../ui/env-callout";
import { Icon } from "../../../ui/icon";
import { Row } from "../../../ui/row";
import { Toolbar } from "../../../ui/toolbar";
import { CloudCredit } from "./cloud-credit";
import { Placed } from "./plugins";

/**
 * Administration › Connections: each outside service Studio and its running plugins reach, by
 * name, with what uses it, its key's variable, on-demand Test / Test All with status indicators,
 * and the cloud's credit while Cloud runs.
 */
export default function Connections() {
  const me = useMe();
  const list = useQuery(() => settingsQueries.connections());
  const [results, setResults] = createSignal<Record<string, HttpapiConnectionHealth>>({});
  const [testing, setTesting] = createSignal<ReadonlySet<string>>(new Set());
  const [testingAll, setTestingAll] = createSignal(false);
  const named = (name: string) => (list.data ?? []).filter((c) => c.name === name);

  const testOne = (id: string) => {
    setTesting((s) => new Set([...s, id]));
    void api
      .request("GET /api/admin/connections/health", { query: { id } })
      .then(
        (res) => {
          const hit = (res.data ?? []).find((x) => x.id === id);
          if (hit) setResults((r) => ({ ...r, [id]: hit }));
        },
        (err: Error) => {
          setResults((r) => ({ ...r, [id]: { id, healthy: false, detail: err.message } }));
        },
      )
      .finally(() =>
        setTesting((s) => {
          const next = new Set(s);
          next.delete(id);
          return next;
        }),
      );
  };

  const testAll = () => {
    const ids = (list.data ?? []).map((c) => c.id);
    if (!ids.length) return;
    setTestingAll(true);
    setTesting(new Set(ids));
    void api
      .request("GET /api/admin/connections/health")
      .then(
        (res) => {
          const next: Record<string, HttpapiConnectionHealth> = {};
          for (const h of res.data ?? []) next[h.id] = h;
          setResults((r) => ({ ...r, ...next }));
        },
        (err: Error) => {
          const next: Record<string, HttpapiConnectionHealth> = {};
          for (const id of ids) next[id] = { id, healthy: false, detail: err.message };
          setResults((r) => ({ ...r, ...next }));
        },
      )
      .finally(() => {
        setTesting(new Set<string>());
        setTestingAll(false);
      });
  };

  const dotClass = (id: string) => {
    const h = results()[id];
    if (!h) return "bg-muted/50";
    return h.healthy ? "bg-success" : "bg-danger";
  };

  // Each service's rows: what uses it, its key and its address where no setting holds it, and Test.
  const rows = (name: string) => () => (
    <For each={named(name)} keyed={(c) => c.id}>
      {(c) => {
        const result = () => results()[c().id];
        const busy = () => testing().has(c().id);
        return (
          <Row
            label={c().uses}
            hint={
              <>
                <span>
                  {[c().key ? `Key from ${c().key}` : "No key", !c().settings?.length && c().url]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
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
              aria-label={`Test ${c().name} ${c().uses}`}
              pending={busy()}
              disabled={busy()}
              onClick={() => testOne(c().id)}
            >
              <span aria-hidden="true" class={["size-2 shrink-0 rounded-full", dotClass(c().id)]} />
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
        start={<h2 class="hidden text-lg font-medium md:block">Connections</h2>}
        primary={
          <Button
            size="sm"
            variant="secondary"
            pending={testingAll()}
            disabled={testingAll() || !(list.data?.length ?? 0)}
            onClick={testAll}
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
