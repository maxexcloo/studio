import { Alert, Button, Select, Stack, Text } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import { libraryKeys } from "studio-web/library";
import type { JSONValue } from "studio-web/types";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { TextBox } from "../../ui/TextBox";
import { newComparison } from "../generation/composer/compare";
import { emptyDraft } from "../generation/composer/draft";
import { useProfiles } from "../generation/composer/models";
import { useStageDraft } from "../generation/openComposer";

/** Five strengths across the LoRA's suggested range ([low, high]), else around full strength. */
function sweep(range: JSONValue | undefined) {
  const [low, high] = Array.isArray(range) ? range : [];
  if (typeof low !== "number" || typeof high !== "number" || high <= low)
    return [0.25, 0.5, 0.75, 1, 1.25];
  return [0, 1, 2, 3, 4].map((step) => Math.round((low + ((high - low) * step) / 4) * 100) / 100);
}

/**
 * Test a LoRA: stages a comparison of its strengths, and a run without it, on a local image model
 * in the composer. Studio-managed adapters can also be loaded into or unloaded from Radiance.
 */
export function LoraTestDialog({
  name,
  prompt,
  range,
  close,
}: {
  name: string;
  prompt: string;
  /** The LoRA's suggested strength range, [low, high]. */
  range?: JSONValue;
  close: () => void;
}) {
  const stage = useStageDraft();
  const { profiles } = useProfiles();
  const models = profiles.filter((profile) => profile.kind === "image" && !profile.cloud);
  const [model, setModel] = useState<string | null>(
    models.find(({ group }) => group === "Ready")?.id ?? models[0]?.id ?? null,
  );
  const [text, setText] = useState(prompt);
  const info = useQuery({
    enabled: Boolean(model),
    queryFn: ({ signal }) =>
      api.request("GET /api/plugins/library/loras/info", {
        query: { id: name, model: model ?? "" },
        signal,
      }),
    queryKey: libraryKeys.loraInfo(name, model),
  });
  const activation = useMutation({
    meta: { inlineError: true },
    mutationFn: (load: boolean) =>
      load
        ? api.request("POST /api/plugins/library/loras/activation", { body: { id: name } })
        : api.request("DELETE /api/plugins/library/loras/activation", { body: { id: name } }),
  });
  const error = activation.error || info.error;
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
        <DialogFooter
          pending={activation.isPending}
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
            disabled={!model || !text.trim()}
            onClick={() => {
              close();
              stage({
                ...emptyDraft("image"),
                model: model ?? "",
                prompt: text,
                compare: { ...newComparison("lora"), loras: [{ name, strengths: sweep(range) }] },
              });
            }}
          >
            Compare
          </Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}
