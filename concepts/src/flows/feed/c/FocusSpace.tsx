import { useState } from "react";

import { ItemActions } from "@/core";
import { BottomBar, IconButton, Menu, Stage, State, Surface, TopBar } from "@/kit";
import { iterate } from "@/plugins/imagine/Actions";
import { Bar, focusPrompt } from "@/plugins/imagine/Bar";
import { Bubble } from "@/plugins/imagine/Bubble";
import {
  commit,
  type Job,
  like,
  type Message,
  runs,
  upscale,
  useFocusRequest,
  useJobs,
} from "@/plugins/imagine/jobs";
import { useComposer } from "@/plugins/imagine/Options";
import { Queue } from "@/plugins/imagine/Queue";
import { Tile } from "@/plugins/imagine/Tile";

import styles from "./focus.module.css";
import shared from "@/plugins/imagine/feed.module.css";

/**
 * C: one thing at a time. The current result fills the screen; the bar and a side rail act on
 * it, new work gathers in a tray above the bar, and finished work joins the stack you swipe.
 */
export default function FocusSpace() {
  const { entries, jobs } = useJobs();
  const composer = useComposer();
  const [current, setCurrent] = useState<string>();
  const [target, setTarget] = useState<string>();
  const [follow, setFollow] = useState<string>();
  const [live, setLive] = useState(true);
  useFocusRequest((id) => {
    setCurrent(id);
    setTarget(id);
  });

  // Oldest first: finished work joins the end of the stack.
  const order = entries.toReversed().flatMap((entry) => (entry.type === "run" ? entry.jobs : []));
  const drafts = new Set(
    runs(entries)
      .filter((run) => run.draft)
      .map((run) => run.id),
  );
  const done = order
    .map((id) => jobs[id])
    .filter((job): job is Job => job?.status === "done" && !drafts.has(job.runId));
  const tray = order
    .map((id) => jobs[id]!)
    .filter((job) => job.status !== "done" || drafts.has(job.runId) || done.slice(-8).includes(job))
    .toReversed();
  const messages = entries
    .filter((entry): entry is Message => entry.type === "message")
    .slice(0, 2)
    .toReversed();

  // A run just sent is followed: its first finished result comes to the front, once.
  const arrived = follow && done.find((job) => job.runId === follow);
  if (arrived) {
    setFollow(undefined);
    setCurrent(arrived.id);
  }
  const index = Math.max(
    0,
    current ? done.findIndex((job) => job.id === current) : done.length - 1,
  );
  const job = done[index];

  const start = (action: Parameters<typeof iterate>[1]) => job && setFollow(iterate(job, action));
  // A live preview result joins the stack once chosen.
  const keep = (item: Job) => {
    const run = runs(entries).find((candidate) => candidate.id === item.runId);
    if (run?.draft) commit(run.id, run.prompt);
    setCurrent(item.id);
  };

  return (
    <Surface
      bottom={
        <BottomBar>
          <div className={shared.tray} role="list" aria-label="Recent Work">
            {tray.map((item) => (
              <div className={shared.thumb} key={item.id} role="listitem">
                <Tile
                  fill
                  job={item}
                  onPress={item.status === "done" ? () => keep(item) : undefined}
                  selected={item.id === job?.id}
                />
              </div>
            ))}
          </div>
          <Bar
            composer={composer}
            live={live}
            onClearTarget={() => setTarget(undefined)}
            onLiveChange={setLive}
            onSent={(runId) => runId && setFollow(runId)}
            target={target ? jobs[target] : undefined}
          />
        </BottomBar>
      }
      edgeToEdge
      label="Imagine"
      top={<TopBar actions={<Queue />} title={job?.item.title ?? "Imagine"} tone="media" />}
    >
      <div className={styles.focus}>
        {job ? (
          <Stage
            axis="y"
            index={index}
            items={done.map((result) => ({ ...result.item, id: result.id }))}
            keyboard
            label="Results"
            onIndexChange={(next) => setCurrent(done[next]?.id)}
          />
        ) : (
          <State
            description="Describe something below; it appears here as it develops."
            kind="empty"
            title="Nothing Yet"
          />
        )}
        {job && (
          <div aria-label="Iterate" className={styles.rail} role="toolbar">
            <IconButton icon="sparkle" label="Vary" onPress={() => start("vary")} tone="media" />
            <IconButton
              icon="chat"
              label="Edit"
              onPress={() => {
                setTarget(job.id);
                focusPrompt();
              }}
              tone="media"
            />
            <IconButton
              icon="imagine"
              label={job.item.kind === "video" ? "Extend" : "Animate"}
              onPress={() => start(job.item.kind === "video" ? "extend" : "animate")}
              tone="media"
            />
            <IconButton
              icon="heart"
              label={job.liked ? "Unlike" : "Like"}
              onPress={() => like(job.id)}
              tone={job.liked ? "primary" : "media"}
            />
            <Menu
              actions={[
                { icon: "dream", id: "remix", label: "Remix" },
                {
                  icon: "expand",
                  id: "upscale",
                  label: job.upscale ? "Upscale Queued" : "Upscale Later",
                },
              ]}
              onAction={(id) => (id === "remix" ? start("remix") : upscale(job.id))}
            >
              <IconButton icon="plus" label="More Iterations" tone="media" />
            </Menu>
            <ItemActions item={job.item} />
          </div>
        )}
        {composer.mode === "chat" && messages.length > 0 && (
          <div className={styles.messages}>
            {messages.map((message) => (
              <Bubble key={message.id} message={message} />
            ))}
          </div>
        )}
      </div>
    </Surface>
  );
}
