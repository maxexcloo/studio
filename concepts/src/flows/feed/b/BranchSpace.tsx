import { useState } from "react";

import { BottomBar, Button, Media, Surface, TopBar, Viewer } from "@/kit";
import { Actions } from "@/plugins/imagine/Actions";
import { Bar, focusPrompt } from "@/plugins/imagine/Bar";
import { Bubble } from "@/plugins/imagine/Bubble";
import { type Run, runs, useFocusRequest, useJobs } from "@/plugins/imagine/jobs";
import { useComposer } from "@/plugins/imagine/Options";
import { Queue } from "@/plugins/imagine/Queue";
import { caption, Tile } from "@/plugins/imagine/Tile";

import styles from "./board.module.css";
import shared from "@/plugins/imagine/feed.module.css";

/** Brings a run's branch into view once it has rendered. */
const reveal = (runId?: string) =>
  runId &&
  requestAnimationFrame(() =>
    document
      .querySelector(`[data-run="${runId}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
  );

/**
 * B: a board of branches. Every iteration grows from the result it came from, so the whole
 * exploration stays visible; selecting a result aims the bar and the actions at it.
 */
export default function BranchSpace() {
  const { entries, jobs } = useJobs();
  const composer = useComposer();
  const [selected, setSelected] = useState<string>();
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const [live, setLive] = useState(true);
  const [viewer, setViewer] = useState(false);
  useFocusRequest((id) => {
    setSelected(id);
    reveal(jobs[id]?.runId);
  });
  const all = runs(entries);
  const current = selected ? jobs[selected] : undefined;

  const toggle = (id: string) => {
    const next = new Set(folded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFolded(next);
  };

  const branch = (run: Run, depth: number) => {
    const offspring = (jobId: string) => all.filter((child) => child.parent === jobId).toReversed();
    const grown = run.jobs.flatMap(offspring);
    const chosen = run.jobs.find((id) => id === selected);
    const source = run.parent ? jobs[run.parent] : undefined;
    return (
      <section
        className={styles.branch}
        data-depth={Math.min(depth, 3)}
        data-run={run.id}
        key={run.id}
      >
        <header className={styles.head}>
          {source && (
            <button
              aria-label={`Select ${source.item.title}`}
              className={styles.origin}
              onClick={() => setSelected(source.id)}
              type="button"
            >
              <Media item={source.item} />
            </button>
          )}
          <span className={shared.caption}>
            <strong>{run.draft ? "Live Preview" : run.prompt}</strong>
            <span>{caption(run)}</span>
          </span>
          {grown.length > 0 && (
            <Button onPress={() => toggle(run.id)} variant="plain">
              {folded.has(run.id) ? `Show ${grown.length}` : "Fold"}
            </Button>
          )}
        </header>
        <div className={styles.row}>
          {run.jobs.map((id) => {
            const job = jobs[id];
            if (!job) return null;
            const isSelected = id === selected;
            const press = () => (isSelected ? setViewer(true) : setSelected(id));
            return (
              <div className={styles.cell} key={id}>
                <Tile
                  job={job}
                  label={isSelected ? `${job.item.title}, open full screen` : undefined}
                  onPress={job.status === "done" ? press : undefined}
                  selected={isSelected}
                />
              </div>
            );
          })}
        </div>
        {chosen && jobs[chosen] && (
          <Actions
            job={jobs[chosen]}
            onEdit={focusPrompt}
            onIterate={reveal}
            onOpen={() => setViewer(true)}
          />
        )}
        {!folded.has(run.id) && grown.length > 0 && (
          <div className={styles.children}>{grown.map((child) => branch(child, depth + 1))}</div>
        )}
      </section>
    );
  };

  return (
    <Surface
      bottom={
        <BottomBar>
          <Bar
            composer={composer}
            live={live && !selected}
            onClearTarget={() => setSelected(undefined)}
            onLiveChange={setLive}
            preview
            onSent={reveal}
            target={current}
          />
        </BottomBar>
      }
      edgeToEdge
      label="Imagine"
      top={
        <TopBar
          actions={<Queue />}
          leading={
            selected && (
              <Button onPress={() => setSelected(undefined)} variant="plain">
                Done
              </Button>
            )
          }
          title="Imagine"
        />
      }
    >
      <div className={shared.stream}>
        {entries.map((entry) =>
          entry.type === "message" ? (
            <Bubble key={entry.id} message={entry} />
          ) : entry.parent || entry.draft ? null : (
            branch(entry, 0)
          ),
        )}
      </div>
      {current && (
        <Viewer
          index={0}
          isOpen={viewer}
          items={[current.item]}
          onIndexChange={() => undefined}
          onOpenChange={setViewer}
        />
      )}
    </Surface>
  );
}
