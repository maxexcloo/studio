import { SimpleGrid, Stack, Text } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api, dreamQueries } from "studio-web";
import { type TasteTrait, tasteQueries } from "studio-web/taste";
import type { DreamKeepRate } from "studio-web/types";

import { DataTable } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { plural } from "../../ui/plural";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { usePlugin } from "../auth/AccountGate";
import { useModelName } from "../generation/composer/models";
import { type Learnt, LearntValues, MarkItems } from "./LearntValues";
import { shapeName } from "./shapeName";
import type { MarkKind } from "./tasteEdit";

/** A keep rate shows once this many judged images back it. */
const keepRateMinimum = 10;

const learnt = (
  traits: TasteTrait[] | null | undefined,
  modelName: (id: string) => string,
): Learnt[] =>
  (traits ?? []).map(({ kind, name, score }) => ({
    score: Math.abs(score),
    kind: kind as MarkKind,
    value: name,
    name: kind === "shapes" ? shapeName(name) : kind === "models" ? modelName(name) : name,
  }));

/** Recent Dream verdicts on each model or LoRA: how often its results were kept. */
function KeepRates({
  title,
  kind,
  rates,
  taste,
}: {
  title: string;
  kind: MarkKind;
  rates: DreamKeepRate[];
  taste: NonNullable<ReturnType<typeof useTaste>["data"]>;
}) {
  const modelName = useModelName();
  const name = (rate: DreamKeepRate) => (kind === "models" ? modelName(rate.name) : rate.name);
  if (!rates.length) return null;
  return (
    <SettingGroup title={title}>
      <DataTable
        label={title}
        compact
        rows={rates}
        rowKey={(rate) => rate.name}
        rowName={name}
        initialSort={{ key: "name", descending: false }}
        empty="None."
        columns={[
          { key: "name", header: "Name", main: true, sortValue: name, cell: name },
          {
            key: "kept",
            header: "Kept",
            sortValue: (rate) => (rate.decided >= keepRateMinimum ? rate.kept / rate.decided : -1),
            cell: (rate) => (
              <Text size="sm" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                {rate.decided >= keepRateMinimum
                  ? `${Math.round((100 * rate.kept) / rate.decided)}% of ${rate.decided}`
                  : "Too few verdicts"}
              </Text>
            ),
          },
        ]}
        rowActions={(rate) => <MarkItems kind={kind} value={rate.name} taste={taste} />}
      />
    </SettingGroup>
  );
}

const useTaste = () => useQuery(tasteQueries.profile());

/**
 * Settings › Learnt From Your Ratings: what Studio learnt from likes, comparisons and Dream
 * verdicts, each value with actions that move it into the person's own rules.
 */
export function LearntTaste({ heading }: { heading: ReactNode }) {
  const dream = usePlugin("dream");
  const explain = useQuery(tasteQueries.explain());
  const taste = useTaste();
  const modelName = useModelName();
  const rates = useQuery({ ...dreamQueries.keepRates(), enabled: dream });
  // Taste's events refresh what it learnt once the refresh finishes.
  const refresh = useMutation({
    mutationFn: () => api.request("POST /api/plugins/taste/refresh"),
  });
  const data = explain.data;
  const samples = data?.samples ?? 0;
  const liked = learnt(data?.liked, modelName);
  const disliked = learnt(data?.disliked, modelName);
  const body =
    !data || !taste.data ? (
      (explain.error ?? taste.error) ? (
        <LoadFailed error={(explain.error ?? taste.error)!}>Couldn't load your taste.</LoadFailed>
      ) : (
        <LoadingState fill label="Loading Taste" />
      )
    ) : (
      <Stack gap="lg">
        <SettingGroup>
          <SettingRow
            label="Summary"
            description={
              samples
                ? `${plural(samples, "rating")} so far. Use a value's menu to favourite it, reduce its influence or exclude it.`
                : "Like, compare or iterate on results to teach Studio your taste."
            }
          />
        </SettingGroup>
        {liked.length + disliked.length > 0 ? (
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            {disliked.length > 0 && (
              <LearntValues label="Leans Away From" values={disliked} taste={taste.data} />
            )}
            {liked.length > 0 && <LearntValues label="Likes" values={liked} taste={taste.data} />}
          </SimpleGrid>
        ) : (
          samples > 0 && <EmptyState inline>No details yet.</EmptyState>
        )}
        {dream && rates.data && (
          <>
            {/* Groups run A–Z; a kind Dream hasn't judged yet stays away. */}
            <KeepRates
              title="Dream LoRAs"
              kind="loras"
              rates={rates.data.loras ?? []}
              taste={taste.data}
            />
            <KeepRates
              title="Dream Models"
              kind="models"
              rates={rates.data.profiles ?? []}
              taste={taste.data}
            />
          </>
        )}
      </Stack>
    );
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="Learnt From Your Ratings"
          actions={
            <ToolbarAction
              label="Refresh"
              aria-label="Refresh Taste Summary"
              icon={icons.refresh}
              variant="default"
              disabled={refresh.isPending || !samples}
              onClick={() => refresh.mutate()}
            />
          }
        />
      </SectionHeader>
      {body}
    </Stack>
  );
}
