import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { normalizeSettings, SETTINGS_KEY } from '@candledesk/shared';
import '@candledesk/charts/styles.scss';
import './i18n';
import { applyLanguage } from './i18n';
import './Styles/Global.scss';
import type { ConnectionInfo } from '../../preload/api';
import { startStorageSync } from './Service/storageSync';
import { WorkspaceProvider } from './Contexts/Workspace_Context';
import { DialogProvider } from './Contexts/Dialog_Context';
import { ChartsProvider } from './Contexts/Charts_Context';
import { ToolsProvider } from './Contexts/Tools_Context';
import App from './App';

type Boot = { state: 'loading' } | { state: 'ready'; connection: ConnectionInfo } | { state: 'failed'; connection: ConnectionInfo | null };

function applySavedLook(): void {
  try {
    const settings = normalizeSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null'));
    document.documentElement.dataset.theme = settings.theme;
    applyLanguage(settings.language);
  } catch {
    /* sem definições */
  }
}

const Root = () => {
  const { t } = useTranslation();
  const [boot, setBoot] = useState<Boot>({ state: 'loading' });

  const start = async () => {
    setBoot({ state: 'loading' });
    let connection: ConnectionInfo | null = null;
    try {
      connection = await window.candledesk.connection.get();
      await startStorageSync();
      applySavedLook();
      setBoot({ state: 'ready', connection });
    } catch {
      setBoot({ state: 'failed', connection });
    }
  };

  useEffect(() => void start(), []);

  if (boot.state === 'loading') return <div className="boot">{t('app.loading')}</div>;
  if (boot.state === 'failed') {
    return (
      <div className="boot">
        <p>{t('app.loadFailed')}</p>
        {boot.connection?.status === 'expired' && <p>{t('connection.expired')}</p>}
        <div className="actions">
          <button className="btn primary" onClick={() => window.location.reload()}>
            {t('app.retry')}
          </button>
          {boot.connection?.mode === 'server' && (
            <button className="btn" onClick={() => void window.candledesk.connection.disconnect()}>
              {t('app.useLocal')}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <WorkspaceProvider>
      <ToolsProvider>
        <ChartsProvider>
          <DialogProvider>
            <App initialConnection={boot.connection} />
          </DialogProvider>
        </ChartsProvider>
      </ToolsProvider>
    </WorkspaceProvider>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
