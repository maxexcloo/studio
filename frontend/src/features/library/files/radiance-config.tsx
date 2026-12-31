import { createEffect, createSignal, createUniqueId, Show } from "solid-js";

import { Button } from "../../../ui/buttons/button";
import { TextArea } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { Empty, LoadingState } from "../../../ui/marks/empty";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { CopyButton } from "../../../ui/notices/copy-button";
import { toast } from "../../../ui/notices/toast";
import { useFleetConfig, useSaveFleetConfig } from "./fleet-queries";

/** View, edit, validate and hot-reload Radiance's `radiance.yaml` file. */
export function RadianceConfigDialog(props: { open: boolean; onClose: () => void }) {
  const config = useFleetConfig(() => props.open);
  const save = useSaveFleetConfig();
  const [loaded, setLoaded] = createSignal(false);
  const [version, setVersion] = createSignal("");
  const [text, setText] = createSignal("");
  const [error, setError] = createSignal("");

  // A copy read earlier shows only once Studio has checked it is still the file's.
  createEffect(
    () => (config.isSuccess && config.fetchStatus === "idle" ? config.data : undefined),
    (data) => {
      if (!data || loaded()) return;
      setVersion(data.version);
      setText(data.text);
      setLoaded(true);
    },
  );

  const form = createUniqueId();
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    setError("");
    void save.mutate({ version: version(), text: text() }).then(
      () => {
        toast.success("Radiance reloaded.");
        props.onClose();
      },
      (err: Error) =>
        props.open
          ? setError(err.message)
          : toast.error(`radiance.yaml wasn't saved. ${err.message}`),
    );
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title="radiance.yaml"
      size="xl"
      footer={
        <DialogFooter
          leading={
            <CopyButton variant="secondary" size="md" text={text()} disabled={!loaded() || !text()}>
              Copy
            </CopyButton>
          }
        >
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={form}
            pending={save.isPending}
            disabled={!loaded() || !text().trim() || save.isPending}
          >
            Validate &amp; Reload
          </Button>
        </DialogFooter>
      }
    >
      <Show when={!config.isError && !loaded()}>
        <LoadingState label="Loading Config" compact />
      </Show>
      <Show when={config.isError && !loaded()}>
        <Empty
          compact
          action={
            <Button variant="secondary" onClick={() => void config.refetch()}>
              Try Again
            </Button>
          }
        >
          {config.error?.message || "Could not load radiance.yaml."}
        </Empty>
      </Show>
      <Show when={loaded()}>
        <form id={form} class="space-y-3" onSubmit={submit}>
          <TextArea
            hideLabel
            label="Radiance Config"
            value={text()}
            onChange={(value) => {
              setText(value);
              if (error()) setError("");
            }}
            rows={16}
            class="overflow-x-auto font-mono text-xs! whitespace-pre"
          />
          <Show when={error()}>
            <ErrorMessage boxed>{error()}</ErrorMessage>
          </Show>
        </form>
      </Show>
    </Modal>
  );
}
