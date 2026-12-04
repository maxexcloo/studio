import { type ComponentType, useEffect, useState } from "react";

// One pattern for every list in Library and Administration: list with search and one New,
// detail with switches that apply at once, edit that saves explicitly, delete that asks first.
import { Frame } from "@/core";
import {
  actionProps,
  Button,
  Field,
  FormGroup,
  FormRow,
  IconButton,
  Media,
  Menu,
  SearchField,
  setParams,
  Stack,
  State,
  Switch,
  toast,
  useRoute,
} from "@/kit";
import { catalogue } from "@/media/catalogue";

import { Confirm } from "./Confirm";
import type { Kind, Rec } from "./data";
import { editActions } from "./frame";
import { deleteRecord, saveRecord, useRecords } from "./store";

const DONE: Record<string, string> = { Approve: "Approved", "Resend Invite": "Invite sent" };

/** Values longer than this read and edit as paragraphs. */
const long = (value = "") => value.length > 28;

function blank(template: Rec | undefined): Rec {
  return {
    detail: "New",
    fields: (template?.fields ?? [{ edit: true, label: "Name", value: "" }]).map((field) => ({
      ...field,
      value: "",
    })),
    id: `new-${Date.now()}`,
    switches: template?.switches?.map((option) => ({ ...option, on: false })),
    title: "",
  };
}

function thumbnail({ media }: Rec) {
  const item = media === undefined ? undefined : catalogue[media];
  return item && <Media fit="cover" item={item} quality="thumb" />;
}

/** The section for one record list. Its open record lives in the URL as `?<list>=<id>`. */
export function recordList(kind: Kind, list: string): ComponentType {
  return function RecordList() {
    return <Records kind={kind} list={list} />;
  };
}

function Records({ kind, list }: { kind: Kind; list: string }) {
  const records = useRecords(list);
  const { params } = useRoute();
  const [draft, setDraft] = useState<Rec>();
  const [query, setQuery] = useState("");
  const setOpen = (id?: string) => setParams({ [list]: id });
  const record = records.find((candidate) => candidate.id === params.get(list));
  // Closing the section, however its shell does it, leaves no record in the URL.
  useEffect(() => () => setParams({ [list]: undefined }), [list]);

  if (draft) {
    const isNew = !records.some((candidate) => candidate.id === draft.id);
    const name = draft.fields[0]?.value ?? "";
    const original = records.find((candidate) => candidate.id === draft.id);
    const dirty = name.trim() !== "" && JSON.stringify(original) !== JSON.stringify(draft);
    const save = () => {
      saveRecord(list, { ...draft, title: name.trim() });
      setOpen(draft.id);
      setDraft(undefined);
    };
    return (
      <Frame
        title={isNew ? `New ${kind.noun}` : `Edit ${kind.noun}`}
        {...editActions(dirty, () => setDraft(undefined), save)}
      >
        {draft.fields.map((field, index) =>
          field.edit ? (
            <Field
              autoFocus={index === 0}
              key={field.label}
              label={field.label}
              multiline={long(records[0]?.fields[index]?.value)}
              onChange={(value) =>
                setDraft({
                  ...draft,
                  fields: draft.fields.map((each, at) =>
                    at === index ? { ...each, value } : each,
                  ),
                })
              }
              value={field.value}
            />
          ) : (
            <FormGroup key={field.label}>
              <FormRow label={field.label}>{field.value || "Set by Studio"}</FormRow>
            </FormGroup>
          ),
        )}
      </Frame>
    );
  }

  if (record) {
    const toggle = (index: number, on: boolean) =>
      saveRecord(list, {
        ...record,
        switches: record.switches?.map((option, at) => (at === index ? { ...option, on } : option)),
      });
    const act = (action: string) => {
      if (action === "Duplicate") {
        saveRecord(list, { ...record, id: `${record.id}-copy`, title: `${record.title} Copy` });
        setOpen(`${record.id}-copy`);
      } else
        toast({ description: "Sample only; nothing changes in the prototype.", title: action });
    };
    const primary = record.primary;
    const preview = thumbnail(record);
    return (
      <Frame
        actions={
          <>
            <Button onPress={() => setDraft(record)} variant="plain">
              Edit
            </Button>
            {record.actions && (
              <Menu
                actions={record.actions.map((action) => ({ id: action, label: action }))}
                onAction={act}
              >
                <IconButton {...actionProps("more")} />
              </Menu>
            )}
          </>
        }
        back={() => setOpen(undefined)}
        title={record.title}
      >
        {preview && (
          <FormGroup>
            <FormRow detail={record.detail} label={record.title} leading={preview} />
          </FormGroup>
        )}
        {primary && (
          <Button
            onPress={() => {
              if (list === "inbox") {
                deleteRecord(list, record.id);
                setOpen(undefined);
              } else
                saveRecord(list, {
                  ...record,
                  detail: DONE[primary] ?? `${primary} started`,
                  primary: undefined,
                });
            }}
            variant="primary"
            wide
          >
            {primary}
          </Button>
        )}
        <FormGroup title="Details">
          {record.fields.map((field) =>
            long(field.value) ? (
              <FormRow detail={field.value} key={field.label} label={field.label} />
            ) : (
              <FormRow key={field.label} label={field.label}>
                {field.value || "None"}
              </FormRow>
            ),
          )}
        </FormGroup>
        {record.switches && (
          <FormGroup footer="Switches apply immediately." title="Options">
            {record.switches.map((option, index) => (
              <Switch
                isSelected={option.on}
                key={option.label}
                label={option.label}
                onChange={(on) => toggle(index, on)}
              />
            ))}
          </FormGroup>
        )}
        <Confirm
          action={kind.delete}
          description={
            list === "inbox"
              ? "The proposal is dismissed."
              : "Moves to Trash for 30 days, then it is gone."
          }
          onConfirm={() => {
            deleteRecord(list, record.id);
            setOpen(undefined);
            toast({
              action: { label: "Undo", onAction: () => saveRecord(list, record) },
              title: `${kind.delete}: ${record.title}`,
            });
          }}
        />
      </Frame>
    );
  }

  const needle = query.trim().toLowerCase();
  const shown = records.filter((candidate) =>
    `${candidate.title} ${candidate.detail}`.toLowerCase().includes(needle),
  );
  return (
    <Frame
      actions={
        list === "inbox" ? undefined : (
          <IconButton {...actionProps("add")} onPress={() => setDraft(blank(records[0]))} />
        )
      }
      title={kind.plural}
    >
      {records.length === 0 ? (
        <State
          description={
            list === "inbox"
              ? "Proposals from Radiance, Dream and other people appear here."
              : "Use Add to make the first one."
          }
          kind="empty"
          title={list === "inbox" ? "Inbox Is Clear" : `No ${kind.plural}`}
        />
      ) : (
        <Stack gap={4}>
          <SearchField
            label={`Search ${kind.plural}`}
            onChange={setQuery}
            placeholder={`Search ${kind.plural}`}
            value={query}
          />
          {shown.length === 0 ? (
            <State
              description={`Nothing matches “${query.trim()}”. Clear the search to see everything.`}
              kind="empty"
              title="No Results"
              variant="inline"
            />
          ) : (
            <FormGroup>
              {shown.map((candidate) => (
                <FormRow
                  detail={candidate.detail}
                  key={candidate.id}
                  label={candidate.title}
                  leading={thumbnail(candidate)}
                  onPress={() => setOpen(candidate.id)}
                />
              ))}
            </FormGroup>
          )}
        </Stack>
      )}
    </Frame>
  );
}
