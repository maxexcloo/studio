import { Alert, Button, Group, Menu, SimpleGrid, Stack, Text } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";

import { type KeepCount, type KeepRates, keepRateMinimum } from "../../../../shared/dream";
import {
  type TagKind,
  type TasteMarkKind,
  type TasteMarks,
  shapeName,
  tagKind,
  tasteLimits,
} from "../../../../shared/taste";
import { post } from "../../api";
import { menuWidth } from "../../theme";
import { HistoryTable, compareNames } from "../../ui/DataTable";
import { formatDateTime } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { PreviewList } from "../../ui/PreviewList";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { usePhone } from "../../ui/usePhone";
import { keepRatesQuery } from "../dream/queries";
import {
  type Taste,
  saveTasteCache,
  tasteQuery,
  useTasteChange,
  useTasteValueNames,
  withoutTasteMark,
} from "./queries";

const tagGroups: [TagKind | undefined, string][] = [
  ["colour", "Colours"],
  ["outfit", "Outfits"],
  ["scene", "Scenes"],
  [undefined, "Tags"],
];
const keepRate = (count?: KeepCount) =>
  count && count.total >= keepRateMinimum ? count.kept / count.total : undefined;

/** A learnt value's actions: Add to Favourites, Prefer Less and, for words and tags, Add to Exclusions. */
function MarkItems({
  kind,
  value,
  taste,
  mark,
  pending,
}: {
  kind: TasteMarkKind;
  value: string;
  taste: Taste;
  mark: (kind: TasteMarkKind, value: string, to: "favourites" | "less" | "never") => void;
  pending: boolean;
}) {
  const full = (marks?: TasteMarks) => (marks?.[kind]?.length ?? 0) >= tasteLimits[kind];
  return (
    <>
      <Menu.Item
        leftSection={<icons.pin size={16} />}
        disabled={pending || full(taste.preferences.favourites)}
        onClick={() => mark(kind, value, "favourites")}
      >
        Add to Favourites
      </Menu.Item>
      <Menu.Item
        leftSection={<icons.less size={16} />}
        disabled={pending || full(taste.preferences.less)}
        onClick={() => mark(kind, value, "less")}
      >
        Prefer Less
      </Menu.Item>
      {(kind === "words" || kind === "tags") && (
        <Menu.Item
          leftSection={<icons.exclude size={16} />}
          disabled={
            pending || (taste.preferences.exclusions?.length ?? 0) >= tasteLimits.exclusions
          }
          onClick={() => mark(kind, value, "never")}
        >
          Add to Exclusions
        </Menu.Item>
      )}
    </>
  );
}

/** Learnt words or shapes as chips, each value's actions behind it. */
function LearntValues({
  label,
  values,
  kind = "words",
  name = (value) => value,
  ...marks
}: {
  label: string;
  values: string[];
  kind?: "words" | "shapes";
  name?: (value: string) => string;
} & Omit<Parameters<typeof MarkItems>[0], "kind" | "value">) {
  const [openValue, setOpenValue] = useState<string | null>(null);
  return (
    <Stack gap={4}>
      <Text size="xs" fw={600} c="dimmed">
        {label}
      </Text>
      <PreviewList items={[...values].sort((a, b) => compareNames(name(a), name(b)))}>
        {(shown) => (
          <Group gap={4}>
            {shown.map((value) => (
              <Menu
                key={value}
                position="bottom-start"
                width={menuWidth}
                opened={openValue === value}
                onChange={(opened) =>
                  setOpenValue((current) => (opened ? value : current === value ? null : current))
                }
              >
                <Menu.Target>
                  <Button
                    size="compact-xs"
                    variant="default"
                    rightSection={<ChevronDown size={12} />}
                  >
                    {name(value)}
                  </Button>
                </Menu.Target>
                <Menu.Dropdown inert={openValue !== value}>
                  <MarkItems {...marks} kind={kind} value={value} />
                </Menu.Dropdown>
              </Menu>
            ))}
          </Group>
        )}
      </PreviewList>
    </Stack>
  );
}

interface RatedRow {
  value: string;
  name: string;
  count?: KeepCount;
  preference?: string;
}
/** One kind of learnt values with their keep rates, each with its actions. */
function KeepRateTable({
  title,
  kind,
  rows,
  ...marks
}: {
  title: string;
  kind: "models" | "loras" | "tags";
  rows: RatedRow[];
} & Omit<Parameters<typeof MarkItems>[0], "kind" | "value">) {
  return (
    <SettingGroup title={title}>
      <HistoryTable
        label={title}
        rows={rows}
        rowKey={(row) => row.value}
        rowName={(row) => row.name}
        empty="None."
        compact
        columns={[
          {
            key: "name",
            header: "Name",
            main: true,
            sortValue: (row) => row.name,
            cell: (row) => (
              <Stack gap={0}>
                <Text size="sm" truncate>
                  {row.name}
                </Text>
                {row.preference && (
                  <Text size="xs" c="dimmed">
                    {row.preference}
                  </Text>
                )}
              </Stack>
            ),
          },
          {
            key: "kept",
            header: "Kept",
            sortValue: (row) => keepRate(row.count),
            cell: (row) => {
              const rate = keepRate(row.count);
              return (
                <Text size="sm" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                  {rate === undefined
                    ? "Too few verdicts"
                    : `${Math.round(rate * 100)}% of ${row.count!.total}`}
                </Text>
              );
            },
          },
        ]}
        rowActions={(row) => <MarkItems {...marks} kind={kind} value={row.value} />}
      />
    </SettingGroup>
  );
}

/** Settings › Learnt From Your Ratings: the summary and evidence that inform Taste. */
export function LearntTaste({ heading }: { heading: ReactNode }) {
  const client = useQueryClient();
  const taste = useQuery(tasteQuery);
  const keepRates = useQuery(keepRatesQuery);
  const nameOf = useTasteValueNames();
  const change = useTasteChange();
  const refresh = useMutation({
    meta: { inlineError: true },
    mutationFn: () => post<Taste>("/api/taste/refresh"),
    onSuccess: (next) => saveTasteCache(client, next),
  });
  const data = taste.data;
  const rates = keepRates.data;
  const error = refresh.error || taste.error;
  const own = data?.preferences ?? {};
  const exclusions = own.exclusions ?? [];
  const markChange = (kind: TasteMarkKind, value: string, to: "favourites" | "less" | "never") => {
    const add = (marks?: TasteMarks) => ({ ...marks, [kind]: [...(marks?.[kind] ?? []), value] });
    return {
      favourites:
        to === "favourites" ? add(own.favourites) : withoutTasteMark(own.favourites, kind, value),
      less: to === "less" ? add(own.less) : withoutTasteMark(own.less, kind, value),
      ...(to === "never" && { exclusions: [...exclusions, value] }),
    };
  };
  const mark = (...args: Parameters<typeof markChange>) => change.mutate(markChange(...args));
  const marked = (kind: TasteMarkKind) => (value: string) =>
    [...(own.favourites?.[kind] ?? []), ...(own.less?.[kind] ?? [])].includes(value) ||
    exclusions.includes(value);
  const shared = data && { taste: data, mark, pending: change.isPending };
  const loraLabel = (name: string) => {
    const strength = data?.loraScores.find((lora) => lora.name === name)?.strength;
    return `${nameOf("loras", name)}${strength === undefined ? "" : ` ${strength}`}`;
  };
  const ratingGroups = (data: Taste, rates: KeepRates) => {
    const categories: {
      title: string;
      kind: "models" | "loras" | "tags";
      counts: Record<string, KeepCount>;
      name: (value: string) => string | undefined;
      include?: (value: string) => boolean;
    }[] = [
      { title: "LoRAs", kind: "loras", counts: rates.loras, name: loraLabel },
      {
        title: "Models",
        kind: "models",
        counts: rates.profiles,
        name: (id: string) => nameOf("models", id),
      },
      ...tagGroups.map(([kind, title]) => ({
        title,
        kind: "tags" as const,
        counts: rates.tags,
        name: (tag: string) => tag,
        include: (tag: string) => tagKind(tag) === kind,
      })),
    ];
    return categories
      .sort((a, b) => compareNames(a.title, b.title))
      .flatMap(({ title, kind, counts, name, include = () => true }) => {
        const alreadyMarked = marked(kind);
        const values = new Set([
          ...data.learnt[kind].filter(include),
          ...Object.keys(counts).filter(
            (value) =>
              include(value) &&
              (kind === "models" || !alreadyMarked(value)) &&
              keepRate(counts[value]) !== undefined,
          ),
        ]);
        const rows = [...values]
          .flatMap((value): RatedRow[] => {
            const shown = name(value);
            const preference =
              kind === "models"
                ? own.favourites?.models?.includes(value)
                  ? "Favourite"
                  : own.less?.models?.includes(value)
                    ? "Prefer Less"
                    : undefined
                : undefined;
            return shown ? [{ value, name: shown, count: counts[value], preference }] : [];
          })
          .sort((a, b) => compareNames(a.name, b.name));
        return rows.length ? [{ title, kind, rows }] : [];
      });
  };
  const ratings = data && rates ? ratingGroups(data, rates) : [];
  const learntPatterns = data
    ? [
        { label: "Leans Away From", values: data.learnt.avoid },
        { label: "Likes", values: data.learnt.likes },
        { label: "Shapes", values: data.learnt.shapes, kind: "shapes" as const, name: shapeName },
        { label: "Styles", values: data.learnt.styles },
      ].filter(({ values }) => values.length)
    : [];
  const phone = usePhone();
  const learntLine =
    data &&
    [
      data.signals && `${data.signals} Recent ${data.signals === 1 ? "Signal" : "Signals"}`,
      data.updatedAt && `Updated ${formatDateTime(data.updatedAt)}`,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <Stack gap="lg">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="Learnt From Your Ratings"
          actions={
            data?.writer && (
              <ToolbarAction
                label="Refresh"
                icon={icons.refresh}
                variant="default"
                aria-label="Refresh Taste Summary"
                disabled={refresh.isPending || !data.signals}
                onClick={() => refresh.mutate()}
              />
            )
          }
        />
      </SectionHeader>
      {error && <Alert color="red">{error.message}</Alert>}
      {taste.isPending && <LoadingState label="Loading Taste" />}
      {data && (
        <Stack component="section" aria-label="Learnt From Your Ratings" gap="md">
          <SettingRow
            label="Summary"
            description={
              <Stack gap={4} component="span">
                <Text span size="sm" c="text" style={{ overflowWrap: "anywhere" }}>
                  {data.learnt.note ||
                    (data.signals
                      ? "Studio hasn't written a summary yet."
                      : "Like, compare or iterate on results to teach Studio your taste.")}
                </Text>
                {learntLine && <span>{learntLine}</span>}
                {!data.writer && <span>Summary refresh is unavailable for this account.</span>}
              </Stack>
            }
          />
          {keepRates.isPending && <LoadingState label="Loading Rating Details" />}
          {keepRates.error && <Alert color="red">{keepRates.error.message}</Alert>}
          {Boolean(learntPatterns.length || ratings.length) && (
            <Text size="sm" c="dimmed">
              Use an item's menu to favourite it, reduce its influence or exclude it.
            </Text>
          )}
          {!keepRates.isPending &&
            !keepRates.error &&
            !learntPatterns.length &&
            !ratings.length && <EmptyState inline>No details yet.</EmptyState>}
          {learntPatterns.length > 0 && (
            <SimpleGrid cols={phone ? 1 : 2} spacing="sm">
              {learntPatterns.map((pattern) => (
                <LearntValues {...shared!} {...pattern} key={pattern.label} />
              ))}
            </SimpleGrid>
          )}
          {ratings.length > 0 && (
            <SettingGroup title="Recent Dream Image Verdicts">
              <Stack gap="sm">
                {ratings.map((category) => (
                  <KeepRateTable {...shared!} {...category} key={category.title} />
                ))}
              </Stack>
            </SettingGroup>
          )}
        </Stack>
      )}
    </Stack>
  );
}
