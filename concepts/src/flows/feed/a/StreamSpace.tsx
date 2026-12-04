import { type ReactNode, useEffect, useRef, useState } from "react";

import { BottomBar, Surface, TopBar, useScrollOwner, Viewer } from "@/kit";
import { type Job, readQueue, useJobs } from "@/media/jobs";
import { Actions } from "@/plugins/imagine/Actions";
import { Bar } from "@/plugins/imagine/Bar";
import { Bubble } from "@/plugins/imagine/Bubble";
import { useComposer } from "@/plugins/imagine/Options";
import { Queue } from "@/plugins/imagine/Queue";
import { caption, findResult, finished, iterate, resultsOf } from "@/plugins/imagine/results";
import { ResultTile } from "@/plugins/imagine/ResultTile";
import { timeline, useFocusRequest, useSession } from "@/plugins/imagine/session";

import styles from "./stream.module.css";
import shared from "@/plugins/imagine/feed.module.css";

type StreamProps = { children: ReactNode; focus?: string; sent: number };

/** The stream's content: it returns to the top when the focus changes or new work is sent. */
function Stream({ children, focus, sent }: StreamProps) {
  const owner = useScrollOwner();
  useEffect(() => {
    owner?.current?.scrollTo({ top: 0 });
  }, [owner, focus]);
  useEffect(() => {
    owner?.current?.scrollTo({ behavior: "smooth", top: 0 });
  }, [owner, sent]);
  return <div className={shared.stream}>{children}</div>;
}

/**
 * A: the Grok Imagine stream. Newest work streams in at the top as you type; tap any result
 * to focus it in place, iterate with one tap, and scroll for endless variations.
 */
export default function StreamSpace() {
  const jobs = useJobs();
  const { messages } = useSession();
  const composer = useComposer();
  const [trail, setTrail] = useState<string[]>([]);
  const [target, setTarget] = useState<string>();
  const [live, setLive] = useState(true);
  const [viewer, setViewer] = useState(false);
  const [sent, setSent] = useState(0);
  useFocusRequest((key) => {
    setTrail([key]);
    setTarget(key);
  });
  const end = useRef<HTMLDivElement>(null);
  const focus = trail.at(-1);
  const focused = findResult(jobs, focus);
  const children = jobs.filter((job) => focus && job.parent === focus).toReversed();

  const open = (key: string) => {
    setTrail([...trail, key]);
    setTarget(key);
  };
  const back = () => {
    const rest = trail.slice(0, -1);
    setTrail(rest);
    setTarget(rest.at(-1));
  };

  // Endless variations, once asked for: scrolling to their end asks for four more. The
  // observer's first report is where the cue already was, not a scroll, so it never starts work.
  const more = children.length > 0;
  useEffect(() => {
    const element = end.current;
    if (!element || !focus || !more) return;
    let reported = false;
    const observer = new IntersectionObserver(([entry]) => {
      const first = !reported;
      reported = true;
      if (first || !entry?.isIntersecting) return;
      const queued = readQueue().jobs;
      const busy = queued.some(
        (job) =>
          job.parent === focus &&
          job.action === "vary" &&
          job.status !== "done" &&
          job.status !== "failed",
      );
      const result = findResult(queued, focus);
      if (!busy && finished(result)) iterate(result, "vary");
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [focus, more]);

  const grid = (job: Job) => (
    <section className={shared.run} key={job.id}>
      <header className={shared.caption}>
        <strong>{job.draft ? "Live Preview" : job.prompt}</strong>
        <span>
          {job.draft ? `Follows your typing · ${caption(job, jobs)}` : caption(job, jobs)}
        </span>
      </header>
      <div className={styles.tiles}>
        {resultsOf(job).map((result) => (
          <ResultTile
            key={result.key}
            onPress={finished(result) ? () => open(result.key) : undefined}
            result={result}
          />
        ))}
      </div>
    </section>
  );

  return (
    <Surface
      bottom={
        <BottomBar>
          <Bar
            composer={composer}
            live={live && !focus}
            onClearTarget={() => setTarget(undefined)}
            onLiveChange={setLive}
            preview
            onSent={() => {
              // Only an edit of the focused result lands under it; anything else joins the stream.
              if (focus && target && composer.mode === "imagine") return;
              setTrail([]);
              setTarget(undefined);
              setSent(sent + 1);
            }}
            target={findResult(jobs, target)}
          />
        </BottomBar>
      }
      edgeToEdge
      label="Imagine"
      top={
        <TopBar
          actions={<Queue />}
          onBack={focus ? back : undefined}
          title={focused?.item?.title ?? "Imagine"}
        />
      }
    >
      <Stream focus={focus} sent={sent}>
        {finished(focused) ? (
          <>
            <div className={styles.hero}>
              <ResultTile full onPress={() => setViewer(true)} result={focused} />
            </div>
            <Actions onEdit={() => setTarget(focused.key)} result={focused} />
            {children.map(grid)}
            {more && (
              <div className={styles.sentinel} ref={end}>
                Scroll for more variations
              </div>
            )}
            <Viewer
              index={0}
              isOpen={viewer}
              items={[focused.item]}
              onIndexChange={() => undefined}
              onOpenChange={setViewer}
            />
          </>
        ) : (
          timeline(jobs, messages).map((entry) =>
            "role" in entry ? (
              <Bubble key={entry.id} message={entry} />
            ) : entry.draft ? null : (
              grid(entry)
            ),
          )
        )}
      </Stream>
    </Surface>
  );
}
