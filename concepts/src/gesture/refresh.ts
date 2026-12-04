// ProMotion idles at 60–90 Hz unless something scrolls. While a gesture or animation holds this,
// a tiny invisible scroller smooth-scrolls back and forth so iOS keeps presenting at 120 Hz.
let holds = 0;
let element: HTMLDivElement | undefined;
let timer = 0;
let downward = false;

function scroller() {
  if (element) return element;
  element = document.createElement("div");
  element.setAttribute("aria-hidden", "true");
  Object.assign(element.style, {
    blockSize: "2px",
    inlineSize: "2px",
    insetBlockEnd: "0",
    insetInlineEnd: "0",
    opacity: "0.01",
    overflow: "hidden scroll",
    pointerEvents: "none",
    position: "fixed",
    scrollbarWidth: "none",
  });
  const track = document.createElement("div");
  track.style.blockSize = "100000px";
  element.append(track);
  document.body.append(element);
  return element;
}

function step() {
  if (holds === 0) return;
  downward = !downward;
  scroller().scrollTo({ behavior: "smooth", top: downward ? 99_000 : 0 });
  timer = window.setTimeout(step, 400);
}

/** Holds the display at its highest refresh rate until the returned release is called. */
export function holdHighRefresh() {
  holds += 1;
  if (holds === 1) step();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    if (holds > 0) return;
    clearTimeout(timer);
    const el = scroller();
    el.scrollTo({ behavior: "instant", top: el.scrollTop });
  };
}
