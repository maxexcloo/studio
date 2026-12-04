import { useState } from "react";

import { BottomBar, Button, Surface, Tile, TopBar, Viewer } from "@/kit";
import { type Job, useJobs } from "@/media/jobs";
import { Actions } from "@/plugins/imagine/Actions";
import { Bar } from "@/plugins/imagine/Bar";
import { Bubble } from "@/plugins/imagine/Bubble";
import { useComposer } from "@/plugins/imagine/Options";
import { Queue } from "@/plugins/imagine/Queue";
import { caption, findResult, finished, resultsOf } from "@/plugins/imagine/results";
import { ResultTile } from "@/plugins/imagine/ResultTile";
import { timeline, useFocusRequest, useSession } from "@/plugins/imagine/session";

import styles from "./board.module.css";
import shared from "@/plugins/imagine/feed.module.css";

/** Brings a job's branch into view once it has rendered. */
const reveal = (jobId?: string) =>
  jobId &&
  requestAnimationFrame(() =>
    document
      .querySelector(`[data-job="${jobId}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
  );

/**
 * B: a board of branches. Every iteration grows from the result it came from, so the whole
 * exploration stays visible; selecting a result aims the bar and the actions at it.
 */
export default function BranchSpace() {
  const jobs = useJobs();
  const { messages } = useSession();
  const composer = useComposer();
  const [selected, setSelected] = useState<string>();
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const [live, setLive] = useState(true);
  const [viewer, setViewer] = useState(false);
  useFocusRequest((key) => {
    setSelected(key);
    reveal(findResult(jobs, key)?.job.id);
  });
  const current = findResult(jobs, selected);

  const toggle = (id: string) => {
    const next = new Set(folded);
    if (!next.delete(id)) next.add(id);
    setFolded(next);
  };

  const branch = (job: Job, depth: number) => {
    const results = resultsOf(job);
    const grown = results.flatMap(({ key }) =>
      jobs.filter((child) => child.parent === key).toReversed(),
    );
    const chosen = results.find((result) => result.key === selected);
    const source = findResult(jobs, job.parent)?.item;
    return (
      <section
        className={styles.branch}
        data-depth={Math.min(depth, 3)}
        data-job={job.id}
        key={job.id}
      >
        <header className={styles.head}>
          {source && job.parent && (
            <div className={styles.origin}>
              <Tile badge={null} item={source} onPress={() => setSelected(job.parent)} />
            </div>
          )}
          <span className={shared.caption}>
            <strong>{job.draft ? "Live Preview" : job.prompt}</strong>
            <span>{caption(job, jobs)}</span>
          </span>
          {grown.length > 0 && (
            <Button onPress={() => toggle(job.id)} variant="plain">
              {folded.has(job.id) ? `Show ${grown.length}` : "Fold"}
            </Button>
          )}
        </header>
        <div className={styles.row}>
          {results.map((result) => {
            const isSelected = result.key === selected;
            const press = () => (isSelected ? setViewer(true) : setSelected(result.key));
            return (
              <div className={styles.cell} key={result.key}>
                <ResultTile
                  onPress={finished(result) ? press : undefined}
                  result={result}
                  selected={isSelected}
                />
              </div>
            );
          })}
        </div>
        {finished(chosen) && (
          <Actions onIterate={reveal} onOpen={() => setViewer(true)} result={chosen} />
        )}
        {!folded.has(job.id) && grown.length > 0 && (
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
        {timeline(jobs, messages).map((entry) =>
          "role" in entry ? (
            <Bubble key={entry.id} message={entry} />
          ) : entry.parent || entry.draft ? null : (
            branch(entry, 0)
          ),
        )}
      </div>
      {finished(current) && (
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
