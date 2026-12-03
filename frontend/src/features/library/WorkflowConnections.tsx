import { Alert, Button, Select, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";

import { guidingRoles, slotMedia } from "../../../../shared/profiles";
import { post } from "../../api";
import { DataTable } from "../../ui/DataTable";
import { LoadingState } from "../../ui/LoadingState";

/** A reference slot's roles: where it goes, then what it guides. */
const roleOptions = [
  { value: "start", label: "Start" },
  { value: "end", label: "End" },
  { value: "reference", label: "Reference" },
  ...Object.entries(guidingRoles)
    .sort(([, left], [, right]) => left.localeCompare(right))
    .map(([value, label]) => ({ value, label })),
];

interface WorkflowNode {
  id: string;
  classType: string;
  title?: string;
  inputs: string[];
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
interface Connection {
  key: string;
  label: string;
  /** Names the row's node and input selectors. */
  field: string;
  detail?: string;
  mapping: unknown;
  readOnly?: boolean;
  onChange: (mapping: Record<string, unknown>) => void;
  /** A reference slot's role; unset reads as a plain reference. */
  role?: { value: string | null; onChange: (role: string | null) => void };
}

/** One control or reference per row, choosing the workflow node and input it feeds. */
function ConnectionTable({
  label,
  heading,
  rows,
  nodes,
  disabled,
  empty,
}: {
  label: string;
  heading: string;
  rows: Connection[];
  nodes: WorkflowNode[];
  disabled: boolean;
  empty: string;
}) {
  const nodeOf = (mapping: Record<string, unknown>) =>
    mapping.node == null || mapping.node === "" ? null : String(mapping.node);
  const inputOf = (mapping: Record<string, unknown>) =>
    mapping.input == null || mapping.input === "" ? null : String(mapping.input);
  const nodeOptions = (mapping: Record<string, unknown>) => {
    const node = nodeOf(mapping);
    const options = nodes.map((entry) => ({
      value: entry.id,
      label: `${entry.title || entry.classType} #${entry.id}`,
    }));
    if (node && !nodes.some((entry) => entry.id === node))
      options.push({ value: node, label: disabled ? node : `${node} · Missing Node` });
    return options;
  };
  const selectedNode = (mapping: Record<string, unknown>) =>
    nodes.find((entry) => entry.id === nodeOf(mapping));
  const inputOptions = (mapping: Record<string, unknown>) => {
    const input = inputOf(mapping);
    const inputs = selectedNode(mapping)?.inputs || [];
    const options = inputs.map((value) => ({ value, label: value }));
    if (input && !inputs.includes(input))
      options.push({ value: input, label: disabled ? input : `${input} · Missing Input` });
    return options;
  };
  return (
    <DataTable
      label={label}
      rows={rows}
      rowKey={(row) => row.key}
      rowName={(row) => row.label}
      empty={empty}
      compact
      minWidth={580}
      columns={[
        {
          key: "connection",
          header: heading,
          cell: (row) => (
            <>
              <Text size="sm">{row.label}</Text>
              {row.detail && (
                <Text size="xs" c="dimmed">
                  {row.detail}
                </Text>
              )}
            </>
          ),
        },
        ...(rows.some((row) => row.role)
          ? [
              {
                key: "role",
                header: "Role",
                cell: ({ field, role }: Connection) =>
                  role && (
                    <Select
                      aria-label={`${field} Role`}
                      placeholder="Reference"
                      clearable
                      data={roleOptions}
                      value={role.value}
                      disabled={disabled}
                      onChange={role.onChange}
                    />
                  ),
              },
            ]
          : []),
        {
          key: "node",
          header: "Node",
          cell: ({ field, mapping, readOnly, onChange }) =>
            record(mapping) ? (
              <Select
                aria-label={`${field} Node`}
                placeholder="Choose Node"
                searchable
                allowDeselect={false}
                data={nodeOptions(mapping)}
                value={nodeOf(mapping)}
                disabled={disabled || readOnly}
                onChange={(value) => {
                  if (value !== null) onChange({ ...mapping, node: value });
                }}
              />
            ) : (
              <Text size="xs" c="dimmed">
                Edit this mapping in Advanced JSON.
              </Text>
            ),
        },
        {
          key: "input",
          header: "Input",
          cell: ({ field, mapping, readOnly, onChange }) =>
            record(mapping) && (
              <Select
                aria-label={`${field} Input`}
                placeholder="Choose Input"
                searchable
                allowDeselect={false}
                data={inputOptions(mapping)}
                value={inputOf(mapping)}
                disabled={disabled || readOnly || !selectedNode(mapping)}
                onChange={(value) => {
                  if (value !== null) onChange({ ...mapping, input: value });
                }}
              />
            ),
        },
      ]}
    />
  );
}

export function WorkflowConnections({
  id,
  backend = "",
  raw,
  metadata,
  onChange,
}: {
  id: string;
  /** A combined profile's backend, whose graph `raw` holds. */
  backend?: string;
  raw: Record<string, unknown>;
  metadata: Record<string, unknown>;
  onChange: (field: "controls" | "mediaInputs", value: unknown) => void;
}) {
  // This tab mounts anew after Advanced JSON editing; metadata-only changes keep the graph's choices.
  const preview = useQuery({
    queryKey: ["workflow-connections", id, backend],
    queryFn: async () =>
      (
        await post<{ preview: { detected: { nodes: WorkflowNode[] } } }>(
          "/api/workflows/import/preview",
          { workflow: raw, filename: `${id}.json` },
        )
      ).preview.detected.nodes,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const nodes = preview.data || [];
  const controls = record(metadata.controls) ? metadata.controls : {};
  const mediaInputs = Array.isArray(metadata.mediaInputs) ? metadata.mediaInputs : [];
  const disabled = preview.isPending || preview.isError;
  return (
    <Stack gap="md">
      <Text size="sm" c="dimmed">
        Connect the model's controls and reference inputs to workflow nodes. Other inputs keep their
        saved values.
      </Text>
      {preview.isPending && <LoadingState label="Reading Workflow Connections" />}
      {preview.error && (
        <Alert color="red" title="Couldn't Read Workflow Connections">
          <Stack gap="xs">
            <Text size="sm">{preview.error.message}</Text>
            <Button variant="default" size="compact-sm" onClick={() => void preview.refetch()}>
              Retry
            </Button>
          </Stack>
        </Alert>
      )}
      <ConnectionTable
        label="Control Connections"
        heading="Control"
        nodes={nodes}
        disabled={disabled}
        empty="No control mappings."
        rows={Object.entries(controls).map(([key, mapping]) => {
          const legacy = key === "startImage" && mediaInputs.length > 0;
          return {
            key,
            label: key,
            field: `Control ${key}`,
            detail: legacy ? "Reference inputs below take precedence." : undefined,
            mapping,
            readOnly: legacy,
            onChange: (next) => onChange("controls", { ...controls, [key]: next }),
          };
        })}
      />
      {!!mediaInputs.length && (
        <ConnectionTable
          label="Reference Connections"
          heading="Reference"
          nodes={nodes}
          disabled={disabled}
          empty="No reference inputs."
          rows={mediaInputs.flatMap((slot, index) => {
            // Video and audio slots reach Radiance as files of their own, without a graph input.
            if (record(slot) && slotMedia(slot) !== "image") return [];
            const label = record(slot)
              ? String(slot.label || slot.id || `Reference ${index + 1}`)
              : `Reference ${index + 1}`;
            const field = `Reference ${record(slot) ? String(slot.id || index + 1) : index + 1}`;
            const update = (patch: Record<string, unknown>) =>
              onChange(
                "mediaInputs",
                mediaInputs.map((entry, entryIndex) =>
                  entryIndex === index ? { ...slot, ...patch } : entry,
                ),
              );
            const role = record(slot) && typeof slot.role === "string" ? slot.role : null;
            const rows: Connection[] = [
              {
                key: `${index}`,
                label,
                field,
                detail: record(slot) ? String(slot.id || "") : undefined,
                mapping: record(slot) ? slot.control : undefined,
                onChange: (control) => update({ control }),
                role: record(slot)
                  ? {
                      value: role,
                      // Only a guiding role takes a strength.
                      onChange: (next) =>
                        update({
                          role: next ?? undefined,
                          ...(next && Object.hasOwn(guidingRoles, next)
                            ? {}
                            : { strength: undefined }),
                        }),
                    }
                  : undefined,
              },
            ];
            // A guiding slot's strength: the input that sets how strongly it guides, if the graph has one.
            if (role && Object.hasOwn(guidingRoles, role))
              rows.push({
                key: `${index}-strength`,
                label: `${label} Strength`,
                field: `${field} Strength`,
                detail: "Optional. Lets people set how strongly it guides.",
                mapping: record(slot) && record(slot.strength) ? slot.strength : {},
                onChange: (strength) => update({ strength }),
              });
            return rows;
          })}
        />
      )}
    </Stack>
  );
}
