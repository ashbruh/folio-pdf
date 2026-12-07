/// <reference lib="webworker" />
import { diffArrays } from "diff";

interface Req {
  a: string[];
  b: string[];
}

self.onmessage = (e: MessageEvent<Req>) => {
  const { a, b } = e.data;
  try {
    // Trim common prefix / suffix first: makes large, mostly-identical documents fast.
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    const am = a.slice(pre, a.length - suf);
    const bm = b.slice(pre, b.length - suf);
    let mid = diffArrays(am, bm, { timeout: 45_000 }) as { count?: number; added?: boolean; removed?: boolean }[] | undefined;
    if (!mid) {
      // Fallback for enormous, very different documents: report as a full replacement.
      mid = [];
      if (am.length) mid.push({ count: am.length, removed: true });
      if (bm.length) mid.push({ count: bm.length, added: true });
    }
    const out: { count: number; added?: boolean; removed?: boolean }[] = [];
    if (pre) out.push({ count: pre });
    for (const c of mid) out.push({ count: c.count ?? 0, added: !!c.added, removed: !!c.removed });
    if (suf) out.push({ count: suf });
    (self as any).postMessage({ ok: true, changes: out });
  } catch (err: any) {
    (self as any).postMessage({ ok: false, error: String(err?.message ?? err) });
  }
};
