import { createRoot, createSignal, flush } from "solid-js";
import { expect, test } from "vitest";

import { reviewEnd, useReviewPages } from "./review-pages";

/** A listing of `last` pages with nothing to show, of which `failing` fails once; the grid stops after ten more than the first. */
function listing(last: number, failing = 0) {
  const [read, setRead] = createSignal(1);
  const [state, setState] = createSignal<"idle" | "fetching" | "failed">("idle");
  const more = {
    get hasNextPage() {
      return read() < last;
    },
    get isFetchingNextPage() {
      return state() === "fetching";
    },
    get isFetchNextPageError() {
      return state() === "failed";
    },
    fetchNextPage: () => {
      setState("fetching");
      setTimeout(() => {
        const fails = read() + 1 === failing;
        if (fails) failing = 0;
        else setRead((n) => n + 1);
        setState(fails ? "failed" : "idle");
      });
    },
  };
  const pages = () => ({ more, paused: read() < last && read() > 10 });
  const dispose = createRoot((stop) => {
    useReviewPages(() => 0, pages);
    return stop;
  });
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      flush();
      await new Promise((r) => setTimeout(r));
    }
  };
  return { dispose, end: () => reviewEnd(pages()), more, read, settle };
}

test("Review stops reading where the grid does, saying there is more", async () => {
  const { dispose, end, read, settle } = listing(40);
  await settle();
  expect(read()).toBe(11);
  expect(end()).toBe("paused");
  dispose();
});

test("Review is caught up only at the end of the list", async () => {
  const { dispose, end, read, settle } = listing(5);
  expect(end()).toBe("loading");
  await settle();
  expect(read()).toBe(5);
  expect(end()).toBe("done");
  dispose();
});

test("A page that failed waits for Try Again, which carries on", async () => {
  const { dispose, end, more, read, settle } = listing(5, 3);
  await settle();
  expect(read()).toBe(2);
  expect(end()).toBe("failed");
  more.fetchNextPage();
  await settle();
  expect(end()).toBe("done");
  dispose();
});
