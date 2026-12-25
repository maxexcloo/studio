import { useQuery } from "@tanstack/solid-query";
import { createSignal, createUniqueId } from "solid-js";

import { settingsQueries } from "../../data/core";
import { count } from "../../lib/format";
import { useModels } from "../../queries/models";
import { useAppSettings, useDeployment } from "../../queries/settings";
import { useConnectRadiance } from "../../queries/setup";
import { Group } from "../../ui/group";
import { Row } from "../../ui/row";
import { TextField } from "../../ui/text-field";
import { TextLink } from "../../ui/text-link";
import { Step, type StepProps } from "./step";

/** Where Radiance runs, tried before it is saved, starting from the address that answers. */
export function RadianceStep(props: StepProps) {
  const deployment = useDeployment();
  const settings = useAppSettings();
  const connections = useQuery(() => settingsQueries.connections());
  const health = useQuery(() => settingsQueries.connectionHealth());
  const models = useModels();
  const connect = useConnectRadiance();
  const form = createUniqueId();
  const [typed, setTyped] = createSignal<string>();
  const setting = () => settings.data?.find((s) => s.key === "radiance.url");
  const running = () => connections.data?.find((c) => c.name === "Radiance");
  const locked = () => setting()?.source === "file";
  const url = () => typed() ?? (deployment.data?.radianceUrl || String(setting()?.value ?? ""));
  const state = () => health.data?.find((h) => h.id === running()?.id);
  const connected = () => !!state()?.healthy && url().trim() === running()?.url;
  const status = () => {
    if (health.isFetching) return "Checking…";
    if (!connected()) return "Not Connected";
    return models.isSuccess
      ? `Connected · ${count(models.data?.length ?? 0, "Model")}`
      : "Connected";
  };
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (!connected() && !locked()) await connect.mutate(url().trim());
    props.next();
  };
  return (
    <Step
      title="Connect Radiance"
      hint="Radiance runs the models that make your images, videos and text."
      back={props.back}
      action={connected() || locked() ? "Continue" : "Connect"}
      form={form}
      pending={connect.isPending}
      disabled={!url().trim()}
      onSkip={connected() || locked() ? undefined : props.next}
    >
      <form id={form} class="space-y-5" onSubmit={(e) => void submit(e).catch(() => {})}>
        <TextField
          label="Radiance Address"
          value={url()}
          onChange={setTyped}
          disabled={locked()}
          error={connect.isPending ? undefined : connect.error?.message}
        />
        <Group>
          <Row
            label="Status"
            hint={
              locked() && !connected()
                ? state()?.detail
                : locked()
                  ? "Set in studio.yaml."
                  : undefined
            }
          >
            <span role="status" class="text-sm text-muted tabular-nums">
              {status()}
            </span>
          </Row>
          <Row
            label="Key"
            hint={
              running()?.key
                ? undefined
                : "If Radiance asks for one, name its variable in studio.yaml."
            }
          >
            <span class="text-sm text-muted">
              {running()?.key ? `From ${running()!.key}` : "None"}
            </span>
          </Row>
          <Row label="New to Radiance?" hint="Run it on this computer or another one first.">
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
