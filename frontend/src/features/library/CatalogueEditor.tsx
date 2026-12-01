import {
  Alert,
  Button,
  Checkbox,
  FocusTrap,
  Modal,
  MultiSelect,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  TagsInput,
  Text,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { loraRoles, loraTypes } from "../../../../shared/profiles";
import { titleCase } from "../../../../shared/titles";
import { api, post } from "../../api";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { compareNames } from "../../ui/DataTable";
import { TextBox } from "../../ui/TextBox";
import { usePhone } from "../../ui/usePhone";
import { useReturnFocus } from "../../ui/useReturnFocus";
import { modelsQuery } from "../generation/GenerationProvider";
import { loraInfoQuery } from "../generation/LoraPicker";
import { modelFamilyLabel } from "../generation/modelFamily";
import { type LibraryItem, libraryItemCategory } from "./LibraryCatalogueTable";
import { catalogueQuery } from "./queries";
interface CatalogueItem extends LibraryItem {
  baseModel?: string;
  role?: string;
  tags?: string[];
  uncensored?: boolean;
  hidden?: boolean;
  guidance?: string;
  strength?: { default?: number; min?: number; max?: number; step?: number };
}
function CatalogueForm({
  item,
  families,
  close,
}: {
  item: CatalogueItem;
  families: string[];
  close: () => void;
}) {
  const client = useQueryClient();
  const lora = libraryItemCategory(item) === "loras";
  const form = useForm({
    initialValues: {
      title: item.title || "",
      baseModel: item.baseModel || "",
      families: item.families || [],
      modelType: item.modelType || "",
      type: item.type || "",
      role: item.role || "",
      hidden: item.hidden === true,
      triggers: item.triggers || [],
      tags: item.tags || [],
      description: item.description || "",
      note: item.note || "",
      guidance: item.guidance || "",
      uncensored:
        item.uncensored === true ? "uncensored" : item.uncensored === false ? "general" : "unknown",
      default: item.strength?.default ?? ("" as number | string),
      min: item.strength?.min ?? ("" as number | string),
      max: item.strength?.max ?? ("" as number | string),
      step: item.strength?.step ?? ("" as number | string),
    },
  });
  const refresh = () => {
    for (const queryKey of [catalogueQuery.queryKey, loraInfoQuery.queryKey, modelsQuery.queryKey])
      void client.invalidateQueries({ queryKey });
    close();
  };
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () => {
      const patch: Record<string, unknown> = {};
      for (const key of [
        "title",
        "baseModel",
        "families",
        "modelType",
        "type",
        "role",
        "hidden",
        "triggers",
        "tags",
        "description",
        "note",
        "guidance",
        "uncensored",
      ] as const) {
        if (!form.isDirty(key)) continue;
        const value = form.values[key];
        patch[key] =
          key === "hidden"
            ? value || null
            : key === "uncensored"
              ? value === "unknown"
                ? null
                : value === "uncensored"
              : value === ""
                ? null
                : value;
      }
      if (["default", "min", "max", "step"].some((key) => form.isDirty(key)))
        patch.strength = {
          ...item.strength,
          ...Object.fromEntries(
            ["default", "min", "max", "step"].map((key) => [
              key,
              form.values[key as "default"] === "" ? null : form.values[key as "default"],
            ]),
          ),
        };
      return api("/api/library/catalogue", {
        method: "PATCH",
        body: JSON.stringify({ key: item.key, patch }),
      });
    },
    onSuccess: refresh,
  });
  const undo = useMutation({
    meta: { inlineError: true },
    mutationFn: () => post("/api/library/catalogue/undo", { key: item.key }),
    onSuccess: refresh,
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Stack>
        <Text size="xs" c="dimmed">
          {item.key}
        </Text>
        <TextInput label="Title" {...form.getInputProps("title")} />
        <TextInput label="Base Model" {...form.getInputProps("baseModel")} />
        <MultiSelect
          label="Families"
          description="The family identifiers your models declare."
          data={[...new Set([...families, ...form.values.families])]
            .map((family) => ({
              value: family,
              label: `${modelFamilyLabel(family)} (${family})`,
            }))
            .sort((a, b) => compareNames(a.label, b.label))}
          searchable
          {...form.getInputProps("families")}
        />
        <Select
          label={lora ? "LoRA Type" : "Model Type"}
          clearable
          placeholder={lora ? "Unclassified" : "Inherit Source Classification"}
          data={
            lora
              ? [...loraTypes].sort(compareNames).map((value) => ({
                  value,
                  label: titleCase(value),
                }))
              : [
                  { value: "finetune", label: "Fine-Tune" },
                  { value: "original", label: "Original" },
                ]
          }
          value={form.values[lora ? "type" : "modelType"] || null}
          onChange={(value) => form.setFieldValue(lora ? "type" : "modelType", value || "")}
        />
        {lora && (
          <>
            <Select
              label="Runtime Role"
              clearable
              data={[...loraRoles].sort(compareNames).map((value) => ({
                value,
                label: titleCase(value),
              }))}
              value={form.values.role || null}
              onChange={(value) => form.setFieldValue("role", value || "")}
            />
            <Checkbox
              label="Hidden"
              description="Left out of LoRA pickers, chats and Dream; stacks that have it still run it."
              {...form.getInputProps("hidden", { type: "checkbox" })}
            />
            <TagsInput label="Trigger Words" {...form.getInputProps("triggers")} />
            <Text size="sm" c="dimmed">
              Minimum and Maximum bound every strength control; Studio refuses strengths outside
              them.
            </Text>
            <SimpleGrid cols={2}>
              {(["default", "min", "max", "step"] as const).map((key) => (
                <NumberInput
                  key={key}
                  label={
                    key === "default"
                      ? "Default Strength"
                      : key === "min"
                        ? "Minimum"
                        : key === "max"
                          ? "Maximum"
                          : "Step"
                  }
                  clampBehavior="none"
                  {...form.getInputProps(key)}
                />
              ))}
            </SimpleGrid>
          </>
        )}
        <Select
          label="Content Classification"
          data={[
            { value: "unknown", label: "Inherit Source Classification" },
            { value: "general", label: "General" },
            { value: "uncensored", label: "Uncensored" },
          ]}
          allowDeselect={false}
          {...form.getInputProps("uncensored")}
        />
        <TagsInput label="Tags" {...form.getInputProps("tags")} />
        {(["description", "note", "guidance"] as const).map((key) => (
          <TextBox
            key={key}
            label={titleCase(key)}
            autosize
            minRows={2}
            {...form.getInputProps(key)}
            value={form.values[key]}
          />
        ))}
        {save.error && <Alert color="red">{save.error.message}</Alert>}
        {undo.error && <Alert color="red">{undo.error.message}</Alert>}
        <DialogFooter
          onCancel={close}
          pending={save.isPending}
          secondary={[
            {
              label: "Undo Last Change",
              disabled: form.isDirty(),
              loading: undo.isPending,
              onClick: () => undo.mutate(),
            },
          ]}
        >
          <Button
            type="submit"
            disabled={!form.isDirty() || undo.isPending}
            loading={save.isPending}
          >
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}
/** Edits one catalogue entry; families offer the canonical identifiers already in use. */
export function CatalogueEditor({
  item,
  families,
  close,
}: {
  item: LibraryItem;
  families: string[];
  close: () => void;
}) {
  const phone = usePhone();
  useReturnFocus();
  return (
    <Modal
      opened
      onClose={close}
      title={`Edit ${item.title || item.name || item.file || item.key}`}
      fullScreen={phone}
    >
      <FocusTrap.InitialFocus />
      <CatalogueForm item={item} families={families} close={close} />
    </Modal>
  );
}
