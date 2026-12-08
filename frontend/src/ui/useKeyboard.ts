import { type RefObject, useEffect, useEffectEvent, useState } from "react";

import { usePhone } from "./usePhone";

import surfaces from "../theme/surfaces.module.css";

/**
 * While `active`, follows the visual viewport: how far it sits from the layout viewport's top (iOS
 * scrolls the page to the focused text) and how much of the layout viewport's bottom lies below it,
 * behind the keyboard. A full-screen phone `surface` being typed into moves down by `top` instead,
 * so `inset` is how much of the moved surface lies below it, even before the surface mounts. The
 * page returns where it was afterwards, unless `restore` is off for a page that keeps its own
 * place, as a chat thread follows its newest message.
 */
export function useKeyboard(
  active: boolean,
  surface?: RefObject<HTMLElement | null>,
  restore = true,
) {
  const [keyboard, setKeyboard] = useState({ top: 0, inset: 0 });
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const scrolled = window.scrollY;
    const resize = () => {
      const below = surface
        ? (surface.current?.clientHeight || window.innerHeight) - viewport.height
        : window.innerHeight - viewport.height - viewport.offsetTop;
      setKeyboard({ top: viewport.offsetTop, inset: Math.max(0, below) });
    };
    resize();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
      setKeyboard({ top: 0, inset: 0 });
      if (restore && window.scrollY !== scrolled) window.scrollTo({ top: scrolled });
    };
  }, [active, surface, restore]);
  return keyboard;
}

/**
 * Calls `onDrop` once the keyboard, having risen while `active`, drops again while its text keeps
 * focus (Android's Back): the gap between the window and the visible viewport, which a keyboard
 * opens by several hundred pixels, closes. A browser's toolbar folding away above the keyboard or
 * iOS scrolling to the text changes the gap far less, so neither reads as the keyboard dropping.
 */
export function useKeyboardDrop(active: boolean, onDrop: () => void) {
  const drop = useEffectEvent(onDrop);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    let risen = false;
    const resize = () => {
      const gap = window.innerHeight - viewport.height;
      if (gap > 200) risen = true;
      // A keyboard dropping because its text lost focus, such as to a tool's menu, is not Back.
      else if (risen && gap < 100 && document.activeElement?.matches("input, textarea")) drop();
    };
    viewport.addEventListener("resize", resize);
    return () => viewport.removeEventListener("resize", resize);
  }, [active]);
}

/**
 * While `active`, the visual viewport within the layout viewport: the room a popup has above the
 * keyboard and a browser's toolbars. A surface that takes the whole screen follows only `resize`
 * (`pans` false): following each pan of the visual viewport lags it by a frame and shakes.
 */
export function useVisibleRect(active: boolean, pans = true) {
  const [rect, setRect] = useState<{ x: number; y: number; width: number; height: number }>();
  if (!active && rect) setRect(undefined);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const resize = () =>
      setRect({
        x: viewport.offsetLeft,
        y: viewport.offsetTop,
        width: viewport.width,
        height: viewport.height,
      });
    resize();
    viewport.addEventListener("resize", resize);
    if (pans) viewport.addEventListener("scroll", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
    };
  }, [active, pans]);
  return rect;
}

/** While `active`, the owner of the focused field, or false for a field it does not own. */
export function useTypingIn<T>(active: boolean, ownerOf: (field: Element) => T | false) {
  const [typing, setTyping] = useState<T | false>(false);
  if (!active && typing !== false) setTyping(false);
  const owner = useEffectEvent(ownerOf);
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const check = () => {
      const field = document.activeElement;
      setTyping(field?.matches("input, textarea") ? owner(field) : false);
    };
    // Moving between fields blurs one before focusing the next; check once focus has settled.
    const settled = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(check);
    };
    check();
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", settled);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", check);
      document.removeEventListener("focusout", settled);
    };
  }, [active]);
  return typing;
}

/**
 * While a phone types in a centred dialog or chip sheet, fit that dialog above the keyboard through
 * the root's keyboard insets, which the theme's dialog layout reads. The full-screen text editor
 * follows the viewport itself.
 */
export function DialogKeyboard() {
  const typing = useTypingIn(
    usePhone(),
    (field) =>
      !!field.closest(`.${surfaces.dialogContent}:not([data-full-screen]), [data-chip-popup]`),
  );
  const keyboard = useKeyboard(typing);
  useEffect(() => {
    if (!typing) return;
    const root = document.documentElement.style;
    root.setProperty("--studio-keyboard-top", `${keyboard.top}px`);
    root.setProperty("--studio-keyboard-inset", `${keyboard.inset}px`);
    return () => {
      root.removeProperty("--studio-keyboard-top");
      root.removeProperty("--studio-keyboard-inset");
    };
  }, [typing, keyboard.top, keyboard.inset]);
  return null;
}
