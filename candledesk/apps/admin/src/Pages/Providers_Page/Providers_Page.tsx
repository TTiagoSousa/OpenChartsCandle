import { useState, type FormEvent } from 'react';
import { KeyRound, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, type ProviderRow } from '../../Service/endPoints';
import { timeAgo } from '../../Service/format';
import { usePolling } from '../../Hooks/usePolling';
import { useAlert } from '../../Contexts/Alert_Context';
import { useConfirm } from '../../Contexts/Confirm_Context';
import './Providers_Page.scss';

const Credentials_Form = ({ provider, onSaved }: { provider: ProviderRow; onSaved: () => void }) => {
  const { t } = useTranslation();
  const alert = useAlert();
  const [open, setOpen] = useState(!provider.credential);
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const fields = provider.credentialFields;
  const labels = provider.credentialLabels ?? {};

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.setCredentials(provider.id, {
        key,
        secret: fields.includes('secret') && secret ? secret : undefined,
        passphrase: fields.includes('passphrase') && passphrase ? passphrase : undefined,
      });
      setKey('');
      setSecret('');
      setPassphrase('');
      setOpen(false);
      alert.ok(t('providers.keySaved'));
      onSaved();
    } catch (err) {
      alert.fail(err);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button className="btn" onClick={() => setOpen(true)}>
        <KeyRound size={15} />
        {t('providers.replace')}
      </button>
    );
  }

  return (
    <form className="credentials-form" onSubmit={(e) => void submit(e)} autoComplete="off">
      <label className="field">
        <span>{labels.key ?? t('providers.key')}</span>
        <input className="input" value={key} onChange={(e) => setKey(e.target.value)} placeholder={t('providers.keyPlaceholder')} required minLength={4} />
      </label>
      {fields.includes('secret') && (
        <label className="field">
          <span>{labels.secret ?? t('providers.secret')}</span>
          <input className="input" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" />
        </label>
      )}
      {fields.includes('passphrase') && (
        <label className="field">
          <span>{labels.passphrase ?? t('providers.passphrase')}</span>
          <input className="input" type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="new-password" />
        </label>
      )}
      <div className="form-actions">
        {provider.credential && (
          <button type="button" className="btn ghost" onClick={() => setOpen(false)}>
            {t('actions.cancel')}
          </button>
        )}
        <button className="btn primary" disabled={busy || key.length < 4}>
          {t('actions.save')}
        </button>
      </div>
    </form>
  );
};

/** As definições de uma fonte (sessão, ajuste…): guardam-se no servidor e aplicam-se já. */
const Provider_Settings = ({ provider, onSaved }: { provider: ProviderRow; onSaved: (values: Record<string, string>) => void }) => {
  const { t } = useTranslation();
  const alert = useAlert();
  const [busy, setBusy] = useState(false);
  const defs = provider.settings ?? [];
  if (!defs.length) return null;

  const change = async (id: string, value: string) => {
    setBusy(true);
    try {
      const res = await api.setSettings(provider.id, { [id]: value });
      onSaved(res.settingValues);
      alert.ok(t('providers.settingSaved'));
    } catch (err) {
      alert.fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="provider-settings">
      <strong>{t('providers.settingsTitle')}</strong>
      <div className="provider-settings-grid">
        {defs.map((d) => {
          const base = `providerSettings.${provider.id}.${d.id}`;
          return (
            <label key={d.id} className="field">
              <span>{t(`${base}.label`, { defaultValue: d.label })}</span>
              <select className="input" value={provider.settingValues?.[d.id] ?? d.default} disabled={busy} onChange={(e) => void change(d.id, e.target.value)}>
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
      </div>
    </div>
  );
};

const Providers_Page = () => {
  const { t } = useTranslation();
  const alert = useAlert();
  const confirm = useConfirm();
  const { data, refresh, setData } = usePolling(api.providers, null);

  const toggle = async (p: ProviderRow) => {
    setData((list) => list?.map((x) => (x.id === p.id ? { ...x, enabled: !p.enabled } : x)) ?? null);
    try {
      await api.setEnabled(p.id, !p.enabled);
    } catch (e) {
      alert.fail(e);
    }
    void refresh();
  };

  const remove = async (p: ProviderRow) => {
    if (!(await confirm(t('providers.confirmRemove', { name: p.name })))) return;
    try {
      await api.removeCredentials(p.id);
      alert.ok(t('providers.keyRemoved'));
    } catch (e) {
      alert.fail(e);
    }
    void refresh();
  };

  return (
    <div className="page providers-page">
      <div className="page-head">
        <div>
          <h1>{t('providers.title')}</h1>
          <p>{t('providers.subtitle')}</p>
        </div>
      </div>
      {data?.map((p) => (
        <section key={p.id} className="card provider">
          <div className="provider-head">
            <div>
              <h3>{p.name}</h3>
              <p className="muted">{p.description}</p>
            </div>
            <label className="switch" title={t('providers.toggle')}>
              <input type="checkbox" checked={p.enabled} onChange={() => void toggle(p)} />
              <span className="track" />
              <span className="switch-label">{p.enabled ? t('providers.enabled') : t('providers.disabled')}</span>
            </label>
          </div>
          <Provider_Settings
            provider={p}
            onSaved={(values) => setData((list) => list?.map((x) => (x.id === p.id ? { ...x, settingValues: values } : x)) ?? null)}
          />
          {p.credentialFields.length === 0 ? (
            <p className="muted">{t('providers.noKeysNeeded')}</p>
          ) : (
            <div className="provider-keys">
              <div className="key-state">
                {p.credential ? (
                  <>
                    <code>{t('providers.saved', { hint: p.credential.keyHint })}</code>
                    {p.credential.hasSecret && <span className="muted">· {t('providers.withSecret')}</span>}
                    <span className="muted">· {t('providers.savedAt', { time: timeAgo(p.credential.updatedAt) })}</span>
                    <button className="btn ghost danger" onClick={() => void remove(p)} title={t('providers.remove')} aria-label={t('providers.remove')}>
                      <Trash2 size={15} />
                    </button>
                  </>
                ) : (
                  <span className="muted">{t(p.needsKey ? 'providers.keyRequired' : 'providers.keyOptional')}</span>
                )}
              </div>
              <Credentials_Form key={p.credential?.updatedAt ?? 'none'} provider={p} onSaved={() => void refresh()} />
            </div>
          )}
        </section>
      ))}
    </div>
  );
};

export default Providers_Page;
