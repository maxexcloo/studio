import { Anchor, type AnchorProps, Group, Text } from "@mantine/core";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { StoreMedia } from "studio-web/types";

import { iconSizes } from "../../theme";
import { type ThreadLink, useOriginThread } from "./useOriginThread";

type Item = Pick<StoreMedia, "origin" | "originDetail" | "originRef">;

/** A link to an origin's thread: a Studio page, or the outside page in a new tab. */
export function ThreadAnchor({
  link,
  children,
  ...props
}: AnchorProps & { link: ThreadLink; children: ReactNode; title?: string }) {
  return link.to ? (
    <Anchor component={Link} to={link.to} {...props}>
      {children}
    </Anchor>
  ) : (
    <Anchor href={link.href} target="_blank" rel="noreferrer" {...props}>
      {children}
    </Anchor>
  );
}

function OriginName({ thread }: { thread: ReturnType<typeof useOriginThread> }) {
  return (
    <Group component="span" display="inline-flex" gap="2xs" wrap="nowrap" align="center" maw="100%">
      <thread.icon size={iconSizes.xs} style={{ flexShrink: 0 }} aria-hidden />
      <Text component="span" inherit truncate>
        {thread.label}
      </Text>
    </Group>
  );
}

/** The viewer header's origin, leading its second line, linking to its thread where it has one. */
export function OriginChip({ item }: { item: Item }) {
  const thread = useOriginThread(item);
  return thread.link ? (
    <ThreadAnchor
      link={thread.link}
      inherit
      c="inherit"
      underline="always"
      title={thread.link.label}
    >
      <OriginName thread={thread} />
    </ThreadAnchor>
  ) : (
    <OriginName thread={thread} />
  );
}

/** Details › Origin's first row: the origin and thread, then Continue in Chat, Open Post and the like. */
export function OriginRow({ item }: { item: Item }) {
  const thread = useOriginThread(item);
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs">
      <Text size="sm" miw={0} component="div">
        <OriginName thread={thread} />
      </Text>
      {thread.link && (
        <ThreadAnchor link={thread.link} size="sm" style={{ flexShrink: 0 }}>
          {item.origin === "chat" ? "Continue in Chat" : thread.link.label}
        </ThreadAnchor>
      )}
    </Group>
  );
}
