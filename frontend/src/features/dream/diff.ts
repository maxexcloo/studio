export type Part = { text: string; op: "same" | "add" | "del" };

/** A word diff (longest common subsequence over words and the spaces between them). */
export function wordDiff(a: string, b: string): Part[] {
  const x = a.split(/(\s+)/),
    y = b.split(/(\s+)/),
    n = x.length,
    m = y.length;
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
