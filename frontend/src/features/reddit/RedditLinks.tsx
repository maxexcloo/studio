import { Anchor, Group } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { redditQueries } from "studio-web/reddit";

/**
 * A Reddit page in a new tab: on Studio's own Redlib, where Studio configures one, and on Reddit.
 * `path` is the page's Redlib path, which Reddit shares.
 */
export function RedditLinks({ path }: { path: string }) {
  const redlib = useQuery(redditQueries.site()).data?.redlibUrl;
  return (
    <Group gap="md">
      {redlib && (
        <Anchor href={redlib + path} target="_blank" rel="noopener noreferrer" size="sm">
          Open in Redlib
        </Anchor>
      )}
      <Anchor
        href={new URL(path, "https://www.reddit.com").href}
        target="_blank"
        rel="noopener noreferrer"
        size="sm"
      >
        Open on Reddit
      </Anchor>
    </Group>
  );
}
