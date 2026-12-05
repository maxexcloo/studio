// Loads Base UI's popover after the first paint, before anyone can open it.
import { type ComponentProps, lazy, Suspense } from "react";

type Base = typeof import("./popover-base");
const load = () => import("./popover-base");
const Root = lazy(() => load().then((module) => ({ default: module.Popover })));
const Content = lazy(() => load().then((module) => ({ default: module.PopoverContent })));
const Trigger = lazy(() => load().then((module) => ({ default: module.PopoverTrigger })));

export function Popover(props: ComponentProps<Base["Popover"]>) {
  return (
    <Suspense fallback={null}>
      <Root {...props} />
    </Suspense>
  );
}

export const PopoverContent = (props: ComponentProps<Base["PopoverContent"]>) => (
  <Content {...props} />
);
export const PopoverTrigger = (props: ComponentProps<Base["PopoverTrigger"]>) => (
  <Trigger {...props} />
);
