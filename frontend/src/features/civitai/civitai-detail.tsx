import { Check, Download, Library, ThumbsUp, WandSparkles } from "lucide";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import type { CivitaiModel as Model, CivitaiModelFile } from "../../api/types.gen";
import { civitaiPage, civitaiVersion } from "../../app/browse/civitai-link";
import { collate } from "../../lib/lists/sort";
import { bytes, compact, count, dayLabel } from "../../lib/values/format";
import { isAdmin, useMe } from "../../queries/account/settings";
import { ready } from "../../queries/client/client";
import { Button } from "../../ui/buttons/button";
import { Chip } from "../../ui/buttons/chips";
import { Segmented } from "../../ui/buttons/segmented";
import { TextLink } from "../../ui/buttons/text-link";
import { Select } from "../../ui/fields/select";
import { Sheet } from "../../ui/layers/sheet";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Progress } from "../../ui/marks/progress";
import { CopyButton } from "../../ui/notices/copy-button";
import { toast } from "../../ui/notices/toast";
import { DetailSection } from "../../ui/rows/detail-section";
import { TagList } from "../../ui/rows/tag-list";
import { LongText } from "../../ui/text/long-text";
import { Markdown } from "../../ui/text/markdown";
import { ExternalViewer, type ExternalItem } from "../browse/external-viewer";
import { useHides } from "../browse/hides";
import type { Offer } from "../browse/offer";
import { SheetBar } from "../browse/offer-bar";
import { FactSection, TitleSection } from "../viewer/details/detail-parts";
import { useInstalls, type Handoff } from "./civitai-actions";
import { Comments } from "./civitai-comments";
import { useInstall } from "./civitai-install";
import { ListPicker, useSaved } from "./civitai-lists";
import { mediaFirst, mediaImports, modelOffer } from "./civitai-menu";
import type { Mine } from "./civitai-mine";
import { installable, showOnly, typeName } from "./civitai-options";
import { Recipe } from "./civitai-recipe";
import { shownUrl } from "./civitai-viewer";
import { useCivitaiModel, useCivitaiSavedMedia } from "./queries";

const scan = (f: CivitaiModelFile) =>
  f.pickleScanResult === "Danger" || f.virusScanResult === "Danger"
    ? "Flagged by Scan"
    : f.pickleScanResult === "Success" && f.virusScanResult === "Success"
      ? "Scanned"
      : "Not Scanned";

/** A model to open, at one of its versions if named; `seed` is what its listing already holds. */
export type Opened = {
  id: number;
  name: string;
  version?: number;
  /** The picture or video of that version it shows, none for its first. */
  sample?: number;
  seed?: Model;
  /** Opened from another item, which closing it returns to. */
  stepped?: boolean;
};
type Props = {
  open: Opened;
  mine: Mine;
  handoff: Handoff;
  /** Opens a model a sample was made with, at a version. */
  onModel: (id: number, version: number, name: string) => void;
  /** Called with the version chosen and the sample stepped to, which `open` then holds. */
  onShow: (at: { version?: number; sample?: number }) => void;
  /** Closes it as a listing it leads to opens. */
  onLeave: () => void;
  onClose: () => void;
};

/** A model as it stands here: the version shown, what this Studio has of it and what it can do. */
function useModelPage(props: Props) {
  const model = useCivitaiModel(() => props.open.id),
    saved = useSaved(),
    me = useMe(),
    installs = useInstalls();
  const m = () => ready(model) ?? props.open.seed;
  const version = createMemo(() => props.open.version);
  const versions = () => m()?.modelVersions ?? [];
  const current = () => civitaiVersion(versions(), props.mine.takers, version());
  /** Another version of the same base model that is installed, which an update replaces. */
  const older = () =>
    versions().find(
      (v) =>
        v.id !== current()?.id &&
        v.baseModel === current()?.baseModel &&
        props.mine.lora(v.libraryId)?.installed,
    );
  /** A version this Studio already has, as its tiles say it. */
  const inLibrary = (v?: { libraryId?: string; imported: boolean }) =>
    props.mine.lora(v?.libraryId)?.installed ? "Installed" : v?.imported && "In Library";
  const ref = () => ({
    kind: "model" as const,
    id: props.open.id,
    name: m()?.name ?? "Model",
  });
  /** Whether a version runs on a model Studio has. */
  const works = (v?: { baseModel: string }) =>
    m() && v ? props.mine.works(m()!.type, [v.baseModel]) : undefined;
  return {
    model,
    m,
    works,
    versions,
    current,
    version,
    setVersion: (version: number) => props.onShow({ version, sample: undefined }),
    older,
    inLibrary,
    ref,
    admin: () => isAdmin(me),
    install: useInstall(
      () => current()?.id,
      () => older()?.libraryId,
    ),
    file: () => current()?.files?.find((f) => f.install),
    saved,
    /** The installed version's Library record. */
    installed: () => (props.mine.lora(current()?.libraryId)?.installed ? current()!.libraryId : ""),
    canInstall: () =>
      !!m() && installable(m()!.type) && installs() && !!current() && !current()!.earlyAccess,
    /** What runs it here, or that nothing does. */
    runs: () => {
      const served = props.mine.served(props.open.id);
      if (served) return `Running here as ${served}`;
      const takers = new Set(props.mine.takers(current()?.baseModel ?? "").map((t) => t.name));
      if (!takers.size || !installable(m()!.type)) return works(current());
      return `Works with ${takers.size > 2 ? count(takers.size, "model") : [...takers].join(" & ")}`;
    },
    inLibraryPage: (id: string) => props.handoff.inLibrary(id),
    /** Use in Composer for the version installed here, or the older one it would replace. */
    use: () =>
      props.handoff.useLora(
        props.mine.lora(current()?.libraryId)?.installed
          ? current()!.libraryId
          : older()?.libraryId,
      ),
    page: () =>
      civitaiPage(m()!.source ?? `https://civitai.com/models/${props.open.id}`, m()!.nsfw),
    leave: (patch: Parameters<typeof showOnly>[0]) => {
      props.onLeave();
      showOnly(patch);
    },
  };
}
type Page = ReturnType<typeof useModelPage>;

/**
 * A model in the viewer, as a post or an image opens: its version's pictures and videos to step
 * through, with the Details of the model or of the one shown beside them. One without pictures shows
 * its Details in a sheet.
 */
export function CivitaiModel(props: Props) {
  const page = useModelPage(props);
  createEffect(
    () => page.model.isError && !props.open.seed,
    (failed) => {
      if (!failed) return;
      toast.error("Couldn't open that model.");
      props.onClose();
    },
  );
  const samples = () => page.current()?.images ?? [];
  // Read with the model, so a sample's prompt is there to use.
  const full = useCivitaiSavedMedia(() => samples().flatMap((i) => (i.id ? [i.id] : [])));
  const items = createMemo((): ExternalItem[] =>
    samples().map((i) => ({
      key: `${page.current()!.id} ${i.url}`,
      kind: i.type === "video" ? "video" : "image",
      url: shownUrl(i, i.type === "video"),
      thumbnail: i.thumbnail,
      width: i.width,
      height: i.height,
      title: page.m()!.name,
      subtitle: () => {
        const model = page.m()!;
        const ver = page.current()!;
        const downloads = model.stats?.downloadCount ?? 0;
        const likes = model.stats?.thumbsUpCount ?? 0;
        return (
          <>
            <span class="min-w-0 truncate">
              {[typeName(model.type), ver.baseModel].filter(Boolean).join(" ")}
            </span>
            <Show when={downloads > 0}>
              <span class="inline-flex shrink-0 items-center gap-0.5" title="Downloads">
                <Icon of={Download} class="size-3" />
                {compact(downloads)}
              </span>
            </Show>
            <Show when={likes > 0}>
              <span class="inline-flex shrink-0 items-center gap-0.5" title="Likes">
                <Icon of={ThumbsUp} class="size-3" />
                {compact(likes)}
              </span>
            </Show>
          </>
        );
      },
    })),
  );
  // Kept here, so stepping through the samples stays on the side chosen.
  const [side, setSide] = createSignal<"model" | "sample">("model");
  const hides = useHides("civitai");
  /** A sample as Civitai lists it, with its prompt and settings, once read. */
  const sampleAt = (i: number) => {
    const id = samples()[i]?.id;
    return id ? ready(full)?.find((x) => x.id === id) : undefined;
  };
  createEffect(
    () =>
      sampleAt(
        Math.max(
          0,
          samples().findIndex((s) => s.id && s.id === props.open.sample),
        ),
      ),
    (item) => props.handoff.readAhead(item),
  );
  const offer = (i: number): Offer => {
    const sample = sampleAt(i);
    return modelOffer(page.m()!, {
      handoff: props.handoff,
      saved: page.saved,
      hides,
      onLeave: props.onLeave,
      // The viewer bar holds the shown sample's image/video actions; Install/Update lives in Details' pinned version footer.
      lead: sample ? mediaFirst(sample, props.handoff) : [],
      imports: sample ? mediaImports(sample, props.handoff, ready(full)) : [],
      version: page.current(),
      onMore: (tab) =>
        page.leave({
          tab,
          version: { id: page.current()!.id, name: `${page.m()!.name} ${page.current()!.name}` },
        }),
      usePrompt: sample?.generation?.prompt ? () => props.handoff.usePrompt(sample) : undefined,
    });
  };
  return (
    <Show
      when={items().length}
      fallback={
        <Sheet
          open={!!page.m()}
          onOpenChange={(o) => !o && props.onClose()}
          title={page.m()?.name ?? "Model"}
          placement="right"
          tall
          footer={
            <Show when={page.m()}>
              <ModelVersion page={page} />
              <SheetBar offer={offer(0)} />
            </Show>
          }
        >
          <Show when={page.m()}>
            <ModelDetails page={page} />
          </Show>
        </Sheet>
      }
    >
      <ExternalViewer
        items={items()}
        start={Math.max(
          0,
          samples().findIndex((s) => s.id && s.id === props.open.sample),
        )}
        strip
        onChange={(i) =>
          props.onShow({ version: page.version(), sample: i ? samples()[i]?.id : undefined })
        }
        onClose={props.onClose}
        offer={offer}
        details={(i) => (
          <>
            <Segmented
              label="Details Of"
              class="mb-2 w-full"
              value={side()}
              onChange={setSide}
              options={[
                { value: "model", label: "Model" },
                { value: "sample", label: items()[i]?.kind === "video" ? "Video" : "Image" },
              ]}
            />
            <Show when={side() === "sample"} fallback={<ModelDetails page={page} />}>
              <Show
                when={sampleAt(i)}
                fallback={
                  samples()[i]?.id && full.isPending ? (
                    <LoadingState label="Loading" />
                  ) : (
                    <Empty>Not Listed by Civitai</Empty>
                  )
                }
              >
                {(sample) => (
                  <Recipe
                    item={sample()}
                    mine={props.mine}
                    onModel={(id, version, name) => {
                      if (id !== props.open.id) return props.onModel(id, version, name);
                      page.setVersion(version);
                      setSide("model");
                    }}
                    onLeave={props.onLeave}
                  />
                )}
              </Show>
            </Show>
          </>
        )}
        detailActions={() => <ModelVersion page={page} />}
      />
    </Show>
  );
}

/**
 * A model's Details, in the gallery viewer's order: its name, what it is, its figures, description
 * and tags, its trigger words, then where it came from, its collections, the shown version's facts
 * and its comments; the version is picked in the bar pinned under them.
 * Its files' names and hashes show only to an administrator.
 */
function ModelDetails(props: { page: Page }) {
  const p = () => props.page;
  const m = () => props.page.m()!;
  const creator = () => m().creator?.username;
  return (
    <div class="space-y-3">
      <TitleSection title={m().name}>
        <Show when={creator()}>
          <p>
            <TextLink
              class="font-medium text-muted hover:text-foreground"
              onClick={() => p().leave({ tab: "models", creator: creator() })}
            >
              by {creator()}
            </TextLink>
          </p>
        </Show>
        <p class="text-muted">
          {[typeName(m().type), p().current()?.baseModel, p().runs()].filter(Boolean).join(" · ")}
        </p>
        <p class="text-muted tabular-nums">
          {[
            // Short, as Reddit's scores: "1.2K downloads".
            m().stats && `${compact(m().stats!.downloadCount)} downloads`,
            m().stats && `${compact(m().stats!.thumbsUpCount)} likes`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <Show when={m().description}>
          <LongText of={m().id} class="mt-2 text-muted">
            <Markdown text={m().description!} />
          </LongText>
        </Show>
        <Show when={m().tags?.length}>
          <div class="mt-2">
            <TagList
              items={m().tags!.toSorted(collate)}
              of={m().id}
              class="gap-1.5 pointer-coarse:gap-y-3"
            >
              {(t) => (
                <Chip size="sm" onClick={() => p().leave({ tab: "models", tag: t })}>
                  <span class="truncate">{t}</span>
                </Chip>
              )}
            </TagList>
          </div>
        </Show>
      </TitleSection>
      <Show when={p().current()?.trainedWords?.length}>
        <DetailSection
          title="Trigger Words"
          copy={{
            text: p().current()!.trainedWords!.join(", "),
            label: "Copy Trigger Words",
          }}
        >
          <div class="flex flex-wrap gap-2">
            <For each={p().current()!.trainedWords}>
              {(w) => (
                <CopyButton
                  text={w}
                  label={w}
                  variant="secondary"
                  class="h-auto! max-w-full min-w-0 py-1.5 text-left whitespace-normal"
                >
                  <span class="min-w-0 break-words">{w}</span>
                </CopyButton>
              )}
            </For>
          </div>
        </DetailSection>
      </Show>
      <FactSection
        title="Origin"
        rows={[
          [
            "From",
            "Civitai",
            {
              href: p().page(),
              title: "Open on Civitai",
              open: () => void open(p().page(), "_blank", "noreferrer"),
            },
          ],
        ]}
      />
      <Show when={p().saved.liked([p().ref()])}>
        <DetailSection title="Collections">
          <ListPicker item={p().ref()} />
        </DetailSection>
      </Show>
      <FactSection
        collapsible
        summary={p().current()?.name}
        title="Version"
        rows={[
          ["Base Model", p().current()?.baseModel],
          ["Licence", m().licence ?? "No Restrictions Listed"],
          [
            "Published",
            p().current()?.publishedAt && dayLabel(Date.parse(p().current()!.publishedAt!)),
          ],
          ["Scan", p().file() && scan(p().file()!)],
          [
            "Size",
            p().file() &&
              [bytes(p().file()!.sizeKB * 1024), p().file()!.metadata.format]
                .filter(Boolean)
                .join(" · "),
          ],
        ]}
      >
        {/* Names and hashes are for an administrator: the file once, or each of several with its size. */}
        <Show when={p().admin() && p().current()?.files}>
          {(files) => (
            <For each={files()} keyed={(f) => f.name}>
              {(f) => (
                <p class="pt-1 text-sm break-all">
                  {f().name}
                  <span class="text-muted">
                    {[files().length > 1 && bytes(f().sizeKB * 1024), f().hashes.SHA256]
                      .filter(Boolean)
                      .map((x) => ` · ${x}`)
                      .join("")}
                  </span>
                </p>
              )}
            </For>
          )}
        </Show>
      </FactSection>
      <Comments kind="model" id={p().ref().id} />
    </div>
  );
}

/**
 * The version's summary, picker and action, pinned together under Details: Install or Update, else
 * Use in Composer, with Show in Library beside it for an administrator.
 */
function ModelVersion(props: { page: Page }) {
  const p = () => props.page;
  const state = () => p().install.download()?.state;
  const summary = () =>
    [
      p().current()?.baseModel,
      p().file() &&
        [bytes(p().file()!.sizeKB * 1024), p().file()!.metadata.format].filter(Boolean).join(" · "),
      p().file() && scan(p().file()!) === "Flagged by Scan" ? "Flagged by Scan" : "",
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <Show when={p().m()}>
      <div class="w-full space-y-2">
        <Show when={summary()}>
          {(line) => <p class="text-xs text-muted tabular-nums">{line()}</p>}
        </Show>
        <Show when={!p().installed() && p().canInstall() && p().older()}>
          {(old) => <p class="text-xs text-muted">{`Updating replaces ${old().name}.`}</p>}
        </Show>
        <Show when={p().install.download()?.state !== "cancelled" && p().install.download()}>
          {(d) => (
            <div class="space-y-1">
              <Show when={d().state === "downloading" && d().total}>
                <Progress value={p().install.percent()} label={`Downloading ${p().m()!.name}`} />
              </Show>
              <p class={["text-xs tabular-nums", d().error ? "text-danger" : "text-muted"]}>
                {d().error ??
                  (d().state === "done"
                    ? "Downloaded. Adding to Library…"
                    : d().state === "queued"
                      ? "Waiting to download…"
                      : d().reconnecting
                        ? "Reconnecting…"
                        : d().total
                          ? `${bytes(d().received)} of ${bytes(d().total!)}`
                          : bytes(d().received))}
              </p>
            </div>
          )}
        </Show>
        <div class="flex items-center gap-2">
          <Select
            hideLabel
            label="Version"
            class="min-w-0 flex-1"
            value={String(p().current()?.id ?? "")}
            options={p()
              .versions()
              .map((v) => ({
                value: String(v.id),
                label: v.name,
                description: [v.baseModel, p().inLibrary(v) || p().works(v)]
                  .filter(Boolean)
                  .join(" · "),
              }))}
            onChange={(v) => p().setVersion(Number(v))}
          />
          <Show
            when={p().installed() || !p().canInstall()}
            fallback={
              <Button
                variant="primary"
                class="shrink-0"
                pending={p().install.running() || state() === "done"}
                onClick={p().install.start}
              >
                <Icon of={Download} />
                {p().older() ? "Update" : "Install"}
              </Button>
            }
          >
            <Show when={p().admin() && p().installed()}>
              {(id) => (
                <Button
                  variant="secondary"
                  class="shrink-0"
                  label={p().use() ? "Show in Library" : undefined}
                  onClick={() => p().inLibraryPage(id())}
                >
                  <Icon of={Library} />
                  <Show when={!p().use()}>Show in Library</Show>
                </Button>
              )}
            </Show>
            <Show
              when={p().use()}
              fallback={
                <Show when={!(p().admin() && p().installed()) && p().inLibrary(p().current())}>
                  {(label) => (
                    <span class="flex shrink-0 items-center gap-1 text-xs text-muted">
                      <Icon of={Check} class="size-3.5" />
                      {label()}
                    </span>
                  )}
                </Show>
              }
            >
              <Button variant="primary" class="shrink-0" onClick={() => p().use()?.()}>
                <Icon of={WandSparkles} />
                Use in Composer
              </Button>
            </Show>
          </Show>
        </div>
      </div>
    </Show>
  );
}
