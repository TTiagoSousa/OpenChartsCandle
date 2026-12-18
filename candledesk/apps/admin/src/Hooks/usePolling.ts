import { useCallback, useEffect, useRef, useState } from 'react';

/** Carrega `load` ao abrir e de `everyMs` em `everyMs` (parado enquanto o separador está escondido). */
export function usePolling<T>(load: () => Promise<T>, everyMs: number | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  const refresh = useCallback(async () => {
    try {
      setData(await loadRef.current());
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    void refresh();
    if (!everyMs) return;
    const id = setInterval(() => {
      if (!document.hidden) void refresh();
    }, everyMs);
    return () => clearInterval(id);
  }, [refresh, everyMs]);

  return { data, error, refresh, setData };
}
