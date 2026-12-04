import { useState } from "react";

import { ItemActions, useHost } from "@/core";
import { BottomBar, IconButton, IconToggle, Menu, Stage, State, Surface, TopBar } from "@/kit";
import { keepDraft, useJobs } from "@/media/jobs";
import { Bar } from "@/plugins/imagine/Bar";
import { Bubble } from "@/plugins/imagine/Bubble";
import { useComposer } from "@/plugins/imagine/Options";
import { Queue } from "@/plugins/imagine/Queue";
import {
  findResult,
  type Finished,
  finished,
  iterate,
  type Result,
  resultsOf,
} from "@/plugins/imagine/results";
import { ResultTile } from "@/plugins/imagine/ResultTile";
import { queueUpscale, toggleLike, useFocusRequest, useSession } from "@/plugins/imagine/session";

import styles from "./focus.module.css";
import shared from "@/plugins/imagine/feed.module.css";

/**
 * C: one thing at a time. The current result fills the screen; the bar and a side rail act on
 * it, new work gathers in a tray above the bar, and finished work joins the stack you swipe.
 */
export default function FocusSpace() {
  const jobs = useJobs();
  const { liked, messages, upscales } = useSession();
  const { focusComposer } = useHost();
  const composer = useComposer();
  const [current, setCurrent] = useState<string>();
  const [target, setTarget] = useState<string>();
  const [follow, setFollow] = useState<string>();
  const [live, setLive] = useState(true);
  useFocusRequest((key) => {
    setCurrent(key);
    setTarget(key);
  });

  // Oldest first: finished work joins the end of the stack.
  const order = jobs.toReversed().flatMap(resultsOf);
  const done = order.filter((result): result is Finished => finished(result) && !result.job.draft);
  const recent = new Set(done.slice(-8).map((result) => result.key));
  const tray = order
    .filter((result) => result.job.status !== "done" || result.job.draft || recent.has(result.key))
    .toReversed();
  const chat = messages.slice(0, 2).toReversed();

  // A job just sent is followed: its first finished result comes to the front, once.
  const arrived = follow && done.find((result) => result.job.id === follow);
  if (arrived) {
    setFollow(undefined);
    setCurrent(arrived.key);
  }
  const index = Math.max(
    0,
    current ? done.findIndex((result) => result.key === current) : done.length - 1,
  );
  const result = done[index];

  const start = (action: Parameters<typeof iterate>[1]) =>
    result && setFollow(iterate(result, action));
  // A live preview result joins the stack once chosen.
  const keep = ({ job, key }: Result) => {
    if (job.draft) keepDraft(job.id);
    setCurrent(key);
  };

  return (
    <Surface
      bottom={
        <BottomBar>
          <div aria-label="Recent Work" className={shared.tray} role="list">
            {tray.map((item) => (
              <div className={shared.thumb} key={item.key} role="listitem">
                <ResultTile
                  fill
                  onPress={finished(item) ? () => keep(item) : undefined}
                  result={item}
                  selected={item.key === result?.key}
                />
              </div>
            ))}
          </div>
          <Bar
            composer={composer}
            live={live}
            onClearTarget={() => setTarget(undefined)}
            onLiveChange={setLive}
            onSent={(jobId) => jobId && setFollow(jobId)}
            target={findResult(jobs, target)}
          />
        </BottomBar>
      }
      edgeToEdge
      label="Imagine"
      top={<TopBar actions={<Queue />} title={result?.item.title ?? "Imagine"} tone="media" />}
    >
      <div className={styles.focus}>
        {result ? (
          <Stage
            axis="y"
            index={index}
            items={done.map(({ item, key }) => ({ ...item, id: key }))}
            keyboard
            label="Results"
            onIndexChange={(next) => setCurrent(done[next]?.key)}
          />
        ) : (
          <State
            description="Describe something below; it appears here as it develops."
            kind="empty"
            title="Nothing Yet"
          />
        )}
        {result && (
          <div aria-label="Iterate" className={styles.rail} role="toolbar">
            <IconButton icon="sparkle" label="Vary" onPress={() => start("vary")} tone="media" />
            <IconButton
              icon="chat"
              label="Edit"
              onPress={() => {
                setTarget(result.key);
                focusComposer();
              }}
              tone="media"
            />
            <IconButton
              icon="imagine"
              label={result.item.kind === "video" ? "Extend" : "Animate"}
              onPress={() => start(result.item.kind === "video" ? "extend" : "animate")}
              tone="media"
            />
            <IconToggle
              icon="heart"
              isSelected={liked.has(result.key)}
              label="Like"
              onChange={() => toggleLike(result.key)}
              tone={liked.has(result.key) ? "primary" : "media"}
            />
            <Menu
              actions={[
                { icon: "dream", id: "remix", label: "Remix" },
                {
                  icon: "expand",
                  id: "upscale",
                  label: upscales.has(result.key) ? "Upscale Queued" : "Upscale Later",
                },
              ]}
              onAction={(id) => (id === "remix" ? start("remix") : queueUpscale(result.key))}
            >
              <IconButton icon="plus" label="More Iterations" tone="media" />
            </Menu>
            <ItemActions item={result.item} />
          </div>
        )}
        {composer.mode === "chat" && chat.length > 0 && (
          <div className={styles.messages}>
            {chat.map((message) => (
              <Bubble key={message.id} message={message} />
            ))}
          </div>
        )}
      </div>
    </Surface>
  );
}
