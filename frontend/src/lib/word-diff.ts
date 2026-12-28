export type Part = { text: string; op: "same" | "add" | "del" };

/** The most cells the comparison fills; past it the words between the shared ends read as replaced. */
const MOST = 4_000_000;

/** A word diff (longest common subsequence over words and the spaces between them), each run of words with one fate as one part. */
export function wordDiff(a: string, b: string): Part[] {
  const before = a.split(/(\s+)/),
    after = b.split(/(\s+)/);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before.at(-1 - end) === after.at(-1 - end)
  )
    end++;
  const same = (text: string): Part => ({ text, op: "same" });
  const parts = [
    ...before.slice(0, start).map(same),
    ...between(before.slice(start, before.length - end), after.slice(start, after.length - end)),
    ...before.slice(before.length - end).map(same),
  ];
  const out: Part[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (last?.op === part.op) last.text += part.text;
    else if (part.text) out.push({ ...part });
  }
  return out;
}

function between(x: string[], y: string[]): Part[] {
  const n = x.length,
    m = y.length;
  if (n * m > MOST)
    return [
      { text: x.join(""), op: "del" },
      { text: y.join(""), op: "add" },
    ];
  const t = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      t[i][j] = x[i] === y[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out: Part[] = [];
  let i = 0,
    j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ text: x[i++], op: "same" });
      j++;
    } else if (t[i + 1][j] >= t[i][j + 1]) out.push({ text: x[i++], op: "del" });
    else out.push({ text: y[j++], op: "add" });
  }
  while (i < n) out.push({ text: x[i++], op: "del" });
  while (j < m) out.push({ text: y[j++], op: "add" });
  return out;
}
