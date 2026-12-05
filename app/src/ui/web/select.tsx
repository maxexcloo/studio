// Loads Base UI's select after the first paint; a spacer the trigger's height holds its place.
import { type ComponentProps, lazy, Suspense } from "react";

type Base = typeof import("./select-base");
const load = () => import("./select-base");
const Root = lazy(() => load().then((module) => ({ default: module.Select })));
const Content = lazy(() => load().then((module) => ({ default: module.SelectContent })));
const Item = lazy(() => load().then((module) => ({ default: module.SelectItem })));
const Trigger = lazy(() => load().then((module) => ({ default: module.SelectTrigger })));
const Value = lazy(() => load().then((module) => ({ default: module.SelectValue })));

export function Select(props: ComponentProps<Base["Select"]>) {
  return (
    <Suspense fallback={<div className="h-9 min-w-36 pointer-coarse:h-11" />}>
      <Root {...props} />
    </Suspense>
  );
}

export const SelectContent = (props: ComponentProps<Base["SelectContent"]>) => (
  <Content {...props} />
);
export const SelectItem = (props: ComponentProps<Base["SelectItem"]>) => <Item {...props} />;
export const SelectTrigger = (props: ComponentProps<Base["SelectTrigger"]>) => (
  <Trigger {...props} />
);
export const SelectValue = (props: ComponentProps<Base["SelectValue"]>) => <Value {...props} />;
