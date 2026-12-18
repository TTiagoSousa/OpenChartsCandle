import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import './Confirm_Context.scss';

type Confirm = (text: string, danger?: boolean) => Promise<boolean>;

const ConfirmContext = createContext<Confirm>(async () => false);

/** Uma janela de confirmação própria (sem o confirm() do browser). */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [ask, setAsk] = useState<{ text: string; danger: boolean } | null>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);

  const confirm = useCallback<Confirm>((text, danger = true) => {
    resolver.current?.(false);
    setAsk({ text, danger });
    return new Promise<boolean>((resolve) => (resolver.current = resolve));
  }, []);

  const answer = (value: boolean) => {
    resolver.current?.(value);
    resolver.current = null;
    setAsk(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {ask && (
        <div className="confirm-backdrop" onMouseDown={() => answer(false)}>
          <div className="confirm card" role="dialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()}>
            <p>{ask.text}</p>
            <div className="confirm-actions">
              <button className="btn ghost" onClick={() => answer(false)}>
                {t('actions.cancel')}
              </button>
              <button className={`btn ${ask.danger ? 'danger' : 'primary'}`} autoFocus onClick={() => answer(true)}>
                {t('actions.confirm')}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

export const useConfirm = () => useContext(ConfirmContext);
