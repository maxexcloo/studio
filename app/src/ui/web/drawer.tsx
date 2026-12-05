// Loads Base UI's drawer after the first paint. A closed drawer draws nothing, so nothing holds
// its place meanwhile.
import { type ComponentProps, lazy, Suspense } from "react";

type Base = typeof import("./drawer-base");
const load = () => import("./drawer-base");
const Root = lazy(() => load().then((module) => ({ default: module.Drawer })));
const Content = lazy(() => load().then((module) => ({ default: module.DrawerContent })));
const Title = lazy(() => load().then((module) => ({ default: module.DrawerTitle })));

export function Drawer(props: ComponentProps<Base["Drawer"]>) {
  return (
    <Suspense fallback={null}>
      <Root {...props} />
    </Suspense>
  );
}

export const DrawerContent = (props: ComponentProps<Base["DrawerContent"]>) => (
  <Content {...props} />
);
export const DrawerTitle = (props: ComponentProps<Base["DrawerTitle"]>) => <Title {...props} />;
