import { Alert, Button, NumberInput, Select, Stack, Text } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import { libraryKeys } from "studio-web/library";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { TextBox } from "../../ui/TextBox";
import { useProfiles } from "../generation/composer/models";

/**
 * Test a LoRA: one image on a local image model at a chosen strength, queued like any run, so it
 * lands in the gallery. Studio-managed adapters can also be loaded into or unloaded from Radiance.
 */
export function LoraTestDialog({
  name,
  prompt,
  close,
}: {
  name: string;
  prompt: string;
  close: () => void;
}) {
  const { profiles } = useProfiles();
  const models = profiles.filter((profile) => profile.kind === "image" && !profile.cloud);
  const [model, setModel] = useState<string | null>(
    models.find(({ group }) => group === "Ready")?.id ?? models[0]?.id ?? null,
  );
  const [text, setText] = useState(prompt);
  const [weight, setWeight] = useState<number | string>(1);
  const info = useQuery({
    enabled: Boolean(model),
    queryFn: ({ signal }) =>
      api.request("GET /api/plugins/library/loras/info", {
        query: { id: name, model: model ?? "" },
        signal,
      }),
    queryKey: libraryKeys.loraInfo(name, model),
  });
  const preview = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("POST /api/plugins/library/loras/previews", {
        body: {
          id: name,
          model: model ?? "",
          prompt: text,
          weight: typeof weight === "number" ? weight : null,
        },
      }),
    onSuccess: close,
  });
  const activation = useMutation({
    meta: { inlineError: true },
    mutationFn: (load: boolean) =>
      load
        ? api.request("POST /api/plugins/library/loras/activation", { body: { id: name } })
        : api.request("DELETE /api/plugins/library/loras/activation", { body: { id: name } }),
  });
  const error = preview.error || activation.error || info.error;
  const available = info.data?.available;
  return (
    <PhoneModal opened onClose={close} title={`Test ${name}`}>
      <Stack gap="md">
        {error && <Alert color="red">{error.message}</Alert>}
        <Select
          label="Model"
          searchable
          data={models.map(({ id, name: label, status }) => ({
            value: id,
            label: `${label} · ${status}`,
          }))}
          value={model}
          onChange={setModel}
        />
        {info.data && (
          <Text size="sm" c="dimmed">
            {available
              ? "Radiance offers it for this model."
              : "Radiance doesn't offer it for this model."}
          </Text>
        )}
        <TextBox label="Prompt" autosize minRows={2} value={text} onChange={setText} />
        <NumberInput
          label="Strength"
          min={-4}
          max={4}
          step={0.05}
          decimalScale={2}
          value={weight}
          onChange={setWeight}
        />
        <DialogFooter
          pending={preview.isPending || activation.isPending}
          onCancel={close}
          secondary={
            info.data?.managed
              ? [
                  {
                    label: available ? "Unload" : "Load",
                    loading: activation.isPending,
                    onClick: () => activation.mutate(!available),
                  },
                ]
              : []
          }
        >
          <Button
            disabled={!model || !text.trim() || preview.isPending}
            onClick={() => preview.mutate()}
          >
            Test
          </Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}
