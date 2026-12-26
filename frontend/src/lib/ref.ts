import { onCleanup } from "solid-js";

/**
 * A ref whose `attach` returns what undoes it as the element goes. Call it while the component builds
 * (`ref={attached((el) => …)}`): Solid refuses `onCleanup` and new signals or effects within a ref itself.
 */
export function attached<T extends Element>(attach: (el: T) => () => void) {
  let stop: (() => void) | undefined;
  onCleanup(() => stop?.());
  return (el: T) => {
    stop?.();
    stop = attach(el);
  };
}
