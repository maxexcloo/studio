// What modules hold in memory about the signed-in account, forgotten together as another takes over.
// Apart from `account.ts`, which reads this device's storage as it loads.
const resets = new Set<() => void>();

/**
 * Registers what empties a module's own maps, signals and stores of the account's things. What is
 * saved under the account's own key (`accountKey`) stays: emptying that would save it emptied.
 */
export const onAccountReset = (reset: () => void) => void resets.add(reset);

/** Empties them all, each whatever the others do. */
export function resetAccountState() {
  for (const reset of resets) {
    try {
      reset();
    } catch (error) {
      reportError(error);
    }
  }
}
