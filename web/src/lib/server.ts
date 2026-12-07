export interface Capabilities {
  serverTools: boolean;
  tools: Record<string, boolean>;
  ocrLanguages: string[];
  maxUploadMb: number;
  version: string;
}

let capsPromise: Promise<Capabilities> | null = null;

export function getCapabilities(): Promise<Capabilities> {
  if (!capsPromise) {
    capsPromise = fetch(`${import.meta.env.BASE_URL}api/capabilities`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .catch(() => ({ serverTools: false, tools: {}, ocrLanguages: [], maxUploadMb: 0, version: "static" }));
  }
  return capsPromise;
}

function b64url(s: string) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Send a PDF to *your own* server for processing. The server keeps nothing. */
export async function runServerTool(
  tool: string,
  bytes: Uint8Array,
  options: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; note?: string }> {
  const res = await fetch(`${import.meta.env.BASE_URL}api/tools/${tool}`, {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "X-Folio-Options": b64url(JSON.stringify(options)) },
    body: bytes as BodyInit,
    cache: "no-store",
    credentials: "same-origin",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (!res.ok) {
    let msg = `Server error (${res.status})`;
    try {
      const j = await res.json();
      if (j?.error) msg = j.error;
    } catch {}
    throw new Error(msg);
  }
  return { bytes: new Uint8Array(await res.arrayBuffer()), note: res.headers.get("X-Folio-Note") ?? undefined };
}
