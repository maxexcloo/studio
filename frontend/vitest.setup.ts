// Runs before each unit test file. A request no test answers waits for good: refused, the client asks
// again for 20 seconds, and files share a worker, so a retry could land in a later file's fake timers.
globalThis.fetch = () => new Promise(() => {});
