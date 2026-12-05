import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { LoadingState } from "../../ui/LoadingState";
import { closingPopup } from "../../ui/popupClicks";
import type { useSwipe } from "../../ui/useSwipe";
import { useVideoSound } from "./useVideoSound";
import { type PlaybackFailure, playVideo, useVideoFrame, videoLifecycle } from "./videoPlayback";
import { VideoControls, VideoPlayButton } from "./VideoPlayButton";
import { VideoProgress } from "./VideoProgress";

import classes from "./MediaViewer.module.css";

/**
 * The opened video reveals its progress when the pointer moves over or taps it.
 * On phones a tap on the video also cycles the viewer chrome.
 */
export function ViewerVideo({
  id,
  src,
  poster,
  width,
  height,
  swipe,
  onTap,
  hideControls,
  onDisplayed,
}: {
  /** The item's id, so Reference in Composer finds the frame showing. */
  id: string;
  src: string;
  /** Its still, shown until the first frame plays (iOS shows nothing before then). */
  poster?: string;
  width?: number;
  height?: number;
  swipe: ReturnType<typeof useSwipe>["handlers"];
  onTap?: () => void;
  hideControls?: boolean;
  onDisplayed?: () => void;
}) {
  const { muted, setMuted, onVolumeChange } = useVideoSound(hideControls);
  const player = useRef<HTMLVideoElement>(null);
  const [video, setVideo] = useState<HTMLVideoElement>();
  const [playback, setPlayback] = useState<HTMLDivElement | null>(null);
  useVideoFrame(video, playback);
  const [showProgress, setShowProgress] = useState(false);
  const [playbackFailure, setPlaybackFailure] = useState<PlaybackFailure>();
  const [silent, setSilent] = useState(false);
  const silentFallback = useRef(false);
  const [paused, setPaused] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const stopPlayback = useRef<() => void>(undefined);
  const preferredMute = useRef(muted);
  preferredMute.current = muted;
  const attach = useCallback((media: HTMLVideoElement | null) => {
    if (!media) return;
    player.current = media;
    setVideo(media);
    const release = videoLifecycle(media);
    return () => {
      player.current = null;
      release();
    };
  }, []);
  const play = useCallback((soundOff = preferredMute.current) => {
    const media = player.current;
    if (!media) return;
    stopPlayback.current?.();
    silentFallback.current = false;
    setSilent(false);
    media.muted = soundOff;
    stopPlayback.current = playVideo(media, setPlaybackFailure, (value) => {
      silentFallback.current = value;
      setSilent(value);
    });
  }, []);
  // WebKit grants audible playback to the element, so reuse the player when changing clips.
  useLayoutEffect(() => {
    setPlaybackFailure(undefined);
    setWaiting(true);
    setPaused(false);
    play();
    return () => stopPlayback.current?.();
  }, [id, src, play]);
  // Media alone opens on a tap or key, which lets the sound autoplay withheld start.
  useEffect(() => {
    if (
      hideControls &&
      !muted &&
      playbackFailure !== "media" &&
      (silentFallback.current || playbackFailure === "autoplay")
    )
      play(false);
  }, [hideControls, muted, playbackFailure, play]);
  const hide = useRef(0);
  useEffect(() => () => clearTimeout(hide.current), []);
  const reveal = () => {
    setShowProgress(true);
    clearTimeout(hide.current);
    hide.current = window.setTimeout(() => setShowProgress(false), 2500);
  };
  const tap = () => {
    if (!playbackFailure && !closingPopup()) onTap?.();
    reveal();
  };
  return (
    <>
      <video
        ref={attach}
        muted={muted}
        onVolumeChange={(event) => {
          if (silentFallback.current) {
            if (event.currentTarget.muted) return;
            silentFallback.current = false;
            setSilent(false);
          }
          onVolumeChange(event);
        }}
        onLoadedData={() => {
          setWaiting(false);
          onDisplayed?.();
        }}
        onWaiting={(event) => {
          if (!event.currentTarget.paused) setWaiting(true);
        }}
        onPlaying={() => {
          setWaiting(false);
          setPlaybackFailure(undefined);
        }}
        onError={(event) => {
          if (event.currentTarget.error) setPlaybackFailure("media");
        }}
        onPlay={() => setPaused(false)}
        onPause={() => {
          setPaused(true);
          setWaiting(false);
        }}
        data-media-id={id}
        src={src}
        poster={poster}
        width={width}
        height={height}
        // Generated clips are short, so they repeat like a live photo.
        loop
        playsInline
        className={classes.video}
        style={
          width && height
            ? {
                width: `min(${width}px, 100cqw, calc(100cqh * ${width / height}))`,
                aspectRatio: width / height,
              }
            : undefined
        }
        onPointerMove={(event) => {
          if (event.pointerType !== "touch") reveal();
          swipe.onPointerMove(event);
        }}
        onPointerCancel={swipe.onPointerCancel}
        onPointerDown={swipe.onPointerDown}
        onPointerUp={(event) => {
          if (
            swipe.onPointerUp(event) ||
            (onTap && event.pointerType === "mouse" && event.button === 0)
          )
            tap();
        }}
        onFocus={reveal}
        onClick={(event) => event.stopPropagation()}
      />
      {waiting && !playbackFailure && (
        <div className={classes.videoLoading}>
          <LoadingState label="Loading Video" fill />
        </div>
      )}
      {(playbackFailure === "media" || (hideControls && playbackFailure === "autoplay")) && (
        <VideoPlayButton
          {...swipe}
          retry={playbackFailure === "media"}
          play={() => {
            if (playbackFailure === "media") {
              player.current?.load();
              setPlaybackFailure(undefined);
            }
            play();
          }}
        />
      )}
      {!hideControls && (
        <div
          ref={setPlayback}
          className={classes.playback}
          data-progress-hidden={(!showProgress && !playbackFailure) || undefined}
          onFocus={reveal}
          onPointerMove={(event) => {
            if (event.pointerType !== "touch") reveal();
          }}
        >
          <VideoProgress video={video} className={classes.playbackProgress} />
          <VideoControls
            paused={paused || Boolean(playbackFailure)}
            onPlayPause={() => {
              const media = player.current;
              if (media?.paused || playbackFailure) play();
              else media?.pause();
            }}
            muted={muted || silent}
            onSound={() => {
              const soundOff = !(muted || silent);
              setMuted(soundOff);
              if (!soundOff) play(false);
              else if (player.current) player.current.muted = true;
            }}
          />
        </div>
      )}
    </>
  );
}
