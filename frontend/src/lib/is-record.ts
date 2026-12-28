/** Whether parsed JSON is an object rather than a list or a bare value. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
