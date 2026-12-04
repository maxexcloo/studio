// One pattern for every list in Library and Administration: list with search and one New,
// detail with switches that apply at once, edit that saves explicitly, delete that asks first.
import { useState } from "react";

import {
  Button,
  Field,
  FormGroup,
  FormRow,
  IconButton,
  Media,
  Menu,
  Stack,
  State,
  Switch,
} from "@/kit";
import { catalogue } from "@/media/catalogue";

import { Confirm } from "./Confirm";
import { KINDS, type Rec } from "./data";
import { editActions, Frame, Page } from "./frame";
import { deleteRecord, saveRecord, useRecords } from "./store";

import styles from "./layout.module.css";

const DONE: Record<string, string> = { Approve: "Approved", "Resend Invite": "Invite sent" };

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

type RecordsProps = { list: string; open?: string };

export function Records({ list, open: initial }: RecordsProps) {
  const kind = KINDS[list] ?? { delete: "Delete", noun: "Item", plural: "Items" };
  const records = useRecords(list);
  const [open, setOpen] = useState(initial);
  const [draft, setDraft] = useState<Rec>();
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<string>();
  const record = records.find((candidate) => candidate.id === open);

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
        <Page>
          {draft.fields.map((field, index) =>
            field.edit ? (
              <Field
                autoFocus={index === 0}
                key={field.label}
                label={field.label}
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
        </Page>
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
      } else setNotice(`${action}: sample only, nothing changes in the prototype.`);
    };
    const primary = record.primary;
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
                <IconButton icon="more" label="More Actions" />
              </Menu>
            )}
          </>
        }
        back={{ label: kind.plural, onPress: () => setOpen(undefined) }}
        title={record.title}
      >
        <Page>
          {record.media !== undefined && catalogue[record.media] && (
            <div className={styles.preview}>
              <Media item={catalogue[record.media]!} />
            </div>
          )}
          {notice && (
            <State
              action={<Button onPress={() => setNotice(undefined)}>OK</Button>}
              description={notice}
              kind="paused"
              title="Prototype"
              variant="inline"
            />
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
              field.value.length > 28 ? (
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
            }}
            subject={record.title}
          />
        </Page>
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
          <IconButton
            icon="plus"
            label={`New ${kind.noun}`}
            onPress={() => setDraft(blank(records[0]))}
          />
        )
      }
      title={kind.plural}
    >
      <Page>
        {records.length === 0 ? (
          <State
            description={
              list === "inbox"
                ? "Proposals from Radiance, Dream and other people appear here."
                : `Add one with New ${kind.noun}.`
            }
            kind="empty"
            title={list === "inbox" ? "Inbox Is Clear" : `No ${kind.plural}`}
          />
        ) : (
          <Stack gap={4}>
            <Field
              label="Search"
              onChange={setQuery}
              placeholder={`Search ${kind.plural}`}
              type="search"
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
                    onPress={() => setOpen(candidate.id)}
                  />
                ))}
              </FormGroup>
            )}
          </Stack>
        )}
      </Page>
    </Frame>
  );
}
