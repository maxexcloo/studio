import { useQuery } from "@tanstack/solid-query";
import { CircleAlert, CircleCheck } from "lucide";
import { createSignal, createUniqueId, Show } from "solid-js";

import type { HttpapiRadianceTestResult } from "../../api/types.gen";
import { settingsQueries } from "../../data/core";
import { count } from "../../lib/format";
import { noop } from "../../queries/client";
import { useModels } from "../../queries/models";
import { useAppSettings, useDeployment } from "../../queries/settings";
import { useConnectRadiance, useTestRadiance } from "../../queries/setup";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { EnvCallout } from "../../ui/env-callout";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Row } from "../../ui/row";
import { TextField } from "../../ui/text-field";
import { TextLink } from "../../ui/text-link";
import { confirmRestart, movesTo } from "../shell/restart";
import { Step, type StepProps } from "./step";

/** Where Radiance runs, tested live before saving, starting from an auto-detected address when available. */
export function RadianceStep(props: StepProps) {
  const deployment = useDeployment();
  const settings = useAppSettings();
  const connections = useQuery(() => settingsQueries.connections());
  const health = useQuery(() => settingsQueries.connectionHealth());
  const models = useModels();
  const connect = useConnectRadiance();
  const probe = useTestRadiance();
  const form = createUniqueId();

  const [typedUrl, setTypedUrl] = createSignal<string>();
  const [typedEnv, setTypedEnv] = createSignal<string>();
  const [tested, setTested] = createSignal<{
    url: string;
    env: string;
    result: HttpapiRadianceTestResult;
  }>();

  const urlSetting = () => settings.data?.find((s) => s.key === "radiance.url");
  const envSetting = () => settings.data?.find((s) => s.key === "radiance.api-key-env");
  const running = () => connections.data?.find((c) => c.name === "Radiance");

  const urlLockReason = () => {
    const s = urlSetting();
    if (!s) return undefined;
    if (s.source === "env") return `Set by ${s.envVar}`;
    if (s.source === "file" && !s.writable) return "Set in read-only studio.yaml";
    return undefined;
  };
  const urlLocked = () => !!urlLockReason();
  const envEditable = () => {
    const s = envSetting();
    return !!s && s.source !== "env" && !(s.source === "file" && !s.writable);
  };

  const url = () =>
    typedUrl() ?? (deployment.data?.radianceUrl || String(urlSetting()?.value ?? ""));
  const envName = () => typedEnv() ?? String(envSetting()?.value ?? "");

  const state = () => health.data?.find((h) => h.id === running()?.id);
  const currentMatchesRunning = () =>
    url().trim() === running()?.url && envName().trim() === (running()?.key ?? "");
  const liveTest = () => {
    const t = tested();
    if (!t || t.url !== url().trim() || t.env !== envName().trim()) return undefined;
    return t.result;
  };
  const connected = () => {
    const t = liveTest();
    if (t) return t.ok;
    return !!state()?.healthy && currentMatchesRunning();
  };
  const checking = () => probe.isPending || (health.isFetching && !liveTest());

  const runTest = async () => {
    const target = url().trim();
    if (!target) return;
    const keyEnv = envName().trim();
    try {
      const result = await probe.mutate({ url: target, ...(keyEnv ? { apiKeyEnv: keyEnv } : {}) });
      setTested({ url: target, env: keyEnv, result });
    } catch (err) {
      setTested({
        url: target,
        env: keyEnv,
        result: {
          ok: false,
          error: err instanceof Error ? err.message : "Could not test Radiance.",
        },
      });
    }
  };

  const statusLine = () => {
    if (checking()) return "Checking…";
    const t = liveTest();
    if (t) {
      if (!t.ok) return "Not Connected";
      const latency = t.latencyMs ? ` · ${t.latencyMs} ms` : "";
      return `Connected · ${count(t.models ?? 0, "Model")}${latency}`;
    }
    if (!connected()) return "Not Connected";
    return models.isSuccess
      ? `Connected · ${count(models.data?.length ?? 0, "Model")}`
      : "Connected";
  };

  const statusDetail = () => {
    const t = liveTest();
    if (t && !t.ok) return t.error;
    if (urlLocked() && !connected()) return state()?.detail;
    if (urlLocked()) return `${urlLockReason()}.`;
    if (!connected() && currentMatchesRunning() && state()?.detail) return state()?.detail;
    return undefined;
  };

  const needsSave = () => {
    if (urlLocked()) return false;
    const savedUrl = String(urlSetting()?.value ?? "");
    const savedEnv = String(envSetting()?.value ?? "");
    const urlChanged = url().trim() !== running()?.url || url().trim() !== savedUrl;
    const envChanged = envEditable() && envName().trim() !== savedEnv;
    return urlChanged || envChanged || !state()?.healthy;
  };

  const save = async () => {
    const savedEnv = String(envSetting()?.value ?? "");
    const nextEnv = envName().trim();
    await connect.mutate({
      url: url().trim(),
      ...(envEditable() && nextEnv !== savedEnv ? { apiKeyEnv: nextEnv || null } : {}),
    });
    props.next();
  };
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    if (!needsSave()) return props.next();
    // Its failure shows in the form.
    const go = () => void save().catch(noop);
    // Connecting restarts Studio, which also applies an address saved in the step before.
    if (movesTo(settings.data)) confirmRestart(settings.data, go);
    else go();
  };

  return (
    <Step
      title="Connect Radiance"
      hint="Radiance runs your local image, video and text models. Use http://localhost:8000 on this computer, http://radiance:8000 in Docker or Kubernetes, or your server's address."
      direction={props.direction}
      back={props.back}
      action={connected() && !needsSave() ? "Continue" : urlLocked() ? "Continue" : "Connect"}
      form={form}
      pending={connect.isPending}
      disabled={!url().trim()}
      onSkip={connected() || urlLocked() ? undefined : props.next}
    >
      <form id={form} class="space-y-5" onSubmit={submit}>
        <div class="space-y-4">
          <TextField
            label="Radiance Address"
            placeholder="http://localhost:8000"
            value={url()}
            onChange={(v) => {
              setTypedUrl(v);
            }}
            disabled={urlLocked()}
            error={connect.isPending ? undefined : connect.error?.message}
          />
          <Show when={envEditable()}>
            <div class="space-y-1.5">
              <TextField
                label="API Key Variable"
                placeholder="STUDIO_RADIANCE_API_KEY (optional)"
                value={envName()}
                onChange={setTypedEnv}
              />
              <p class="text-xs text-muted">
                Optional environment variable holding Radiance's API key. Studio reads the key from
                your environment and never writes secrets to disk.
              </p>
            </div>
          </Show>
        </div>
        <Group title="Connection">
          <Row
            label="Status"
            hint={
              <>
                <Show when={statusDetail()}>
                  <span>{statusDetail()}</span>
                </Show>
                <Show when={liveTest()?.missingEnv}>
                  {(missing) => (
                    <EnvCallout
                      name={missing()}
                      lead="Set"
                      trail="in your environment, then restart Studio."
                    />
                  )}
                </Show>
              </>
            }
          >
            <span
              role="status"
              class="inline-flex items-center gap-1.5 text-sm text-muted tabular-nums"
            >
              <Show when={checking()}>
                <Spinner class="size-3.5" />
              </Show>
              <Show when={!checking() && connected()}>
                <Icon of={CircleCheck} class="size-4 text-success" />
              </Show>
              <Show when={!checking() && liveTest() && !liveTest()!.ok}>
                <Icon of={CircleAlert} class="size-4 text-warning" />
              </Show>
              <span>{statusLine()}</span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              pending={probe.isPending}
              disabled={!url().trim() || connect.isPending}
              onClick={() => void runTest()}
            >
              Test Connection
            </Button>
          </Row>
          <Show when={!envEditable()}>
            <Row
              label="API Key"
              hint={
                running()?.variable ? (
                  <EnvCallout
                    tone="muted"
                    name={running()!.variable!}
                    lead="If Radiance asks for a key, set"
                    trail="and restart Studio."
                  />
                ) : undefined
              }
            >
              <span class="text-sm text-muted">
                {running()?.key ? `From ${running()!.key}` : "None"}
              </span>
            </Row>
          </Show>
          <Show when={envEditable() && !envName().trim() && !running()?.key}>
            <Row
              label="API Key"
              hint={
                <EnvCallout
                  tone="muted"
                  name="STUDIO_RADIANCE_API_KEY"
                  lead="Export"
                  trail="before starting Studio, or name your own variable above."
                />
              }
            />
          </Show>
          <Row
            label="New to Radiance"
            hint="Install and start Radiance on this computer or another machine, then test its address above."
          >
            <TextLink
              class="text-sm text-muted"
              href="https://codeberg.org/StillDeadcode/radiance"
              target="_blank"
              rel="noreferrer"
            >
              Get Radiance
            </TextLink>
          </Row>
        </Group>
      </form>
    </Step>
  );
}
