import { Bookmark, Check, Download, ExternalLink, Library } from "lucide";
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";

import type { CivitaiModel as Model, CivitaiModelFile } from "../../api/types.gen";
import { bytes, compact, count, dayLabel } from "../../lib/format";
import { collate } from "../../lib/sort";
import { useCivitaiModel, useCivitaiSavedMedia } from "../../queries/civitai";
import { ready } from "../../queries/client";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { CopyButton } from "../../ui/copy-button";
import { DetailSection } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { LongText } from "../../ui/long-text";
import { Markdown } from "../../ui/markdown";
import { Progress } from "../../ui/progress";
import { Facts } from "../../ui/row";
import { Select } from "../../ui/select";
import { Sheet } from "../../ui/sheet";
import { TagList } from "../../ui/tag-list";
import { toast } from "../../ui/toast";
import { ExternalViewer, type ExternalAction, type ExternalItem } from "../browse/external-viewer";
import { useHides } from "../browse/hides";
import type { Offer } from "../browse/offer";
import { useInstalls, type Handoff } from "./civitai-actions";
import { Comments } from "./civitai-comments";
import { FollowChip } from "./civitai-following";
import { InstallButton, useInstall } from "./civitai-install";
import { civitaiPage, civitaiVersion } from "./civitai-link";
import { ListPicker, useSaved } from "./civitai-lists";
import { mediaFirst, modelOffer } from "./civitai-menu";
import type { Mine } from "./civitai-mine";
import { installable, showOnly, typeName } from "./civitai-options";
import { shownUrl } from "./civitai-viewer";

const scan = (f: CivitaiModelFile) =>
  f.pickleScanResult === "Danger" || f.virusScanResult === "Danger"
    ? "Flagged by scan"
    : f.pickleScanResult === "Success" && f.virusScanResult === "Success"
      ? "Scanned"
      : "Not scanned";

/** A model to open, at one of its versions if named; `seed` is what its listing already holds. */
export type Opened = {
  id: number;
  name: string;
  version?: number;
  seed?: Model;
  /** Opened from another item, which closing it returns to. */
  stepped?: boolean;
};
type Props = {
  open: Opened;
  mine: Mine;
  handoff: Handoff;
  onClose: () => void;
};

/** A model as it stands here: the version shown, what this Studio has of it and what it can do. */
function useModelPage(props: Props) {
  const model = useCivitaiModel(() => props.open.id),
    saved = useSaved(),
    me = useMe(),
    installs = useInstalls();
  const m = () => ready(model) ?? props.open.seed;
  const [version, setVersion] = createSignal(untrack(() => props.open.version));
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
  return {
    model,
    m,
    versions,
    current,
    setVersion,
    older,
    inLibrary,
    ref,
    admin: () => isAdmin(me),
    install: useInstall(
      () => current()?.id,
      () => older()?.libraryId,
    ),
    file: () => current()?.files?.find((f) => f.install),
    lists: saved,
    saved: () => !!saved.of(ref()),
    save: () => saved.toggle(ref()),
    /** The installed version's Library record. */
    installed: () => (props.mine.lora(current()?.libraryId)?.installed ? current()!.libraryId : ""),
    canInstall: () =>
      !!m() && installable(m()!.type) && installs() && !!current() && !current()!.earlyAccess,
    /** What runs it here, said only when something does. */
    runs: () => {
      const served = props.mine.served(props.open.id);
      if (served) return `Running here as ${served}`;
      const takers = new Set(props.mine.takers(current()?.baseModel ?? "").map((t) => t.name));
      if (!installable(m()!.type) || !takers.size) return undefined;
      return `Works with ${takers.size > 2 ? count(takers.size, "model") : [...takers].join(" & ")}`;
    },
    inLibraryPage: (id: string) => props.handoff.inLibrary(id),
    page: () =>
      civitaiPage(m()!.source ?? `https://civitai.com/models/${props.open.id}`, m()!.nsfw),
    leave: (patch: Parameters<typeof showOnly>[0]) => {
      showOnly(patch);
      props.onClose();
    },
  };
}
type Page = ReturnType<typeof useModelPage>;

/**
 * A model in the viewer, as a post or an image opens: its version's pictures and videos to step
 * through, with its Details beside them. One without pictures shows its Details in a sheet.
 */
export function CivitaiModel(props: Props) {
  const page = useModelPage(props);
  createEffect(
    () => page.model.isError && !props.open.seed,
    (failed) => {
      if (!failed) return;
      toast.error("Couldn't open that model");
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
      subtitle: [
        typeName(page.m()!.type),
        page.current()!.baseModel,
        page.m()!.creator?.username && `by ${page.m()!.creator!.username}`,
      ]
        .filter(Boolean)
        .join(" · "),
    })),
  );
  const hides = useHides("civitai");
  const offer = (i: number): Offer => {
    const id = samples()[i]?.id;
    const sample = id ? ready(full)?.find((x) => x.id === id) : undefined;
    const state = page.install.download()?.state;
    const lead: ExternalAction[] = [
      ...(page.installed()
        ? [
            {
              label: "Show in Library",
              icon: <Icon of={Library} />,
              run: () => page.inLibraryPage(page.installed()!),
            },
          ].filter(page.admin)
        : page.canInstall()
          ? [
              {
                label: page.older() ? "Update" : "Install",
                icon: <Icon of={Download} />,
                busy: page.install.running() || state === "done",
                run: page.install.start,
              },
            ]
          : []),
      ...(sample ? mediaFirst(sample, props.handoff).filter((a) => a.label === "Recreate") : []),
    ];
    return modelOffer(page.m()!, {
      handoff: props.handoff,
      saved: page.lists,
      hides,
      lead,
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
          footer={<ModelActions page={page} />}
          actions={
            <>
              <Button
                variant="ghost"
                label="Open on Civitai"
                onClick={() => open(page.page(), "_blank", "noreferrer")}
              >
                <Icon of={ExternalLink} />
              </Button>
            </>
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
        start={0}
        onClose={props.onClose}
        offer={offer}
        details={() => <ModelDetails page={page} heading />}
        detailActions={() => <ModelActions page={page} />}
      />
    </Show>
  );
}

/**
 * A model's Details: its name, what it is and its figures, its creator, description and tags, then
 * its trigger words and the shown version's facts; the version is picked in the bar pinned under them. Its files' names and hashes show only to an
 * administrator.
 */
function ModelDetails(props: { page: Page; heading?: boolean }) {
  const p = () => props.page;
  const m = () => props.page.m()!;
  return (
    <div class="flex flex-col gap-3 pb-4 text-sm select-text">
      <div>
        <Show when={props.heading}>
          <h2 class="text-base font-medium break-words">{m().name}</h2>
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
      </div>
      <Show when={m().creator}>
        {(c) => (
          <DetailSection title="Creator">
            <div class="flex flex-wrap gap-2">
              <Chip onClick={() => p().leave({ tab: "models", creator: c().username })}>
                {c().username}
              </Chip>
              <FollowChip username={c().username} />
            </div>
          </DetailSection>
        )}
      </Show>
      <Show when={m().description}>
        <DetailSection title="Description">
          <LongText of={m().id} class="text-muted">
            <Markdown text={m().description!} />
          </LongText>
        </DetailSection>
      </Show>
      <Show when={m().tags?.length}>
        <TagList items={m().tags!.toSorted(collate)}>
          {(t) => <Chip onClick={() => p().leave({ tab: "models", tag: t })}>{t}</Chip>}
        </TagList>
      </Show>
      <Show when={p().saved()}>
        <DetailSection title="Collections">
          <ListPicker refs={[p().ref()]} />
        </DetailSection>
      </Show>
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
      <DetailSection title="Version">
        <div class="tabular-nums">
          <Facts
            rows={[
              ["Base Model", p().current()?.baseModel],
              ["Licence", m().licence ?? "No restrictions listed"],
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
          />
        </div>
        {/* Names and hashes are for an administrator: the file once, or each of several with its size. */}
        <Show when={p().admin() && p().current()?.files}>
          {(files) => (
            <For each={files()} keyed={(f) => f.name}>
              {(f) => (
                <p class="pt-1 break-all">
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
      </DetailSection>
      <Comments kind="model" id={p().ref().id} />
    </div>
  );
}

/** The version, how it is installing, then Install and Save on it, pinned under a model's Details. */
function ModelActions(props: { page: Page }) {
  const p = () => props.page;
  return (
    <Show when={p().m()}>
      <div class="w-full space-y-2">
        <div class="flex items-center gap-3">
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
                description: [v.baseModel, p().inLibrary(v)].filter(Boolean).join(" · "),
              }))}
            onChange={(v) => p().setVersion(Number(v))}
          />
          <Show when={p().inLibrary(p().current())}>
            {(state) => (
              <span class="flex shrink-0 items-center gap-1 text-xs text-muted">
                <Icon of={Check} class="size-3.5" />
                {state()}
              </span>
            )}
          </Show>
        </div>
        <Show when={!p().installed() && p().canInstall() && p().older()}>
          {(old) => <p class="text-xs text-muted">{`Updating replaces ${old().name}.`}</p>}
        </Show>
        <Show when={p().install.download()}>
          {(d) => (
            <div class="space-y-1">
              <Show when={d().state === "downloading"}>
                <Progress value={p().install.percent()} label={`Downloading ${p().m()!.name}`} />
              </Show>
              <p class={["text-xs tabular-nums", d().error ? "text-danger" : "text-muted"]}>
                {d().error ??
                  (d().state === "done"
                    ? "Downloaded. Adding to Library…"
                    : `${bytes(d().received)} of ${bytes(d().total ?? 0)}`)}
              </p>
            </div>
          )}
        </Show>
        <div class="flex gap-2 *:min-w-0 *:flex-1">
          <Show
            when={p().installed()}
            fallback={
              <Show when={p().canInstall() && p().current()}>
                {(v) => (
                  <InstallButton
                    version={v().id}
                    replaces={p().older()?.libraryId}
                    label={`${p().older() ? "Update to" : "Install"} ${v().name}`}
                  />
                )}
              </Show>
            }
          >
            {(id) => (
              <Show when={p().admin()}>
                <Button variant="secondary" onClick={() => p().inLibraryPage(id())}>
                  <Icon of={Library} />
                  Show in Library
                </Button>
              </Show>
            )}
          </Show>
          <Button
            variant="secondary"
            aria-pressed={p().saved() ? "true" : "false"}
            onClick={() => p().save()}
          >
            <Icon of={Bookmark} class={{ "fill-current": p().saved() }} />
            {p().saved() ? "Saved" : "Save"}
          </Button>
        </div>
      </div>
    </Show>
  );
}
