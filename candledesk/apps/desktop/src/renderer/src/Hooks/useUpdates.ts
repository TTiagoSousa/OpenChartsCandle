import { useEffect, useState } from 'react';
import type { UpdateState } from '../../../preload/api';

/** O estado das atualizações automáticas, sempre atualizado pelo processo principal. */
export function useUpdates(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    let alive = true;
    void window.candledesk.updates.get().then((s) => alive && setState(s));
    const off = window.candledesk.updates.onChanged(setState);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return state;
}
