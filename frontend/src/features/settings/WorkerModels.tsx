import { Badge } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { queries } from "studio-web";
import type { JSONValue } from "studio-web/types";

import { DataTable } from "../../ui/DataTable";
import { SectionToolbar } from "../../ui/SectionToolbar";
import { SettingGroup } from "../../ui/SettingRows";
import { TableRecord } from "../../ui/TableRecord";
import { useListFilters } from "../../ui/useListFilters";
import { object, useModelName } from "../generation/composer/models";

/** Radiance's model states; a parked model was stopped on purpose, so it reads Stopped. */
const states: Record<string, [label: string, colour: string]> = {
  closing: ["Unloading", "gray"],
  cold: ["Loads on Use", "gray"],
  failed: ["Failed", "red"],
  loading: ["Loading", "yellow"],
  parked: ["Stopped", "gray"],
  resident: ["Ready", "green"],
};
const kinds: Record<string, string> = {
  chat: "Text",
  embedding: "Embeddings",
  image: "Images",
  video: "Videos",
};

/**
 * Settings › Workers › Models: every model Radiance serves, by kind and state. A cold model loads
 * when work first needs it; `model.loading` and job events keep the states current.
 */
export function WorkerModels() {
  const models = useQuery(queries.models());
  const modelName = useModelName();
  const rows = (models.data?.data ?? []).filter(({ card }) => !object(card).parent);
  const stateOf = (card: JSONValue) => states[String(object(card).state)] ?? ["Offline", "red"];
  const kindOf = (kind?: string) => kinds[kind ?? ""] ?? "Other";
  const { rows: shown, toolbar } = useListFilters(rows, {
    Kind: (model) => kindOf(model.capabilities.kind),
    State: (model) => stateOf(model.card)[0],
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
                flags={stateOf(model.card)[0] === "Failed" && <Badge color="red">Failing</Badge>}
                detail={model.id}
              />
            ),
          },
          {
            key: "kind",
            header: "Kind",
            sortValue: (model) => kindOf(model.capabilities.kind),
            cell: (model) => kindOf(model.capabilities.kind),
          },
          {
            key: "state",
            header: "State",
            sortValue: (model) => stateOf(model.card)[0],
            cell: (model) => {
              const [label, colour] = stateOf(model.card);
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
