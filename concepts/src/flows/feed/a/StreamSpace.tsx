import { useEffect, useRef, useState } from "react";

import { BottomBar, IconButton, Surface, TopBar, Viewer } from "@/kit";
import { Actions } from "@/plugins/imagine/Actions";
import { Bar, focusPrompt } from "@/plugins/imagine/Bar";
import { Bubble } from "@/plugins/imagine/Bubble";
import {
  extendRun,
  generate,
  type Run,
  runs,
  snapshot,
  useFocusRequest,
  useJobs,
} from "@/plugins/imagine/jobs";
import { useComposer } from "@/plugins/imagine/Options";
import { Queue } from "@/plugins/imagine/Queue";
import { caption, Tile } from "@/plugins/imagine/Tile";

import styles from "./stream.module.css";
import shared from "@/plugins/imagine/feed.module.css";

/**
 * A: the Grok Imagine stream. Newest work streams in at the top as you type; tap any result
 * to focus it in place, iterate with one tap, and scroll for endless variations.
 */
export default function StreamSpace() {
  const { entries, jobs } = useJobs();
  const composer = useComposer();
  const [trail, setTrail] = useState<string[]>([]);
  const [target, setTarget] = useState<string>();
  const [live, setLive] = useState(true);
  const [viewer, setViewer] = useState(false);
  useFocusRequest((id) => {
    setTrail([id]);
    setTarget(id);
  });
  const top = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const focus = trail.at(-1);
  const focused = focus ? jobs[focus] : undefined;
  const children = runs(entries)
    .filter((run) => focus && run.parent === focus)
    .toReversed();

  const open = (id: string) => {
    setTrail([...trail, id]);
    setTarget(id);
  };
  const back = () => {
    const rest = trail.slice(0, -1);
    setTrail(rest);
    setTarget(rest.at(-1));
  };
  const toTop = () =>
    top.current?.closest("[data-scroll-owner]")?.scrollTo({ behavior: "smooth", top: 0 });
  useEffect(() => {
    top.current?.closest("[data-scroll-owner]")?.scrollTo({ top: 0 });
  }, [focus]);

  // Endless variations: reaching the end of a focused result asks for four more.
  useEffect(() => {
    const element = end.current;
    if (!element || !focus) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      const now = snapshot();
      const vary = runs(now.entries).find((run) => run.parent === focus && run.action === "vary");
      const busy = vary?.jobs.some((id) => now.jobs[id]?.status !== "done");
      if (busy || !focused || focused.status !== "done") return;
      if (vary) extendRun(vary.id, 4);
      else
        generate({
          action: "vary",
          parent: focus,
          prompt: focused.item.title,
          settings: composer.settings,
        });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [focus, focused, composer.settings]);

  const grid = (run: Run) => (
    <section className={shared.run} key={run.id}>
      <header className={shared.caption}>
        <strong>{run.draft ? "Live Preview" : run.prompt}</strong>
        <span>{run.draft ? `Follows your typing · ${caption(run)}` : caption(run)}</span>
      </header>
      <div className={styles.tiles}>
        {run.jobs.map(
          (id) =>
            jobs[id] && (
              <Tile
                job={jobs[id]}
                key={id}
                onPress={jobs[id].status === "done" ? () => open(id) : undefined}
              />
            ),
        )}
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
            onSent={() => !focus && toTop()}
            target={target ? jobs[target] : undefined}
          />
        </BottomBar>
      }
      edgeToEdge
      label="Imagine"
      top={
        <TopBar
          actions={<Queue />}
          leading={focus && <IconButton icon="back" label="Back" onPress={back} />}
          title={focused ? focused.item.title : "Imagine"}
        />
      }
    >
      <div className={shared.stream} ref={top}>
        {focused ? (
          <>
            <div className={styles.hero}>
              <Tile
                full
                job={focused}
                label={`${focused.item.title}, open full screen`}
                onPress={() => setViewer(true)}
              />
            </div>
            <Actions
              job={focused}
              onEdit={() => {
                setTarget(focused.id);
                focusPrompt();
              }}
            />
            {children.map(grid)}
            <div className={styles.sentinel} ref={end}>
              Scroll for more variations
            </div>
            <Viewer
              index={0}
              isOpen={viewer}
              items={[focused.item]}
              onIndexChange={() => undefined}
              onOpenChange={setViewer}
            />
          </>
        ) : (
          entries.map((entry) =>
            entry.type === "message" ? (
              <Bubble key={entry.id} message={entry} />
            ) : entry.draft ? null : (
              grid(entry)
            ),
          )
        )}
      </div>
    </Surface>
  );
}
