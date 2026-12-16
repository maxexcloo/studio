import { Dynamic } from "@solidjs/web";
import { Check, Copy } from "lucide";
import { type Token, type Tokens, lexer } from "marked";
import { createSignal, For, Match, Show, Switch } from "solid-js";

import { copy } from "../../lib/clipboard";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Icon } from "../../ui/icon";

const style = [
  "space-y-3 text-base leading-relaxed md:text-sm [overflow-wrap:anywhere]",
  "[&_ul]:list-disc [&_ol]:list-decimal [&_ul,&_ol]:space-y-1 [&_ul,&_ol]:pl-5 [&_strong]:font-semibold [&_a]:underline",
  "[&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted",
  "[&_:not(pre)>code]:rounded-xs [&_:not(pre)>code]:bg-default [&_:not(pre)>code]:px-1",
  "[&_table]:w-full [&_table]:text-sm [&_th,&_td]:border-b [&_th,&_td]:border-separator [&_th,&_td]:px-3 [&_th,&_td]:py-1.5 [&_th]:text-left [&_th]:font-medium",
].join(" ");

/** A reply's markdown as elements, never HTML: raw HTML shows as text and only web links are followed. */
export function Markdown(props: { text: string }) {
  return (
    <div class={style}>
      <Blocks tokens={lexer(props.text)} />
    </div>
  );
}

// Each delta re-lexes the reply into new tokens, so the lists below go by place: an unchanged
// block keeps its elements and only the growing one updates.
const Blocks = (props: { tokens: Token[] }) => (
  <For each={props.tokens} keyed={false}>
    {(t) => <Block token={t()} />}
  </For>
);

function Block(props: { token: Token }) {
  const t = () => props.token;
  return (
    <Switch fallback={<Inline tokens={[t()]} />}>
      <Match when={t().type === "space"}>{null}</Match>
      <Match when={t().type === "paragraph" || t().type === "text"}>
        <p>
          <Inline tokens={(t() as Tokens.Paragraph).tokens ?? []} />
        </p>
      </Match>
      <Match when={t().type === "heading"}>
        {/* A reply's headings rank below the chat's own h2. */}
        <Dynamic
          component={`h${Math.min((t() as Tokens.Heading).depth + 2, 6)}`}
          class={(t() as Tokens.Heading).depth < 3 ? "text-lg font-semibold" : "font-semibold"}
        >
          <Inline tokens={(t() as Tokens.Heading).tokens} />
        </Dynamic>
      </Match>
      <Match when={t().type === "code"}>
        <Code text={(t() as Tokens.Code).text} lang={(t() as Tokens.Code).lang} />
      </Match>
      <Match when={t().type === "blockquote"}>
        <blockquote>
          <Blocks tokens={(t() as Tokens.Blockquote).tokens} />
        </blockquote>
      </Match>
      <Match when={t().type === "hr"}>
        <hr class="border-separator" />
      </Match>
      <Match when={t().type === "list"}>
        <List list={t() as Tokens.List} />
      </Match>
      <Match when={t().type === "table"}>
        <Table table={t() as Tokens.Table} />
      </Match>
    </Switch>
  );
}

function List(props: { list: Tokens.List }) {
  const items = () => (
    <For each={props.list.items} keyed={false}>
      {(item) => (
        <li>
          <Show when={item().task}>
            <Checkbox
              label={item().checked ? "Done" : "To Do"}
              hideLabel
              checked={!!item().checked}
              disabled
            />
          </Show>
          <Blocks tokens={item().tokens} />
        </li>
      )}
    </For>
  );
  return (
    <Show when={props.list.ordered} fallback={<ul>{items()}</ul>}>
      <ol start={Number(props.list.start) || 1}>{items()}</ol>
    </Show>
  );
}

function Table(props: { table: Tokens.Table }) {
  return (
    <table>
      <thead>
        <tr>
          <For each={props.table.header} keyed={false}>
            {(c) => (
              <th style={{ "text-align": c().align ?? undefined }}>
                <Inline tokens={c().tokens} />
              </th>
            )}
          </For>
        </tr>
      </thead>
      <tbody>
        <For each={props.table.rows} keyed={false}>
          {(row) => (
            <tr>
              <For each={row()} keyed={false}>
                {(c) => (
                  <td style={{ "text-align": c().align ?? undefined }}>
                    <Inline tokens={c().tokens} />
                  </td>
                )}
              </For>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  );
}

function Code(props: { text: string; lang?: string }) {
  const [copied, setCopied] = createSignal(false);
  return (
    <div class="overflow-hidden rounded-md border border-border bg-surface">
      <div class="flex items-center justify-between pl-3 text-xs text-muted">
        <span>{props.lang}</span>
        <Button
          variant="ghost"
          size="sm"
          label="Copy Code"
          onClick={() => {
            void copy(props.text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <Icon of={copied() ? Check : Copy} />
        </Button>
      </div>
      <pre class="px-3 pb-3 text-sm break-words whitespace-pre-wrap">
        <code>{props.text}</code>
      </pre>
    </div>
  );
}

const web = (href: string) => /^https?:\/\//i.test(href);
// Only Studio's own media loads in place: a web image's address could carry the chat out.
const studioMedia = (src: string) => /^\/api\/media\/\d+\//.test(src);

function Inline(props: { tokens: Token[] }) {
  return (
    <For each={props.tokens} keyed={false}>
      {(t) => (
        <Switch fallback={(t() as Tokens.Generic).raw}>
          <Match when={t().type === "text" || t().type === "escape" || t().type === "html"}>
            {(t() as Tokens.Text).text}
          </Match>
          <Match when={t().type === "strong"}>
            <strong>
              <Inline tokens={(t() as Tokens.Strong).tokens} />
            </strong>
          </Match>
          <Match when={t().type === "em"}>
            <em>
              <Inline tokens={(t() as Tokens.Em).tokens} />
            </em>
          </Match>
          <Match when={t().type === "del"}>
            <del>
              <Inline tokens={(t() as Tokens.Del).tokens} />
            </del>
          </Match>
          <Match when={t().type === "codespan"}>
            <code>{(t() as Tokens.Codespan).text}</code>
          </Match>
          <Match when={t().type === "br"}>
            <br />
          </Match>
          <Match when={t().type === "link"}>
            <Show
              when={web((t() as Tokens.Link).href)}
              fallback={<Inline tokens={(t() as Tokens.Link).tokens} />}
            >
              <a href={(t() as Tokens.Link).href} target="_blank" rel="noreferrer">
                <Inline tokens={(t() as Tokens.Link).tokens} />
              </a>
            </Show>
          </Match>
          <Match when={t().type === "image"}>
            <Show
              when={studioMedia((t() as Tokens.Image).href)}
              fallback={
                <Show
                  when={web((t() as Tokens.Image).href)}
                  fallback={(t() as Tokens.Image).href && (t() as Tokens.Image).text}
                >
                  <a href={(t() as Tokens.Image).href} target="_blank" rel="noreferrer">
                    {(t() as Tokens.Image).text || (t() as Tokens.Image).href}
                  </a>
                </Show>
              }
            >
              <img
                src={(t() as Tokens.Image).href}
                alt={(t() as Tokens.Image).text}
                loading="lazy"
                class="max-h-96 max-w-full rounded-md"
              />
            </Show>
          </Match>
        </Switch>
      )}
    </For>
  );
}
