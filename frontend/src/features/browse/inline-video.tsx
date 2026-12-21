import { Maximize2, Play } from "lucide";
import { createSignal, onCleanup, onSettled, Show, untrack } from "solid-js";

import { saveSound, sound } from "../../lib/sound";
import { Icon } from "../../ui/icon";
import { VideoControls } from "../../ui/video-controls";

/** The one video playing in a card, so starting another stops it. */
const [playing, setPlaying] = createSignal<string | undefined>(undefined, { ownedWrite: true });

/**
 * A video in a card: its poster with Play, which plays it in place with the viewer's controls and
 * mute; one plays at a time and stops once scrolled away. `onExpand` opens it in the viewer.
 */
export function InlineVideo(props: {
  key: string;
  file: string;
  /** Its HLS playlist, played where the browser can. */
  stream?: string;
  poster?: string;
  onExpand: (e: MouseEvent) => void;
}) {
  const on = () => playing() === props.key;
  return (
    <>
      <Show
        when={on()}
        fallback={
          <button
            type="button"
            aria-label="Play"
            class="absolute inset-0 grid cursor-pointer place-items-center outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
            onClick={() => setPlaying(props.key)}
          >
            <span class="grid size-14 place-items-center rounded-full bg-scrim text-on-media">
              <Icon of={Play} class="size-6 fill-current" />
            </span>
          </button>
        }
      >
        <Player file={props.file} stream={props.stream} poster={props.poster} key={props.key} />
      </Show>
      <button
        type="button"
        aria-label="Open in Viewer"
        title="Open in Viewer"
        class="absolute top-0 right-0 grid size-11 cursor-pointer place-items-center text-on-media outline-none [&>span]:focus-visible:ring-2 [&>span]:focus-visible:ring-focus"
        onClick={(e: MouseEvent) => {
          setPlaying(undefined);
          props.onExpand(e);
        }}
      >
        <span class="grid size-8 place-items-center rounded-full bg-scrim">
          <Icon of={Maximize2} class="size-4" />
        </span>
      </button>
    </>
  );
}

function Player(props: { key: string; file: string; stream?: string; poster?: string }) {
  const v = document.createElement("video");
  // Made once, as the post it plays is.
  const at = untrack(() => ({ file: props.file, stream: props.stream, poster: props.poster }));
  const native = !!at.stream && !!v.canPlayType("application/vnd.apple.mpegurl");
  Object.assign(v, {
    src: native ? at.stream : at.file,
    poster: at.poster ?? "",
    muted: sound.muted,
    loop: true,
    playsInline: true,
    preload: "auto",
  });
  v.className = "absolute inset-0 size-full object-contain";
  // A tap on the picture pauses or plays it.
  v.addEventListener("click", () => (v.paused ? void v.play().catch(() => {}) : v.pause()));
  onSettled(() => {
    void v.play().catch(() => {});
    // Half out of sight, as a card scrolls away or its gallery pages on, it stops.
    const watch = new IntersectionObserver(
      ([e]) => e && e.intersectionRatio < 0.5 && playing() === props.key && setPlaying(undefined),
      { threshold: 0.5 },
    );
    watch.observe(v);
    return () => watch.disconnect();
  });
  // The player goes with it, so a scrolled-past video holds no connection.
  onCleanup(() => {
    v.pause();
    v.removeAttribute("src");
    v.load();
  });
  return (
    <>
      {v}
      <VideoControls
        video={v}
        muted={sound.muted}
        onMute={(muted) => saveSound({ muted })}
        seek
        class="absolute inset-x-0 bottom-0 bg-linear-to-t from-shade/50 to-transparent px-1 text-on-media"
      />
    </>
  );
}
