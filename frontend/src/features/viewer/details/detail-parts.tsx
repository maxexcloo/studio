import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import { follow } from "../../../lib/history/link";
import { collate } from "../../../lib/lists/sort";
import { NameOrId } from "../../../ui/marks/stored-id";
import { CopyButton } from "../../../ui/notices/copy-button";
import { DetailSection as Section } from "../../../ui/rows/detail-section";
import { DetailLink, RecordLink, Row } from "../../../ui/rows/row";
import { LongText } from "../../../ui/text/long-text";

// The parts of an item's Details, shared by the gallery's viewer and Browse's, so both read alike.

/** Where a detail's value leads: its address for a new tab, and what a click does here. */
export type FactLink = { href: string; open: () => void; title?: string };
/** A labelled value; one marked stored holds an ID nothing names any more. `record` is the address of what it names in Library. */
export type Fact = [
  label: string,
  value: string | undefined,
  how?: "stored" | FactLink,
  record?: string,
];

/** The facts with a value, A–Z by label, as the owner asked, unless `keep` holds their order. */
const shown = (list: Fact[], keep = false) => {
  const out = list.filter(([, v]) => v);
  return keep ? out : out.sort(([a], [b]) => collate(a, b));
};

/** A titled section of dense rows, with Copy giving one "Label: value" line each; none without a value. */
export function FactSection(props: {
  title: string;
  rows: Fact[];
  /** Keeps the rows' order, as Timing's is the order things happened. */
  keep?: boolean;
  collapsible?: boolean;
  defaultOpen?: boolean;
  summary?: string;
  children?: JSX.Element;
}) {
  const rows = () => shown(props.rows, props.keep);
  const text = () =>
    rows()
      .map(([label, v]) => `${label}: ${v}`)
      .join("\n");
  return (
    <Show when={rows().length}>
      <Section
        title={props.title}
        collapsible={props.collapsible}
        defaultOpen={props.defaultOpen}
        summary={props.summary}
        copy={{ text: text(), label: `Copy ${props.title}` }}
      >
        <div class="divide-y divide-separator/40">
          <For each={rows()} keyed={([label, v]) => `${label} ${v}`}>
            {(row) => (
              <Row
                dense
                wrap={row()[0] === "File Name" || !!row()[3]}
                label={row()[0]}
                class="tabular-nums"
              >
                <span class={row()[3] ? "flex items-center justify-end gap-1" : "contents"}>
                  <span class={row()[3] ? "min-w-0 truncate" : "contents"}>
                    <Show
                      when={row()[2] === "stored" ? undefined : (row()[2] as FactLink | undefined)}
                      fallback={row()[2] === "stored" ? <NameOrId id={row()[1]!} /> : row()[1]}
                    >
                      {(link) => (
                        <DetailLink
                          href={link().href}
                          title={link().title}
                          onClick={(e: MouseEvent) => follow(e, link().open)}
                        >
                          {row()[1]}
                        </DetailLink>
                      )}
                    </Show>
                  </span>
                  <Show when={row()[3]}>{(record) => <RecordLink href={record()} />}</Show>
                </span>
              </Row>
            )}
          </For>
        </div>
        {props.children}
      </Section>
    </Show>
  );
}

/** What the file is, folding to its size, length and type. */
export function FileSection(props: { rows: Fact[] }) {
  const summary = () =>
    ["Dimensions", "File Size", "Length", "Type"]
      .map((label) => props.rows.find(([l]) => l === label)?.[1])
      .filter(Boolean)
      .join(" · ");
  return <FactSection collapsible summary={summary()} title="File" rows={props.rows} />;
}

/** The heading part: the title whole, beside its own actions and Copy, then what is said of it. */
export function TitleSection(props: {
  title?: string;
  /** Actions before Copy, such as the gallery's Title & Notes. */
  actions?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <section class="pb-1">
      {/* A phone's bar cuts a long title short, so Details holds it whole. */}
      <div class="flex min-h-10 items-start gap-1.5">
        <p class="mt-2 min-w-0 flex-1 text-base font-semibold wrap-break-word" title={props.title}>
          {props.title}
        </p>
        {props.actions}
        <Show when={props.title}>
          <CopyButton
            text={props.title!}
            label="Copy Title"
            class="mt-0.5 -mr-2 opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 md:mt-1"
          />
        </Show>
      </div>
      {props.children}
    </section>
  );
}

/** The prompt, with its negative under it, each with its own Copy. */
export function PromptSection(props: { prompt: string; negative?: string; of: unknown }) {
  return (
    <Section title="Prompt" copy={{ text: props.prompt, label: "Copy Prompt" }}>
      <LongText of={props.of}>{props.prompt}</LongText>
      <Show when={props.negative}>
        {(negative) => (
          <div class="mt-2.5 flex items-start justify-between gap-2 border-t border-separator/40 pt-2">
            <LongText of={props.of} class="text-muted">
              <span class="text-foreground">Negative: </span>
              {negative()}
            </LongText>
            <CopyButton
              text={negative()}
              label="Copy Negative Prompt"
              class="-my-1 -mr-2 opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
            />
          </div>
        )}
      </Show>
    </Section>
  );
}
