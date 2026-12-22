/** Small line diff (LCS) for dry-run output; files here are source files, so O(n*m) is fine up to a few k lines. */
export function lineDiff(before: string, after: string, context = 2): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length * b.length > 25_000_000) return [`(file too large for an inline diff: ${a.length} lines)`];
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const ops: { t: ' ' | '-' | '+'; s: string; ln: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) ops.push({ t: ' ', s: a[i]!, ln: ++i }), j++;
    else if (j < m && (i === n || lcs[i]![j + 1]! > lcs[i + 1]![j]!)) ops.push({ t: '+', s: b[j++]!, ln: i });
    else ops.push({ t: '-', s: a[i]!, ln: ++i });
  }
  const keep = new Set<number>();
  ops.forEach((o, k) => {
    if (o.t !== ' ') for (let d = -context; d <= context; d++) keep.add(k + d);
  });
  const out: string[] = [];
  let last = -2;
  ops.forEach((o, k) => {
    if (!keep.has(k)) return;
    if (k !== last + 1) out.push(`@@ line ${o.ln} @@`);
    out.push(`${o.t} ${o.s}`);
    last = k;
  });
  return out;
}
