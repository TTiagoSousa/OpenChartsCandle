import { createContext, useCallback, useContext, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import './Dialog_Context.scss';

interface Ask {
  kind: 'confirm' | 'prompt';
  text: string;
  value: string;
}

interface DialogApi {
  confirm: (text: string) => Promise<boolean>;
  prompt: (label: string, initial?: string) => Promise<string | null>;
}

const DialogContext = createContext<DialogApi>({ confirm: async () => false, prompt: async () => null });

export function DialogProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [ask, setAsk] = useState<Ask | null>(null);
  const resolver = useRef<((v: string | null) => void) | null>(null);

  const open = useCallback((next: Ask) => {
    resolver.current?.(null);
    setAsk(next);
    return new Promise<string | null>((resolve) => (resolver.current = resolve));
  }, []);

  const confirm = useCallback((text: string) => open({ kind: 'confirm', text, value: '' }).then((v) => v !== null), [open]);
  const prompt = useCallback((text: string, initial = '') => open({ kind: 'prompt', text, value: initial }), [open]);

  const answer = (value: string | null) => {
    resolver.current?.(value);
    resolver.current = null;
    setAsk(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ask) return;
    if (ask.kind === 'confirm') answer('ok');
    else if (ask.value.trim()) answer(ask.value.trim());
  };

  return (
    <DialogContext.Provider value={{ confirm, prompt }}>
      {children}
      {ask && (
        <div className="dialog-backdrop" onMouseDown={() => answer(null)} onKeyDown={(e) => e.key === 'Escape' && answer(null)}>
          <form className="dialog" role="dialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()} onSubmit={submit}>
            {ask.kind === 'confirm' ? (
              <p>{ask.text}</p>
            ) : (
              <label className="field">
                <span>{ask.text}</span>
                <input className="input" value={ask.value} maxLength={80} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setAsk({ ...ask, value: e.target.value })} />
              </label>
            )}
            <div className="dialog-actions">
              <button type="button" className="btn ghost" onClick={() => answer(null)}>
                {t('actions.cancel')}
              </button>
              <button className={`btn ${ask.kind === 'confirm' ? 'danger' : 'primary'}`} autoFocus={ask.kind === 'confirm'}>
                {ask.kind === 'confirm' ? t('actions.confirm') : t('actions.save')}
              </button>
            </div>
          </form>
        </div>
      )}
    </DialogContext.Provider>
  );
}

export const useDialog = () => useContext(DialogContext);
