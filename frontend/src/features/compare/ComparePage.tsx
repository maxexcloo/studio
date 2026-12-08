import { Alert, Button, Group, Stack } from "@mantine/core";
import { type InfiniteData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import { Link, useLocation, useParams } from "react-router";
import { useVerdict } from "studio-web";
import { type ComparisonPage, compareKeys, compareQueries } from "studio-web/compare";

import { LoadingState } from "../../ui/LoadingState";
import { useFailureBanner } from "../../ui/useFailureBanner";
import { usePhone } from "../../ui/usePhone";
import { galleryViewPath } from "../gallery/viewerLink";
import { CompareHeader, ComparisonActions, ComparisonSummary } from "./CompareHeader";
import { CompareWorkspace } from "./CompareWorkspace";
import { type Comparison, archived, titleOf, useCompareActions } from "./comparisons";
import { DreamComparisonPage } from "./DreamComparisonPage";
import { useComparisonMenu } from "./useComparisonMenu";
import { useComparisonSides } from "./useComparisonSides";

/** A saved comparison, `/compare/:id`, or one of Dream's waiting, `/compare/dream/:id`. */
export function ComparePage() {
  return useParams().kind === "dream" ? <DreamComparisonPage /> : <SavedComparison />;
}

/** A saved comparison; each visit starts afresh at the top. */
function SavedComparison() {
  const id = Number(useParams().id);
  const { key } = useLocation();
  const client = useQueryClient();
  const comparison = useQuery({
    ...compareQueries.comparison(id),
    // The list's entry shows at once while the comparison loads.
    placeholderData: () =>
      client
        .getQueriesData<InfiniteData<ComparisonPage>>({ queryKey: [...compareKeys.all, "list"] })
        .flatMap(([, data]) => data?.pages.flatMap((page) => page.comparisons ?? []) ?? [])
        .find((each) => each.id === id),
  });
  useFailureBanner(comparison.isRefetchError ? comparison.error : null);
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [key]);
  if (comparison.isPending) return <LoadingState fill label="Loading Comparison" />;
  if (!comparison.data)
    return (
      <Alert color="red" title="Couldn't Load the Comparison">
        <Stack gap="sm" align="flex-start">
          {comparison.error?.message}
          <Group gap="xs">
            <Button
              component={Link}
              to={galleryViewPath("image", "comparisons")}
              size="compact-sm"
              variant="subtle"
            >
              Back to Comparisons
            </Button>
            <Button
              size="compact-sm"
              variant="default"
              disabled={comparison.isFetching}
              onClick={() => void comparison.refetch()}
            >
              Retry
            </Button>
          </Group>
        </Stack>
      </Alert>
    );
  return <Workspace key={key} comparison={comparison.data} />;
}

/** A saved comparison: Pick makes the selected side the winner, liking it; again clears it. */
function Workspace({ comparison }: { comparison: Comparison }) {
  const phone = usePhone();
  const sides = useComparisonSides(comparison, phone);
  const menu = useComparisonMenu();
  const actions = useCompareActions();
  const verdict = useVerdict();
  const pick = (index: number) => {
    const item = sides.sides[index]?.item;
    if (!item || item.deletedAt || actions.winner.isPending) return;
    sides.select(index);
    const won = comparison.winnerId === item.id;
    actions.winner.mutate(
      { id: comparison.id, mediaId: won ? null : item.id },
      {
        onSuccess: () => {
          if (!won && item.verdict !== "like") verdict.mutate({ id: item.id, verdict: "like" });
        },
      },
    );
  };
  return (
    <>
      <CompareWorkspace
        sides={sides}
        winnerId={comparison.winnerId}
        saved
        header={(shortcuts) => (
          <CompareHeader
            title={titleOf(comparison)}
            summary={<ComparisonSummary comparison={comparison} />}
            shortcuts={shortcuts}
            actions={<ComparisonActions comparison={comparison} menu={menu} />}
            sides={sides}
          />
        )}
        pick={archived(comparison) ? undefined : pick}
        picking={actions.winner.isPending}
        retry={
          archived(comparison)
            ? undefined
            : {
                pending: actions.retry.isPending,
                run: (position) => actions.retry.mutate({ id: comparison.id, position }),
              }
        }
      />
      {menu.dialogs}
    </>
  );
}
