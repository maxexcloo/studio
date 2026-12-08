import { Badge } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { queries, modelState, useModelName } from "studio-web";

import { DataTable } from "../../ui/DataTable";
import { SectionToolbar } from "../../ui/SectionToolbar";
import { SettingGroup } from "../../ui/SettingRows";
import { TableRecord } from "../../ui/TableRecord";
import { useListFilters } from "../../ui/useListFilters";

/** Settings › Workers names each kind of model Radiance serves; one not yet loaded is Other. */
const kinds: Record<string, string> = {
  chat: "Text",
  embedding: "Embeddings",
  image: "Images",
  upscale: "Upscalers",
  video: "Videos",
};

/**
 * Settings › Workers › Models: every model Radiance serves, by kind and state. A cold model loads
 * when work first needs it; `model.loading` and job events keep the states current.
 */
export function WorkerModels() {
  const models = useQuery(queries.models());
  const modelName = useModelName();
  const rows = models.data?.data ?? [];
  type Model = (typeof rows)[number];
  const kindOf = (model: Model) => kinds[model.capabilities.kind] ?? "Other";
  const stateOf = (model: Model) => modelState(model.state)[0];
  const { rows: shown, toolbar } = useListFilters(rows, {
    Kind: kindOf,
    State: stateOf,
  });
  return (
    <SettingGroup title="Models" toolbar={<SectionToolbar label="Models" {...toolbar} />}>
      <DataTable
        label="Models"
        compact
        preview
        rows={shown}
        rowKey={(model) => model.id}
        rowName={(model) => modelName(model.id)}
        loading={models.isPending && "Loading Models"}
        empty="Radiance serves no models."
        initialSort={{ key: "model", descending: false }}
        columns={[
          {
            key: "model",
            header: "Model",
            main: true,
            sortValue: (model) => modelName(model.id),
            cell: (model) => (
              <TableRecord
                name={modelName(model.id)}
                flags={stateOf(model) === "Failed" && <Badge color="red">Failing</Badge>}
                detail={model.id}
              />
            ),
          },
          {
            key: "kind",
            header: "Kind",
            sortValue: kindOf,
            cell: kindOf,
          },
          {
            key: "state",
            header: "State",
            sortValue: stateOf,
            cell: (model) => {
              const [label, , colour] = modelState(model.state);
              return (
                <Badge color={colour} miw="max-content">
                  {label}
                </Badge>
              );
            },
          },
        ]}
      />
    </SettingGroup>
  );
}
