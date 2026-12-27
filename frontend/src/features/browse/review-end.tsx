import { Match, Switch } from "solid-js";

import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { reviewEnd, type ReviewPages } from "./review-pages";

/** What stands in the cards' place: the wait, Try Again, Search More where the grid would offer it, or the end. */
export function ReviewEnd(props: { pages: ReviewPages }) {
  const end = () => reviewEnd(props.pages);
  const next = (label: string) => (
    <Button variant="secondary" onClick={() => void props.pages.more.fetchNextPage()}>
      {label}
    </Button>
  );
  return (
    <Switch fallback={<LoadingState label="Loading Review" />}>
      <Match when={end() === "failed"}>
        <Empty action={next("Try Again")}>Couldn't load more.</Empty>
      </Match>
      <Match when={end() === "paused"}>
        {/* A search read as far as it goes has no more to offer. */}
        <Empty action={props.pages.more.hasNextPage && next("Search More")}>
          No Matches So Far
        </Empty>
      </Match>
      <Match when={end() === "done"}>
        <Empty>All Caught Up</Empty>
      </Match>
    </Switch>
  );
}
