import { Marked } from "marked";

import { copy } from "../../lib/clipboard";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const COPY = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="size-4" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
const DONE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="size-4" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

// Raw HTML in a reply is shown as text, never rendered.
const marked = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }) => escape(text),
    code: ({ text, lang }) =>
      `<div data-code class="overflow-hidden rounded-md border border-border bg-surface"><div class="flex items-center justify-between pl-3 text-xs text-muted"><span>${escape(lang ?? "")}</span><button type="button" data-copy aria-label="Copy Code" class="grid size-9 place-items-center rounded-md hover:text-foreground">${COPY}</button></div><pre class="overflow-x-auto px-3 pb-3 text-sm"><code>${escape(text)}</code></pre></div>`,
    link: ({ href, text }) =>
      `<a href="${escape(href)}" target="_blank" rel="noreferrer">${text}</a>`,
  },
});

const style = [
  "space-y-3 text-base leading-relaxed md:text-sm [overflow-wrap:anywhere]",
  "[&_ul]:list-disc [&_ol]:list-decimal [&_ul,&_ol]:space-y-1 [&_ul,&_ol]:pl-5 [&_strong]:font-medium [&_a]:underline",
  "[&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted",
  "[&_:not(pre)>code]:rounded-xs [&_:not(pre)>code]:bg-default [&_:not(pre)>code]:px-1",
  "[&_table]:block [&_table]:overflow-x-auto [&_table]:text-sm [&_th,&_td]:border-b [&_th,&_td]:border-separator [&_th,&_td]:px-3 [&_th,&_td]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_th,&_td]:[overflow-wrap:normal]",
].join(" ");

/** A reply's markdown: tables, lists and code blocks with Copy. */
export function Markdown(props: { text: string }) {
  const onClick = (e: MouseEvent) => {
    const button = (e.target as Element).closest<HTMLButtonElement>("[data-copy]");
    if (!button) return;
    void copy(button.closest("[data-code]")!.querySelector("code")!.textContent ?? "");
    button.innerHTML = DONE;
    setTimeout(() => (button.innerHTML = COPY), 1500);
  };
  // eslint-disable-next-line solid/no-innerhtml -- marked's output, with raw HTML and code escaped above
  return (
    <div class={style} onClick={onClick} innerHTML={marked.parse(props.text, { async: false })} />
  );
}
