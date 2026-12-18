import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { HttpError } from '../Service/http';
import './Alert_Context.scss';

type Kind = 'ok' | 'bad';

interface Alert {
  id: number;
  kind: Kind;
  text: string;
}

interface AlertApi {
  ok: (text: string) => void;
  /** Mostra o erro do servidor, ou uma mensagem genérica. */
  fail: (error: unknown) => void;
}

const AlertContext = createContext<AlertApi>({ ok: () => {}, fail: () => {} });

let nextId = 1;

export function AlertProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [alerts, setAlerts] = useState<Alert[]>([]);

  const push = useCallback((kind: Kind, text: string) => {
    const id = nextId++;
    setAlerts((list) => [...list, { id, kind, text }]);
    setTimeout(() => setAlerts((list) => list.filter((a) => a.id !== id)), 4500);
  }, []);

  const ok = useCallback((text: string) => push('ok', text), [push]);
  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof HttpError && error.status === 0) push('bad', t('errors.offline'));
      else push('bad', (error instanceof HttpError && error.message) || t('errors.generic'));
    },
    [push, t],
  );

  return (
    <AlertContext.Provider value={{ ok, fail }}>
      {children}
      <div className="alerts" role="status">
        {alerts.map((a) => (
          <div key={a.id} className={`alert ${a.kind}`}>
            {a.text}
          </div>
        ))}
      </div>
    </AlertContext.Provider>
  );
}

export const useAlert = () => useContext(AlertContext);
