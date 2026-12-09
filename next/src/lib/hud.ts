/** A small overlay with FPS, the worst frame in the last 2 s, long tasks and the last tap-to-paint delay. */
export function startHud() {
  const el = document.createElement("div");
  el.className =
    "pointer-events-none fixed top-[max(0.25rem,env(safe-area-inset-top))] left-1 z-[100] rounded-md bg-black/75 px-2 py-1 font-mono text-[11px] leading-tight text-white tabular-nums whitespace-pre";
  document.body.append(el);
  const frames: number[] = [];
  let longTasks = 0,
    tap = "–",
    raf = 0,
    prev = performance.now(),
    painted = 0;
  const observer = PerformanceObserver.supportedEntryTypes?.includes("longtask")
    ? new PerformanceObserver((l) => {
        longTasks += l.getEntries().length;
      })
    : undefined;
  observer?.observe({ type: "longtask" });
  // Double rAF: the second callback runs after the frame that painted the tap's result.
  const onDown = (e: PointerEvent) =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        tap = `${Math.round(performance.now() - e.timeStamp)}ms`;
      }),
    );
  addEventListener("pointerdown", onDown, { capture: true, passive: true });
  const loop = (now: number) => {
    frames.push(now - prev);
    prev = now;
    let sum = 0,
      i = frames.length;
    while (i-- && sum < 2000) sum += frames[i];
    frames.splice(0, i + 1);
    if (now - painted > 250) paint((painted = now));
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  const paint = (_: number) => {
    let sum = 0,
      n = 0;
    for (let i = frames.length - 1; i >= 0 && sum < 1000; i--, n++) sum += frames[i];
    el.textContent = `${Math.round((n * 1000) / Math.max(sum, 1))} fps  worst ${Math.round(Math.max(0, ...frames))}ms\nlong tasks ${observer ? longTasks : "n/a"}  tap ${tap}`;
  };
  return () => {
    cancelAnimationFrame(raf);
    observer?.disconnect();
    removeEventListener("pointerdown", onDown, { capture: true });
    el.remove();
  };
}
