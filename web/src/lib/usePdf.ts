import { useCallback, useEffect, useState } from "react";
import { openPdf, type PDFDocumentProxy } from "./pdfjs";
import { readFile } from "./util";

export interface LoadedPdf {
  name: string;
  size: number;
  bytes: Uint8Array;
  doc: PDFDocumentProxy;
  pageCount: number;
}

export async function loadPdfFile(file: File): Promise<LoadedPdf> {
  const bytes = await readFile(file);
  const doc = await openPdf(bytes);
  return { name: file.name, size: file.size, bytes, doc, pageCount: doc.numPages };
}

/** One PDF held in memory only (never persisted). */
export function usePdf() {
  const [pdf, setPdf] = useState<LoadedPdf | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (file: File) => {
    setError(null);
    setLoading(true);
    try {
      const p = await loadPdfFile(file);
      setPdf((old) => {
        old?.doc.loadingTask.destroy();
        return p;
      });
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const clear = useCallback(() => {
    setPdf((old) => {
      old?.doc.loadingTask.destroy();
      return null;
    });
    setError(null);
  }, []);

  useEffect(() => () => void pdf?.doc.loadingTask.destroy(), []); // eslint-disable-line react-hooks/exhaustive-deps

  return { pdf, load, clear, error, loading, setPdf };
}
