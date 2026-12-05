// Which models count as uncensored; each change applies at once.
import { useAdminState, useModelPolicy } from "@/data/admin";
import { useModels } from "@/data/library";
import { FormView } from "@/ui/Form";
import type { Field } from "@/ui/types";

/** Models only accounts with Uncensored Models may use or see. */
export default function ModelPolicy() {
  const state = useAdminState();
  const models = useModels().rows.map((row) => row.id);
  const policy = useModelPolicy();
  const restricted = state.data?.restrictedModels ?? [];
  return (
    <FormView
      sections={[
        {
          fields: [...new Set([...models, ...restricted])].map((model): Field => ({
            id: model,
            kind: "toggle",
            label: model,
            onChange: (uncensored) => policy.mutate({ model, uncensored }),
            value: restricted.includes(model),
          })),
          footer: "Uncensored models appear only to accounts whose group grants Uncensored Models.",
          id: "policy",
          title: "Uncensored",
        },
      ]}
    />
  );
}
