import { SimpleGrid, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { dreamQueries, keepRateMinimum } from "studio-web";
import type { TasteProfile as Taste, TasteTrait } from "studio-web/taste";
import type { DreamKeepRate } from "studio-web/types";

import { DataTable } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { plural } from "../../ui/plural";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { usePlugin } from "../auth/AccountGate";
import { useModelName } from "../generation/composer/models";
import { type Learnt, LearntValues, MarkItems } from "./LearntValues";
import { shapeName } from "./shapeName";
import type { MarkKind } from "./tasteEdit";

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
  taste: Taste;
}) {
  const modelName = useModelName();
  const name = (rate: DreamKeepRate) => (kind === "models" ? modelName(rate.name) : rate.name);
  if (!rates.length) return null;
  return (
    <SettingGroup title={title}>
      <DataTable
        label={title}
        preview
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

/**
 * Settings › Taste's first part: what Studio learnt from likes, comparisons and Dream verdicts,
 * each value with actions that move it into the person's own rules.
 */
export function LearntTaste({ taste }: { taste: Taste }) {
  const dream = usePlugin("dream");
  const rates = useQuery({ ...dreamQueries.keepRates(), enabled: dream });
  const samples = taste.learnt?.samples ?? 0;
  const modelName = useModelName();
  const liked = learnt(taste.learnt?.liked, modelName);
  const disliked = learnt(taste.learnt?.disliked, modelName);
  return (
    <>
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
            <LearntValues label="Leans Away From" values={disliked} taste={taste} />
          )}
          {liked.length > 0 && <LearntValues label="Likes" values={liked} taste={taste} />}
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
            taste={taste}
          />
          <KeepRates
            title="Dream Models"
            kind="models"
            rates={rates.data.profiles ?? []}
            taste={taste}
          />
        </>
      )}
    </>
  );
}
