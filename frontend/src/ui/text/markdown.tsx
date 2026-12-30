import { Dynamic } from "@solidjs/web";
import type Katex from "katex";
import type { Token, Tokens } from "marked";
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  Show,
  Switch,
  useContext,
} from "solid-js";

import { TextLink } from "../buttons/text-link";
import { Checkbox } from "../fields/checkbox";
import { Code } from "./markdown-code";
import { openFence, tailLexer } from "./markdown-lex";

const style = [
  "space-y-3 text-base leading-relaxed md:text-sm [overflow-wrap:anywhere]",
  "[&_ul]:list-disc [&_ol]:list-decimal [&_ul,&_ol]:space-y-1 [&_ul,&_ol]:pl-5 [&_strong]:font-semibold",
  "[&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted",
  "[&_:not(pre)>code]:rounded-xs [&_:not(pre)>code]:bg-default [&_:not(pre)>code]:px-1",
  "[&_table]:w-full [&_table]:text-sm [&_th,&_td]:border-b [&_th,&_td]:border-separator [&_th,&_td]:px-3 [&_th,&_td]:py-1.5 [&_th]:text-left [&_th]:font-medium",
].join(" ");

/** Whether the words are still arriving, so code and formulas not yet whole wait to be drawn. */
const Streaming = createContext<() => boolean>(() => false);

/**
 * A reply's markdown as elements, never HTML: raw HTML shows as text and only web links are
 * followed. While `streaming`, a code block is highlighted once it closes and a formula drawn once
 * it stops changing.
 */
export function Markdown(props: { text: string; streaming?: boolean }) {
  const lex = tailLexer();
  const streaming = createMemo(() => !!props.streaming);
  return (
    <Streaming value={streaming}>
      <div class={`select-text ${style}`}>
        <Blocks tokens={lex(props.text)} />
      </div>
    </Streaming>
  );
}

// Each delta re-lexes the reply's tail into new tokens, so the lists below go by place: an unchanged
// block keeps its elements and only the growing one updates.
const Blocks = (props: { tokens: Token[] }) => (
  <For each={props.tokens} keyed={false}>
    {(t) => <Block token={t()} />}
  </For>
);

function Block(props: { token: Token }) {
  const t = () => props.token;
  const streaming = useContext(Streaming);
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
        <Code
          text={(t() as Tokens.Code).text}
          lang={(t() as Tokens.Code).lang}
          growing={streaming() && openFence(t().raw)}
        />
      </Match>
      <Match when={t().type === "mathBlock"}>
        <Maths text={(t() as Tokens.Generic).text} display />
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
  // A reply of just "56." parses as an empty numbered item; it reads as the number it is.
  return (
    <Show
      when={props.list.items.some((i) => i.text.trim())}
      fallback={<p>{props.list.raw.trim()}</p>}
    >
      <Show when={props.list.ordered} fallback={<ul>{items()}</ul>}>
        <ol start={Number(props.list.start) || 1}>{items()}</ol>
      </Show>
    </Show>
  );
}

function Table(props: { table: Tokens.Table }) {
  return (
    <div class="overflow-x-auto">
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
          <Match when={t().type === "math"}>
            <Maths text={(t() as Tokens.Generic).text} display={(t() as Tokens.Generic).display} />
          </Match>
          <Match when={t().type === "br"}>
            <br />
          </Match>
          <Match when={t().type === "link"}>
            <Show
              when={web((t() as Tokens.Link).href)}
              fallback={<Inline tokens={(t() as Tokens.Link).tokens} />}
            >
              <TextLink href={(t() as Tokens.Link).href} target="_blank" rel="noreferrer">
                <Inline tokens={(t() as Tokens.Link).tokens} />
              </TextLink>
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
                  <TextLink href={(t() as Tokens.Image).href} target="_blank" rel="noreferrer">
                    {(t() as Tokens.Image).text || (t() as Tokens.Image).href}
                  </TextLink>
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

// Loaded once, on the first formula; every formula renders once it has.
const [katex, setKatex] = createSignal<typeof Katex>();
let loading: Promise<void> | undefined;
const load = () =>
  (loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([m]) => void setKatex(() => m.default),
  ));

/** How long a formula in a reply still arriving stays the same before it is drawn, in milliseconds. */
const STEADY = 250;

/**
 * A formula, shown as its TeX until KaTeX has loaded and, in a reply still arriving, until it has
 * held still a moment; a displayed one scrolls sideways when wide.
 */
export function Maths(props: { text: string; display?: boolean }) {
  void load();
  let el!: HTMLElement;
  const streaming = useContext(Streaming);
  // Each word that arrives lexes the paragraph again, giving its formulas the text they had.
  const text = createMemo(() => props.text);
  const display = createMemo(() => !!props.display);
  let drawn: string | undefined;
  createEffect(
    () => [katex(), text(), display(), streaming()] as const,
    ([k, tex, displayMode, waits]) => {
      const key = `${displayMode} ${tex}`;
      if (drawn === key) return;
      const draw = () => {
        drawn = key;
        k!.render(tex, el, { displayMode, throwOnError: false });
      };
      if (k && !waits) return draw();
      drawn = undefined;
      el.textContent = tex;
      if (!k) return;
      const timer = setTimeout(draw, STEADY);
      return () => clearTimeout(timer);
    },
  );
  return (
    <Dynamic
      component={props.display ? "div" : "span"}
      ref={(e: HTMLElement) => (el = e)}
      class={props.display ? "overflow-x-auto overflow-y-hidden" : undefined}
    />
  );
}
