import { Alert, Badge, Button, Group, Menu, Stack, Text, TextInput } from "@mantine/core";
import { queryOptions, useQueries, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";

import {
  type RedlibFeed,
  type RedlibStatus,
  isRedlibFeedPath,
  redlibFeedPath,
  redlibFeedSubreddits,
  redlibSubreddits,
  redlibUser,
} from "../../../../shared/redlib";
import { post } from "../../api";
import { menuWidth } from "../../theme";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { NameWithFlags } from "../../ui/NameWithFlags";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { SearchInput } from "../../ui/SearchInput";
import { SelectionBar } from "../../ui/SelectionBar";

const redlibStatusQuery = (subreddit: string) =>
  queryOptions({
    queryKey: ["redlib-status", subreddit],
    queryFn: ({ signal }) =>
      post<{ status: RedlibStatus }>("/api/gallery/import/reddit/status", { subreddit }, signal),
    // An unknown state may be a passing failure, so it can be checked again sooner.
    staleTime: ({ state }) => (state.data?.status === "unknown" ? 60_000 : 15 * 60_000),
    retry: false,
  });

function feedPath(names: string[]) {
  const path = redlibFeedPath(names);
  if (names.length && !isRedlibFeedPath(path))
    throw new Error("That's too many subreddits for one feed. Split them into another feed.");
  return path;
}

export function GalleryRedlibNewFeed({
  feeds,
  pending,
  error,
  onCreate,
  onClose,
}: {
  feeds: RedlibFeed[];
  pending: boolean;
  error?: string;
  onCreate: (feed: RedlibFeed) => void;
  onClose: () => void;
}) {
  const dialog = useId();
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const feedName = name.trim();
  const nameUsed = feeds.some((feed) => feed.name.toLowerCase() === feedName.toLowerCase());
  let path: string | undefined;
  let linkError: string | undefined;
  try {
    const names = redlibSubreddits(link);
    if (names.length) path = feedPath(names);
  } catch (failure) {
    linkError = (failure as Error).message;
  }
  return (
    <PhoneModal
      id={dialog}
      opened
      title="New Redlib Feed"
      onClose={closeWhenTop(dialog, () => !pending && onClose())}
      closeButtonProps={{ "aria-label": "Close", disabled: pending }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (path && feedName && !nameUsed && !pending)
            onCreate({ id: crypto.randomUUID(), name: feedName, path });
        }}
      >
        <Stack>
          <TextInput
            label="Name"
            value={name}
            maxLength={80}
            disabled={pending}
            required
            error={nameUsed ? "A feed already uses this name." : undefined}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <TextInput
            label="Subreddits"
            description="Names, r/ links or Redlib feed links."
            autoComplete="off"
            autoCapitalize="none"
            disabled={pending}
            required
            value={link}
            error={linkError}
            onChange={(event) => setLink(event.currentTarget.value)}
          />
          {error && <Alert color="red">{error}</Alert>}
          <DialogFooter pending={pending} onCancel={onClose}>
            <Button type="submit" disabled={!path || !feedName || nameUsed || pending}>
              Create
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </PhoneModal>
  );
}

const statusFlags: Partial<Record<RedlibStatus, [label: string, colour: string]>> = {
  banned: ["Banned", "red"],
  private: ["Private", "yellow"],
  restricted: ["Restricted", "yellow"],
  unknown: ["Unknown", "gray"],
};

/**
 * Edit Redlib Feed: the feed's name and subreddits as a draft, with availability checks and
 * selected subreddits copied or moved into other feeds; Save writes every changed feed at once.
 */
export function GalleryRedlibFeed({
  feed,
  feeds,
  pending,
  error,
  onSave,
  onClose,
}: {
  feed: RedlibFeed;
  feeds: RedlibFeed[];
  pending: boolean;
  error?: string;
  /** The edited feeds and the saved ones the edit started from, for the conflict check. */
  onSave: (next: RedlibFeed[], previous: RedlibFeed[]) => void;
  onClose: () => void;
}) {
  const dialog = useId();
  const client = useQueryClient();
  const [base] = useState(feeds);
  const [draft, setDraft] = useState(feeds);
  const [additions, setAdditions] = useState("");
  const [problem, setProblem] = useState<string>();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [checking, setChecking] = useState<{ done: number; total: number; stop?: () => void }>();
  const current = draft.find(({ id }) => id === feed.id) ?? feed;
  const subreddits = redlibFeedSubreddits(current.path);
  const others = draft.filter(({ id }) => id !== feed.id);
  const targets = others.filter(({ path }) => !redlibUser(path));
  const statuses = useQueries({
    queries: subreddits.map((name) => ({ ...redlibStatusQuery(name), enabled: false })),
  }).map((result) => result.data?.status);
  const statusOf = new Map(subreddits.map((name, index) => [name, statuses[index]]));
  const unchecked = subreddits.filter((name) => (statusOf.get(name) ?? "unknown") === "unknown");
  const banned = statuses.filter((status) => status === "banned").length;
  const nameUsed = others.some(
    ({ name }) => name.toLowerCase() === current.name.trim().toLowerCase(),
  );
  const changed = JSON.stringify(draft) !== JSON.stringify(base);

  const update = (id: string, names: string[]) => {
    try {
      const path = feedPath([...new Set(names)].sort());
      setProblem(undefined);
      setDraft((all) => all.map((item) => (item.id === id ? { ...item, path } : item)));
      return true;
    } catch (failure) {
      setProblem((failure as Error).message);
      return false;
    }
  };
  const transfer = (target: RedlibFeed, move: boolean) => {
    const names = subreddits.filter((name) => selected.has(name));
    if (!update(target.id, [...redlibFeedSubreddits(target.path), ...names])) return;
    if (move)
      update(
        feed.id,
        subreddits.filter((name) => !selected.has(name)),
      );
    setSelected(new Set());
  };
  const checkAll = async () => {
    let stopped = false;
    const names = unchecked;
    let done = 0;
    setChecking({ done, total: names.length, stop: () => (stopped = true) });
    // Two at a time keeps a long feed from flooding Redlib.
    const queue = [...names];
    const worker = async () => {
      for (let name = queue.shift(); name && !stopped; name = queue.shift()) {
        await client.fetchQuery(redlibStatusQuery(name)).catch(() => undefined);
        done++;
        setChecking((state) => state && { ...state, done });
      }
    };
    await Promise.all([worker(), worker()]);
    setChecking({ done, total: names.length });
  };
  const add = () => {
    try {
      const names = redlibSubreddits(additions);
      if (update(feed.id, [...subreddits, ...names])) setAdditions("");
    } catch (failure) {
      setProblem((failure as Error).message);
    }
  };
  const moveMenu = (label: string, move: boolean) => (
    <Menu position="bottom-end" width={menuWidth}>
      <Menu.Target>
        <Button
          variant="default"
          size="compact-sm"
          disabled={!targets.length}
          rightSection={<ChevronDown size={12} />}
        >
          {label}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {targets.map((target) => (
          <Menu.Item key={target.id} onClick={() => transfer(target, move)}>
            {target.name}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );

  return (
    <PhoneModal
      id={dialog}
      opened
      size="lg"
      title="Edit Redlib Feed"
      onClose={closeWhenTop(dialog, () => !pending && onClose())}
      closeButtonProps={{ "aria-label": "Close", disabled: pending }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending && changed && subreddits.length && current.name.trim() && !nameUsed)
            onSave(draft, base);
        }}
      >
        <Stack>
          <TextInput
            label="Name"
            value={current.name}
            maxLength={80}
            required
            disabled={pending}
            error={nameUsed ? "A feed already uses this name." : undefined}
            onChange={(event) => {
              const name = event.currentTarget.value;
              setDraft((all) =>
                all.map((item) => (item.id === feed.id ? { ...item, name } : item)),
              );
            }}
          />
          <Group align="flex-end" gap="xs" wrap="nowrap">
            <TextInput
              label="Add Subreddits"
              placeholder="Names, r/ links or Redlib feed links"
              autoComplete="off"
              autoCapitalize="none"
              flex={1}
              disabled={pending}
              value={additions}
              onChange={(event) => {
                setProblem(undefined);
                setAdditions(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                add();
              }}
            />
            <Button variant="default" disabled={pending || !additions.trim()} onClick={add}>
              Add
            </Button>
          </Group>
          {problem && <Alert color="red">{problem}</Alert>}
          <Group gap="xs" wrap="nowrap">
            <SearchInput
              aria-label="Search Subreddits"
              flex={1}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onClear={() => setQuery("")}
            />
            <Button
              variant="default"
              disabled={!checking?.stop && (pending || !unchecked.length)}
              onClick={() => (checking?.stop ? checking.stop() : void checkAll())}
            >
              {checking?.stop ? "Stop Check" : "Check Availability"}
            </Button>
          </Group>
          {checking && (
            <Text size="sm" c="dimmed" aria-live="polite">
              Checked {checking.done} of {checking.total}
              {banned > 0 && ` · ${banned} banned`}
            </Text>
          )}
          {selected.size > 0 && (
            <SelectionBar label="Selected Subreddits" count={selected.size} busy={pending}>
              {moveMenu("Copy To", false)}
              {moveMenu("Move To", true)}
              <Button
                variant="default"
                size="compact-sm"
                color="red"
                onClick={() => {
                  update(
                    feed.id,
                    subreddits.filter((name) => !selected.has(name)),
                  );
                  setSelected(new Set());
                }}
              >
                Remove
              </Button>
            </SelectionBar>
          )}
          <DataTable
            label="Subreddits"
            rows={subreddits}
            rowKey={(name) => name}
            rowName={(name) => `r/${name}`}
            compact
            query={query}
            searchText={(name) => [name]}
            empty="No subreddits."
            selection={{
              selected,
              disabled: pending,
              onChange: (keys, checked) =>
                setSelected((current) => {
                  const next = new Set(current);
                  for (const key of keys) {
                    if (checked) next.add(key);
                    else next.delete(key);
                  }
                  return next;
                }),
            }}
            columns={[
              {
                key: "name",
                header: "Subreddit",
                main: true,
                cell: (name) => {
                  const flag = statusFlags[statusOf.get(name) ?? "available"];
                  return (
                    <NameWithFlags
                      name={
                        <Text size="sm" fw={500}>
                          r/{name}
                        </Text>
                      }
                      flags={
                        flag && (
                          <Badge component="span" color={flag[1]}>
                            {flag[0]}
                          </Badge>
                        )
                      }
                    />
                  );
                },
              },
            ]}
            rowActions={(name) => (
              <>
                <Menu.Item
                  component="a"
                  href={`https://anvaka.github.io/redsim/#!?q=${encodeURIComponent(name)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  leftSection={<icons.similar size={16} />}
                >
                  Similar Subreddits
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item
                  color="red"
                  leftSection={<icons.delete size={16} />}
                  disabled={pending}
                  onClick={() => {
                    update(
                      feed.id,
                      subreddits.filter((value) => value !== name),
                    );
                    setSelected((current) => {
                      const next = new Set(current);
                      next.delete(name);
                      return next;
                    });
                  }}
                >
                  Remove
                </Menu.Item>
              </>
            )}
          />
          {error && <Alert color="red">{error}</Alert>}
          <DialogFooter pending={pending} onCancel={onClose}>
            <Button
              type="submit"
              disabled={
                pending || !changed || !subreddits.length || !current.name.trim() || nameUsed
              }
            >
              Save
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </PhoneModal>
  );
}
