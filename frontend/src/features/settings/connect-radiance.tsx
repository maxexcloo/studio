import { createSignal, Show } from "solid-js";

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
  return (
    <Show when={deployment.isSuccess && deployment.data.connectRadiance}>
      <Form url={deployment.data!.radianceUrl} />
    </Show>
  );
}

function Form(props: { url: string }) {
  const setting = useAppSettings();
  const save = useConnectRadiance();
  const [url, setUrl] = createSignal<string>();
  const value = () =>
    url() ??
    (props.url || String(setting.data?.find((s) => s.key === "radiance.url")?.value ?? ""));
  return (
    <Modal required open onOpenChange={() => {}} title="Connect to Radiance" size="lg">
      <form
        class="space-y-4 px-6 pb-5"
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
          autofocus
          value={value()}
          onChange={setUrl}
          error={save.error?.message}
          class="[&_input]:text-base md:[&_input]:text-sm"
        />
        <DialogFooter>
          <Button type="submit" disabled={!value().trim() || save.isPending}>
            Connect
          </Button>
        </DialogFooter>
      </form>
    </Modal>
  );
}
