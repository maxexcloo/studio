/** One request per key at a time: callers that arrive while it is on its way share it. */
export function sharedRequests<Key, Value>() {
  const pending = new Map<Key, Promise<Value>>();
  return function share(key: Key, start: () => Value | PromiseLike<Value>) {
    const current = pending.get(key);
    if (current) return current;
    const request = Promise.resolve()
      .then(start)
      .finally(() => {
        if (pending.get(key) === request) pending.delete(key);
      });
    pending.set(key, request);
    return request;
  };
}
