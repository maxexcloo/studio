import {
  Alert,
  Box,
  Button,
  Code,
  Flex,
  Group,
  Menu,
  Modal,
  Stack,
  Tabs,
  Text,
} from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

import { promptVariable, promptVariables } from "../../../../shared/prompt-variables";
import { api } from "../../api";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { DataTable, TableRecord, compareNames } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { FilterChoices, SectionHeader, SectionToolbar } from "../../ui/SectionToolbar";
import { TextBox } from "../../ui/TextBox";
import { usePhone } from "../../ui/usePhone";
import { useReturnFocus } from "../../ui/useReturnFocus";
import { LibraryDate } from "./LibraryDate";
import { type PromptInstruction, promptInstructionsPath, promptInstructionsQuery } from "./queries";
import { VersionTitle, VersionsDialog } from "./Versions";

const animateVariables: Record<string, string> = {
  americanEnglish: "American English wording rules.",
  availableImages:
    "What to use for the opening frame: the attached image, its caption or its prompt.",
  avoidFiller: "Rules for cutting vague or repetitive wording.",
  contentRule: "Content limits for this request.",
  data: "Instructions for treating the supplied prompt, settings and taste as data.",
  maxSuggestions: "How many ideas to offer.",
  suggestionChoices: "Motion directions and variety guidance for the opening frame.",
};

const instructionPath = (id: string) => `${promptInstructionsPath}/${encodeURIComponent(id)}`;

/** An instruction's editor; `restored` opens it on a saved version's text as an unsaved change. */
function InstructionEditor({
  instruction,
  restored,
  close,
}: {
  instruction: PromptInstruction;
  restored?: string;
  close: () => void;
}) {
  const client = useQueryClient();
  const phone = usePhone();
  useReturnFocus();
  const [text, changeText] = useState(restored ?? instruction.text);
  const path = instructionPath(instruction.id);
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api<PromptInstruction>(path, {
        method: "PUT",
        body: JSON.stringify({ text, baseHash: instruction.hash }),
      }),
    onSuccess: (saved) => {
      client.setQueryData(
        promptInstructionsQuery.queryKey,
        (current) =>
          current && {
            ...current,
            instructions: current.instructions.map((entry) =>
              entry.id === saved.id ? saved : entry,
            ),
          },
      );
      void client.invalidateQueries({ queryKey: promptInstructionsQuery.queryKey });
      close();
    },
  });
  const examples = useQuery(promptInstructionsQuery).data?.examples ?? {};
  const required = promptVariables(instruction.initial);
  const present = new Set(promptVariables(text));
  const meanings = instruction.id === "suggest-motion" ? animateVariables : undefined;
  const legend = required.length > 0 && (
    <Stack gap="xs" mt="xs" component="section" aria-label="Prompt Variables">
      <Text size="sm" fw={500}>
        Prompt Variables
      </Text>
      <Text size="xs" c="dimmed">
        Keep these placeholders in double braces. Studio fills them in when it runs the instruction.
      </Text>
      <Flex
        direction={meanings ? "column" : "row"}
        wrap="wrap"
        gap="xs"
        component="ul"
        m={0}
        p={0}
        style={{ listStyle: "none" }}
      >
        {required.map((name) => (
          <Group key={name} component="li" gap="xs">
            <Code color={present.has(name) ? "blue" : "red"}>{`{{${name}}}`}</Code>
            {meanings?.[name] && (
              <Text size="xs" c="dimmed">
                {meanings[name]}
              </Text>
            )}
            {!present.has(name) && (
              <Text size="xs" c="red">
                Missing
              </Text>
            )}
          </Group>
        ))}
      </Flex>
    </Stack>
  );
  return (
    <Modal
      opened
      onClose={close}
      title={<VersionTitle title={instruction.label} version={instruction.version} />}
      size="xl"
      fullScreen={phone}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Stack>
          {save.error && <Alert color="red">{save.error.message}</Alert>}
          <Tabs defaultValue="edit">
            <Tabs.List aria-label="Instruction View">
              <Tabs.Tab value="edit">Edit</Tabs.Tab>
              <Tabs.Tab value="preview">Preview</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="edit" pt="xs">
              <TextBox
                label="Instruction"
                autosize
                minRows={5}
                maxRows={20}
                inline
                value={text}
                onChange={changeText}
              />
              {legend}
            </Tabs.Panel>
            <Tabs.Panel value="preview" pt="xs">
              <Box
                component="pre"
                aria-label="Highlighted Instruction"
                m={0}
                p="sm"
                mah="min(45vh, 30rem)"
                bg="var(--mantine-color-default)"
                fz="sm"
                style={{ whiteSpace: "pre-wrap", overflow: "auto", overflowWrap: "anywhere" }}
                tabIndex={0}
              >
                {/* Each variable reads as Studio fills it in, marked, its name on hover. */}
                {text.split(promptVariable).map((part, index) =>
                  index % 2 === 0 ? (
                    part
                  ) : required.includes(part) && Object.hasOwn(examples, part) ? (
                    <Text
                      key={index}
                      span
                      inherit
                      bg="var(--mantine-color-blue-light)"
                      title={`{{${part}}}`}
                    >
                      {examples[part]}
                    </Text>
                  ) : (
                    <Code key={index} color={required.includes(part) ? "blue" : "red"}>
                      {`{{${part}}}`}
                    </Code>
                  ),
                )}
              </Box>
              {legend}
            </Tabs.Panel>
          </Tabs>
          <DialogFooter
            pending={save.isPending}
            onCancel={close}
            leading={
              <Button
                variant="default"
                disabled={text === instruction.initial}
                onClick={() => changeText(instruction.initial)}
              >
                Use Default
              </Button>
            }
          >
            <Button
              type="submit"
              loading={save.isPending}
              disabled={!text.trim() || text === instruction.text}
            >
              Save
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </Modal>
  );
}

// Keep shared rules out of the main list, with past edits still available for review.
const workflows = new Set([
  "animate",
  "caption-gallery",
  "card-ideas",
  "character-sheet",
  "chat-admin",
  "chat-media",
  "describe-card",
  "describe-character",
  "describe-outfit",
  "describe-scene",
  "describe-upload",
  "draft-guide",
  "draft-profile",
  "dream-continue",
  "dream-motion",
  "dream-negative",
  "dream-series",
  "enrich-gallery",
  "flux3-edit",
  "flux3-text",
  "gallery-title",
  "group-issues",
  "improve-card",
  "inspect-image",
  "negative",
  "project-brief",
  "review-gallery",
  "rewrite",
  "suggest-composer",
  "suggest-draft",
  "suggest-loras",
  "suggest-motion",
  "suggest-projects",
  "suggest-viewer",
  "summarise-taste",
  "vary-result-set",
  "write-change",
]);

export function PromptInstructions({ heading }: { heading: ReactNode }) {
  const label = "Instructions";
  const list = useQuery(promptInstructionsQuery);
  const [query, setQuery] = useState("");
  const [selectedArea, setArea] = useState<string | null>(null);
  const [suggests, setSuggests] = useState<string | null>(null);
  const [edited, setEdited] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    instruction: PromptInstruction;
    restored?: string;
  } | null>(null);
  const [versions, setVersions] = useState<PromptInstruction | null>(null);
  const available = (list.data?.instructions ?? []).filter(
    ({ id, version }) => workflows.has(id) || version !== null,
  );
  const areas = [...new Set(available.map(({ area }) => area))].sort(compareNames);
  const area =
    areas.length > 1 && selectedArea && areas.includes(selectedArea) ? selectedArea : null;
  const inArea = area ? available.filter((instruction) => instruction.area === area) : available;
  // Writes is a filter and a column only where the page holds both kinds.
  const mixed = new Set(inArea.map(({ suggestions }) => Boolean(suggestions))).size > 1;
  const writes = ({ suggestions }: PromptInstruction) =>
    suggestions ? "Suggestions" : "Prompts & Text";
  const edits = new Set(inArea.map(({ isDefault }) => isDefault)).size > 1;
  const instructions = inArea
    .filter(
      (instruction) =>
        (!mixed ||
          !suggests ||
          Boolean(instruction.suggestions) === (suggests === "suggestions")) &&
        (!edits || !edited || instruction.isDefault === (edited === "default")),
    )
    .sort((a, b) => compareNames(a.label, b.label));
  const phone = usePhone();
  const withUpdated = instructions.some(({ editedAt }) => Boolean(editedAt));
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label={label}
          query={query}
          onQueryChange={setQuery}
          {...((mixed || edits || areas.length > 1) && {
            filters: (
              <>
                {edits && (
                  <FilterChoices
                    label="Version"
                    data={[
                      { value: "default", label: "Default" },
                      { value: "edited", label: "Edited" },
                    ]}
                    value={edited}
                    onChange={setEdited}
                  />
                )}
                {areas.length > 1 && (
                  <FilterChoices label="Workflow" data={areas} value={area} onChange={setArea} />
                )}
                {mixed && (
                  <FilterChoices
                    label="Writes"
                    data={[
                      { value: "prompts", label: "Prompts & Text" },
                      { value: "suggestions", label: "Suggestions" },
                    ]}
                    value={suggests}
                    onChange={setSuggests}
                  />
                )}
              </>
            ),
            filterCount:
              Number(area !== null) +
              Number(mixed && suggests !== null) +
              Number(edits && edited !== null),
            onClearFilters: () => {
              setArea(null);
              setSuggests(null);
              setEdited(null);
            },
          })}
        />
      </SectionHeader>
      {list.error ? (
        <Alert color="red">{list.error.message}</Alert>
      ) : (
        <DataTable
          label={label}
          rows={instructions}
          rowKey={({ id }) => id}
          rowName={({ label }) => label}
          loading={list.isPending && `Loading ${label}`}
          query={query}
          searchText={(instruction) => [
            instruction.label,
            instruction.area,
            instruction.usedBy,
            instruction.text,
            writes(instruction),
          ]}
          empty={`No ${label}`}
          initialSort={{ key: mixed ? "writes" : "name", descending: false }}
          columns={[
            {
              key: "name",
              header: "Name",
              main: true,
              sortValue: ({ label }) => label,
              cell: (instruction) => (
                <TableRecord
                  name={instruction.label}
                  detail={`Used by ${instruction.usedBy}`}
                  openLabel={`Edit ${instruction.label}`}
                  onOpen={() => setEditing({ instruction })}
                />
              ),
            },
            ...(areas.length > 1
              ? [
                  {
                    key: "workflow",
                    header: "Workflow",
                    sortValue: ({ area }: PromptInstruction) => area,
                    cell: ({ area }: PromptInstruction) => (
                      <Text size={phone ? "xs" : "sm"} c={phone ? "dimmed" : undefined}>
                        {area}
                      </Text>
                    ),
                  },
                ]
              : []),
            ...(mixed
              ? [
                  {
                    key: "writes",
                    header: "Writes",
                    sortValue: writes,
                    cell: (instruction: PromptInstruction) => (
                      <Text size={phone ? "xs" : "sm"} c={phone ? "dimmed" : undefined}>
                        {writes(instruction)}
                      </Text>
                    ),
                  },
                ]
              : []),
            ...(withUpdated
              ? [
                  {
                    key: "updated",
                    header: "Updated",
                    sortValue: ({ editedAt }: PromptInstruction) => editedAt,
                    cell: ({ editedAt }: PromptInstruction) => (
                      <LibraryDate phone={phone} value={editedAt} />
                    ),
                  },
                ]
              : []),
            {
              key: "version",
              header: "Version",
              sortValue: ({ version }) => version ?? 0,
              cell: ({ version, isDefault }) => (
                <Text size={phone ? "xs" : "sm"} c={isDefault || phone ? "dimmed" : undefined}>
                  {version === null ? "Default" : `v${version}${isDefault ? " · Default" : ""}`}
                </Text>
              ),
            },
          ]}
          rowActions={(instruction) => (
            <>
              <Menu.Item
                leftSection={<icons.edit size={16} />}
                onClick={() => setEditing({ instruction })}
              >
                Edit
              </Menu.Item>
              {!instruction.isDefault && (
                <Menu.Item
                  leftSection={<icons.reset size={16} />}
                  onClick={() => setEditing({ instruction, restored: instruction.initial })}
                >
                  Reset to Default…
                </Menu.Item>
              )}
              {instruction.version !== null && (
                <Menu.Item
                  leftSection={<icons.versions size={16} />}
                  onClick={() => setVersions(instruction)}
                >
                  Versions…
                </Menu.Item>
              )}
            </>
          )}
        />
      )}
      {editing && <InstructionEditor {...editing} close={() => setEditing(null)} />}
      {versions && (
        <VersionsDialog
          name={versions.label}
          path={`${instructionPath(versions.id)}/history`}
          current={versions.version}
          load={async (number) => {
            const { versions: saved } = await api<{
              versions: { version: number; text: string }[];
            }>(`${instructionPath(versions.id)}/history`);
            return saved.find(({ version }) => version === number)!.text;
          }}
          onRestore={(restored) => setEditing({ instruction: versions, restored })}
          close={() => setVersions(null)}
        />
      )}
    </Stack>
  );
}
