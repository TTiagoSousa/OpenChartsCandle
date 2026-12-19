import { useEffect, useState, type FormEvent } from 'react';
import { Activity, Info, KeyRound, Palette, Server, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CheckResult } from '@candledesk/shared';
import type { ConnectionInfo, ProviderState } from '../../../../preload/api';
import { useWorkspace } from '../../Contexts/Workspace_Context';
import { useDialog } from '../../Contexts/Dialog_Context';
import { LANGUAGES } from '../../i18n';
import { useUpdates } from '../../Hooks/useUpdates';
import './Settings_Dialog.scss';

type Section = 'connection' | 'keys' | 'status' | 'appearance' | 'about';

const SECTIONS: { id: Section; icon: typeof Server }[] = [
  { id: 'connection', icon: Server },
  { id: 'keys', icon: KeyRound },
  { id: 'status', icon: Activity },
  { id: 'appearance', icon: Palette },
  { id: 'about', icon: Info },
];

const errorText = (e: unknown, fallback: string): string => {
  const raw = e instanceof Error ? e.message : '';
  return raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || fallback;
};

const Connection_Section = ({ connection }: { connection: ConnectionInfo }) => {
  const { t } = useTranslation();
  const dialog = useDialog();
  const [url, setUrl] = useState(connection.server?.url ?? '');
  const [username, setUsername] = useState(connection.server?.username ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await window.candledesk.connection.connect(url, username, password);
    } catch (err) {
      setError(errorText(err, t('errors.generic')));
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (await dialog.confirm(t('settings.connection.confirmDisconnect'))) await window.candledesk.connection.disconnect();
  };

  const linked = connection.mode === 'server' && connection.server;

  return (
    <div className="settings-section">
      {linked ? (
        <>
          <h3>{t('settings.connection.serverTitle')}</h3>
          <dl className="facts">
            <dt>{t('settings.connection.server')}</dt>
            <dd>{connection.server!.url}</dd>
            <dt>{t('settings.connection.username')}</dt>
            <dd>{t('settings.connection.connectedAs', { username: connection.server!.username })}</dd>
          </dl>
          {connection.status === 'expired' && <p className="error-text">{t('connection.expired')}</p>}
          <div>
            <button className="btn danger" onClick={() => void disconnect()}>
              {t('settings.connection.disconnect')}
            </button>
          </div>
        </>
      ) : (
        <>
          <h3>{t('settings.connection.localTitle')}</h3>
          <p className="muted">{t('settings.connection.localText')}</p>
        </>
      )}
      {(!linked || connection.status === 'expired') && (
        <form className="connect-form" onSubmit={(e) => void connect(e)}>
          {!linked && <h3>{t('settings.connection.serverTitle')}</h3>}
          {!linked && <p className="muted">{t('settings.connection.serverText')}</p>}
          <label className="field">
            <span>{t('settings.connection.url')}</span>
            <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t('settings.connection.urlPlaceholder')} required />
          </label>
          <div className="row">
            <label className="field">
              <span>{t('settings.connection.username')}</span>
              <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
            </label>
            <label className="field">
              <span>{t('settings.connection.password')}</span>
              <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </label>
          </div>
          {error && <p className="error-text">{error}</p>}
          <div>
            <button className="btn primary" disabled={busy || !url || !username || !password}>
              {busy ? t('settings.connection.connecting') : t('settings.connection.connect')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

/** As definições de uma fonte (sessão, ajuste…): mudam já e os gráficos abertos voltam a carregar. */
const Provider_Settings = ({ provider, onChange }: { provider: ProviderState; onChange: () => void }) => {
  const { t } = useTranslation();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const defs = provider.settings ?? [];
  if (!defs.length) return null;

  const change = async (id: string, value: string) => {
    setError('');
    setSaved(false);
    try {
      await window.candledesk.providers.setSettings(provider.id, { [id]: value });
      setSaved(true);
      onChange();
    } catch (err) {
      setError(errorText(err, t('errors.generic')));
    }
  };

  return (
    <div className="provider-settings">
      <strong>{t('settings.keys.settingsTitle')}</strong>
      {defs.map((d) => {
        const base = `providerSettings.${provider.id}.${d.id}`;
        return (
          <label key={d.id} className="field">
            <span>{t(`${base}.label`, { defaultValue: d.label })}</span>
            <select className="input" value={provider.settingValues[d.id] ?? d.default} onChange={(e) => void change(d.id, e.target.value)}>
              {d.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {t(`${base}.options.${o.value}`, { defaultValue: o.label })}
                </option>
              ))}
            </select>
            {d.hint && <small className="muted">{t(`${base}.hint`, { defaultValue: d.hint })}</small>}
          </label>
        );
      })}
      {saved && <p className="muted small">{t('settings.keys.settingSaved')}</p>}
      {error && <p className="error-text">{error}</p>}
    </div>
  );
};

const Provider_Keys = ({ provider, canEncrypt, onChange }: { provider: ProviderState; canEncrypt: boolean; onChange: () => void }) => {
  const { t } = useTranslation();
  const dialog = useDialog();
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState('');
  const fields = provider.credentialFields;
  const labels = provider.credentialLabels ?? {};

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await window.candledesk.providers.setCredentials(provider.id, { key, secret: secret || undefined, passphrase: passphrase || undefined });
      setKey('');
      setSecret('');
      setPassphrase('');
      onChange();
    } catch (err) {
      setError(errorText(err, t('errors.generic')));
    }
  };

  const remove = async () => {
    if (!(await dialog.confirm(t('settings.keys.confirmRemove', { name: provider.name })))) return;
    await window.candledesk.providers.removeCredentials(provider.id);
    onChange();
  };

  const toggle = async () => {
    await window.candledesk.providers.setEnabled(provider.id, !provider.enabled);
    onChange();
  };

  return (
    <section className="provider-card">
      <div className="provider-head">
        <div>
          <h4>{provider.name}</h4>
          <p className="muted">{provider.description}</p>
        </div>
        <label className="switch">
          <input type="checkbox" checked={provider.enabled} onChange={() => void toggle()} />
          <span className="track" />
          <span>{t('settings.keys.enabled')}</span>
        </label>
      </div>
      <Provider_Settings provider={provider} onChange={onChange} />
      {!fields.length ? (
        <p className="muted">{t('settings.keys.noKeysNeeded')}</p>
      ) : (
        <>
          <div className="key-state">
            {provider.credential ? (
              <>
                <code>{t('settings.keys.saved', { hint: provider.credential.keyHint })}</code>
                <button className="icon-btn danger" onClick={() => void remove()} title={t('settings.keys.remove')} aria-label={t('settings.keys.remove')}>
                  <Trash2 size={15} />
                </button>
              </>
            ) : (
              <span className="muted">{t(provider.needsKey ? 'settings.keys.keyRequired' : 'settings.keys.keyOptional')}</span>
            )}
          </div>
          {canEncrypt && (
            <form className="key-form" onSubmit={(e) => void save(e)} autoComplete="off">
              <input className="input" placeholder={labels.key ?? t('settings.keys.key')} value={key} onChange={(e) => setKey(e.target.value)} minLength={4} required />
              {fields.includes('secret') && (
                <input className="input" type="password" placeholder={labels.secret ?? t('settings.keys.secret')} value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" />
              )}
              {fields.includes('passphrase') && (
                <input className="input" type="password" placeholder={labels.passphrase ?? t('settings.keys.passphrase')} value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="new-password" />
              )}
              <button className="btn primary" disabled={key.length < 4}>
                {t('actions.save')}
              </button>
            </form>
          )}
          {error && <p className="error-text">{error}</p>}
        </>
      )}
    </section>
  );
};

const Keys_Section = ({ connection }: { connection: ConnectionInfo }) => {
  const { t } = useTranslation();
  const [providers, setProviders] = useState<ProviderState[]>([]);
  const load = () => void window.candledesk.providers.list().then(setProviders);
  useEffect(load, []);

  if (connection.mode === 'server') return <p className="muted settings-section">{t('settings.keys.serverManaged')}</p>;

  return (
    <div className="settings-section">
      <p className="muted">{t('settings.keys.intro')}</p>
      {!connection.encryptionAvailable && <p className="error-text">{t('settings.keys.noEncryption')}</p>}
      {providers.map((p) => (
        <Provider_Keys key={p.id} provider={p} canEncrypt={connection.encryptionAvailable} onChange={load} />
      ))}
      <p className="muted small">{t('settings.keys.reloadHint')}</p>
    </div>
  );
};

const tone = (s: CheckResult['status']) =>
  s === 'online' ? 'ok' : s === 'degraded' || s === 'unconfigured' ? 'warn' : s === 'offline' || s === 'key_rejected' ? 'bad' : 'off';

const Status_Section = () => {
  const { t } = useTranslation();
  const [checks, setChecks] = useState<CheckResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async () => {
    setBusy(true);
    setError('');
    try {
      setChecks(await window.candledesk.health());
    } catch (err) {
      setError(errorText(err, t('errors.generic')));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void run(), []);

  return (
    <div className="settings-section">
      <div className="row between">
        <p className="muted">{t('settings.status.intro')}</p>
        <button className="btn" onClick={() => void run()} disabled={busy}>
          {t('actions.check')}
        </button>
      </div>
      {error && <p className="error-text">{error}</p>}
      <ul className="checks">
        {checks?.map((c) => (
          <li key={c.id}>
            <span>{c.label}</span>
            <span className="muted">{c.latencyMs !== null ? t('settings.status.latency', { ms: c.latencyMs }) : ''}</span>
            {c.optional && c.status === 'unconfigured' ? (
              <span className="badge off">{t('settings.status.optionalKey')}</span>
            ) : (
              <span className={`badge ${tone(c.status)}`}>{t(`settings.status.statuses.${c.status}`)}</span>
            )}
            {c.error && <span className="check-error">{c.error}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
};

const Appearance_Section = () => {
  const { t } = useTranslation();
  const { settings, setSettings } = useWorkspace();
  return (
    <div className="settings-section">
      <label className="field">
        <span>{t('settings.appearance.theme')}</span>
        <div className="segmented">
          {(['dark', 'light'] as const).map((theme) => (
            <button key={theme} className={settings.theme === theme ? 'on' : ''} onClick={() => setSettings({ theme })}>
              {t(`settings.appearance.${theme}`)}
            </button>
          ))}
        </div>
      </label>
      <label className="field">
        <span>{t('settings.appearance.language')}</span>
        <select className="input" value={settings.language} onChange={(e) => setSettings({ language: e.target.value as typeof settings.language })}>
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
};

const Update_Box = () => {
  const { t } = useTranslation();
  const u = useUpdates();
  if (!u) return null;
  const when = u.checkedAt ? new Date(u.checkedAt).toLocaleString() : null;
  return (
    <div className="update-box">
      <strong>{t('settings.about.updates')}</strong>
      <p className={u.status === 'error' ? 'error-text' : 'muted'}>
        {u.status === 'error'
          ? u.error
          : t(`settings.about.update.${u.status}`, { version: u.version ?? '', progress: u.progress ?? 0 })}
        {when && u.status !== 'disabled' && <> · {t('settings.about.checkedAt', { when })}</>}
      </p>
      <div className="update-actions">
        {u.status === 'ready' ? (
          <button className="btn primary" onClick={() => void window.candledesk.updates.install()}>
            {t('settings.about.restart', { version: u.version })}
          </button>
        ) : (
          <button className="btn" disabled={u.status === 'disabled' || u.status === 'checking' || u.status === 'downloading'} onClick={() => void window.candledesk.updates.check()}>
            {t('settings.about.check')}
          </button>
        )}
      </div>
    </div>
  );
};

const About_Section = ({ connection }: { connection: ConnectionInfo }) => {
  const { t } = useTranslation();
  return (
    <div className="settings-section">
      <h3>{t('app.name')}</h3>
      <p className="muted">{t('settings.about.version', { version: connection.appVersion })}</p>
      <p>{t('settings.about.text')}</p>
      <Update_Box />
      <div>
        <button className="btn" onClick={() => void window.candledesk.openExternal('https://github.com/TTiagoSousa/OpenChartsCandle')}>
          {t('settings.about.project')}
        </button>
      </div>
    </div>
  );
};

const Settings_Dialog = ({ connection, onClose }: { connection: ConnectionInfo; onClose: () => void }) => {
  const { t } = useTranslation();
  const [section, setSection] = useState<Section>('connection');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="settings-backdrop" onMouseDown={onClose}>
      <div className="settings" role="dialog" aria-modal="true" aria-label={t('settings.title')} onMouseDown={(e) => e.stopPropagation()}>
        <nav className="settings-nav">
          <h2>{t('settings.title')}</h2>
          {SECTIONS.map(({ id, icon: Icon }) => (
            <button key={id} className={`settings-link ${section === id ? 'on' : ''}`} onClick={() => setSection(id)}>
              <Icon size={15} />
              {t(`settings.sections.${id}`)}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          <div className="settings-head">
            <h2>{t(`settings.sections.${section}`)}</h2>
            <button className="icon-btn" onClick={onClose} aria-label={t('actions.close')}>
              <X size={16} />
            </button>
          </div>
          {section === 'connection' && <Connection_Section connection={connection} />}
          {section === 'keys' && <Keys_Section connection={connection} />}
          {section === 'status' && <Status_Section />}
          {section === 'appearance' && <Appearance_Section />}
          {section === 'about' && <About_Section connection={connection} />}
        </div>
      </div>
    </div>
  );
};

export default Settings_Dialog;
