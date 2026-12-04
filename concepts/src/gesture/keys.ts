// The single global key listener. Later bindings win, so the front-most surface handles a key.
type Binding = { handler: (event: KeyboardEvent) => void; key: string };

const bindings: Binding[] = [];

function editable(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName))
  );
}

window.addEventListener("keydown", (event) => {
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    editable(event.target)
  )
    return;
  for (let index = bindings.length - 1; index >= 0; index -= 1) {
    const binding = bindings[index];
    if (binding?.key !== event.key) continue;
    event.preventDefault();
    binding.handler(event);
    return;
  }
});

export function bindKey(key: string, handler: (event: KeyboardEvent) => void) {
  const binding = { handler, key };
  bindings.push(binding);
  return () => {
    const index = bindings.indexOf(binding);
    if (index !== -1) bindings.splice(index, 1);
  };
}
