// Text files attached to a message go into it as fenced blocks the person can read and edit.

/** A file's text as a fenced block under its name, with a fence longer than any in the text. */
export function fenced(name: string, text: string) {
  const longest = Math.max(2, ...(text.match(/`{3,}/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const language = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  return `${name}:\n${fence}${language}\n${text.replace(/\n$/, "")}\n${fence}`;
}

/** Whether text read from a file is text: binary files carry NUL bytes or don't decode. */
export const isText = (text: string) => !text.includes("\0") && !text.includes("\uFFFD");
