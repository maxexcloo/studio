import { Anchor, Button, Group, Text, Typography } from "@mantine/core";
import { Check } from "lucide-react";
import { type ComponentProps, isValidElement, memo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { iconSizes } from "../../theme";
import { useCopy } from "../../ui/clipboard";
import { icons } from "../../ui/icons";

import classes from "./ChatMarkdown.module.css";

/** A code block under a bar naming its language, with Copy. */
function CodeBlock({ children, node: _, ...props }: ComponentProps<"pre"> & { node?: unknown }) {
  const { copied, copy } = useCopy();
  const code = isValidElement<{ className?: string; children?: unknown }>(children)
    ? children.props
    : undefined;
  const language = /language-(\S+)/.exec(code?.className ?? "")?.[1];
  const text = typeof code?.children === "string" ? code.children.replace(/\n$/, "") : "";
  return (
    <div className={classes.code}>
      <Group justify="space-between" wrap="nowrap" className={classes.codeBar}>
        <Text component="span" size="xs" c="dimmed" truncate>
          {language}
        </Text>
        <Button
          variant="subtle"
          color="gray"
          size="compact-xs"
          aria-label={copied ? "Copied" : "Copy Code"}
          leftSection={copied ? <Check size={iconSizes.sm} /> : <icons.copy size={iconSizes.sm} />}
          disabled={!text}
          onClick={() => copy(text)}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </Group>
      <pre {...props}>{children}</pre>
    </div>
  );
}

const plugins = [remarkGfm];

const components: Components = {
  a: ({ href, children }) => (
    <Anchor href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </Anchor>
  ),
  // A reply's images would load from anywhere it names, so they stay links.
  img: ({ src, alt }) =>
    typeof src === "string" ? (
      <Anchor href={src} target="_blank" rel="noopener noreferrer">
        {alt || src}
      </Anchor>
    ) : null,
  pre: CodeBlock,
  table: ({ node: _, ...props }) => (
    <div className={classes.table}>
      <table {...props} />
    </div>
  ),
};

/**
 * A reply's Markdown (GitHub's flavour: tables, task lists, strikethrough), with Copy on each code
 * block. Raw HTML shows as text. Memoised on its text, so a streaming reply leaves earlier
 * messages alone.
 */
export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
  return (
    <Typography className={classes.markdown}>
      <Markdown remarkPlugins={plugins} components={components}>
        {text}
      </Markdown>
    </Typography>
  );
});
