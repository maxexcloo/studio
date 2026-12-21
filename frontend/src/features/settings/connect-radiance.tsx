import { createMemo, createSignal, createUniqueId, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { useAppSettings, useConnectRadiance, useDeployment } from "../../queries/settings";
import { Button } from "../../ui/button";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextField } from "../../ui/text-field";

/**
 * A new Studio's first question, for an administrator: where Radiance runs, starting from the
 * address that answers, else the default. Studio saves an address only when Radiance answers there.
 */
export function ConnectRadiance() {
  const deployment = useDeployment();
  const asking = () => !!(deployment.isSuccess && deployment.data.connectRadiance);
  // Kept once asked, so connecting plays the dialog's exit.
  const asked = createMemo((prev?: boolean) => prev || asking());
  return (
    <Show when={asked()}>
      <Form open={asking()} url={deployment.data?.radianceUrl ?? ""} />
    </Show>
  );
}

function Form(props: { open: boolean; url: string }) {
  const setting = useAppSettings();
  const save = useConnectRadiance();
  const [url, setUrl] = createSignal<string>();
  const value = () =>
    url() ??
    (props.url || String(setting.data?.find((s) => s.key === "radiance.url")?.value ?? ""));
  const form = createUniqueId();
  return (
    <Modal
      required
      open={props.open}
      onOpenChange={() => {}}
      title="Connect to Radiance"
      size="lg"
      footer={
        <DialogFooter>
          <Button type="submit" form={form} disabled={!value().trim() || save.isPending}>
            Connect
          </Button>
        </DialogFooter>
      }
    >
      <form
        id={form}
        class="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(value().trim());
        }}
      >
        <p class="text-sm">
          Studio makes images, videos and text with Radiance. Where does it run?
        </p>
        <TextField
          label="Radiance Address"
          hideLabel
          autofocus={desktop()}
          value={value()}
          onChange={setUrl}
          error={save.error?.message}
        />
      </form>
    </Modal>
  );
}
