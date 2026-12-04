import { useLayoutEffect, useRef } from "react";

import { concepts } from "@/flows/registry";
import { back, Button, IconButton, Menu, navigate, Surface, TopBar } from "@/kit";
import { useRoute } from "@/platform/router";

import styles from "./ComparePage.module.css";

const TARGETS = [
  { id: "/", label: "Spaces" },
  { id: "/kit", label: "Kit" },
  ...concepts.map((concept) => ({
    id: concept.path,
    label: `${concept.flow} ${concept.id.toUpperCase()}: ${concept.title}`,
  })),
];

/** Two concepts side by side in phone-sized frames, scaled to fit the window. */
export default function ComparePage() {
  const { params } = useRoute();
  const sides = [params.get("a") ?? "/", params.get("b") ?? "/kit"];
  const stage = useRef<HTMLDivElement>(null);

  // Scaled before first paint, then on resize, so the frames never jump.
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const fit = () => {
      const style = getComputedStyle(element);
      const width = Number.parseFloat(style.getPropertyValue("--phone-width"));
      const height = Number.parseFloat(style.getPropertyValue("--phone-height"));
      const gap = Number.parseFloat(style.columnGap) || 0;
      const box = {
        height: element.clientHeight - Number.parseFloat(style.paddingBlockStart) * 2,
        width: element.clientWidth - Number.parseFloat(style.paddingInlineStart) * 2 - gap,
      };
      const scale = Math.min(1, box.height / height, box.width / 2 / width);
      element.style.setProperty("--frame-scale", scale.toFixed(3));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const choose = (side: number, target: string) => {
    const next = new URLSearchParams({ a: sides[0] ?? "/", b: sides[1] ?? "/kit" });
    next.set(side === 0 ? "a" : "b", target);
    navigate(`/compare?${next}`);
  };

  return (
    <Surface
      label="Compare"
      top={
        <TopBar
          actions={sides.map((side, index) => (
            <Menu
              actions={TARGETS.map((target) => ({ id: target.id, label: target.label }))}
              key={index}
              onAction={(target) => choose(index, target)}
            >
              <Button>{TARGETS.find((target) => target.id === side)?.label ?? side}</Button>
            </Menu>
          ))}
          leading={<IconButton icon="back" label="Back" onPress={() => back()} />}
          title="Compare"
        />
      }
    >
      <div className={styles.stage} ref={stage}>
        {sides.map((side, index) => (
          <div className={styles.slot} key={`${index}-${side}`}>
            <iframe
              className={styles.frame}
              src={side}
              title={`Concept ${index === 0 ? "A" : "B"}`}
            />
          </div>
        ))}
      </div>
    </Surface>
  );
}
