import { ArrowLeft, Trash2 } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../Service/endPoints';
import { bytes, timeAgo } from '../../Service/format';
import { usePolling } from '../../Hooks/usePolling';
import { useAlert } from '../../Contexts/Alert_Context';
import { useConfirm } from '../../Contexts/Confirm_Context';
import './User_Data_Page.scss';

/** O que a app de um utilizador guardou no servidor: perfis, separadores e gráficos. */
const User_Data_Page = () => {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const alert = useAlert();
  const confirm = useConfirm();
  const { data, refresh, error } = usePolling(() => api.userSummary(id), null);

  const reset = async () => {
    if (!data || !(await confirm(t('profile.confirmReset', { name: data.user.username })))) return;
    try {
      await api.resetUser(id);
      alert.ok(t('profile.resetDone'));
    } catch (e) {
      alert.fail(e);
    }
    void refresh();
  };

  return (
    <div className="page user-data-page">
      <Link to="/users" className="btn ghost back">
        <ArrowLeft size={15} />
        {t('actions.back')}
      </Link>
      {error ? <p className="error-text">{t('errors.generic')}</p> : null}
      {data && (
        <>
          <div className="page-head">
            <div>
              <h1>{t('profile.title', { name: data.user.username })}</h1>
              <p>{t('profile.subtitle')}</p>
            </div>
            <button className="btn danger" onClick={() => void reset()} disabled={!data.keys}>
              <Trash2 size={15} />
              {t('profile.reset')}
            </button>
          </div>

          <div className="card facts">
            <div>
              <span className="muted">{t('profile.keys')}</span>
              <strong>{data.keys}</strong>
            </div>
            <div>
              <span className="muted">{t('profile.size')}</span>
              <strong>{bytes(data.bytes)}</strong>
            </div>
            <div>
              <span className="muted">{t('profile.drawings')}</span>
              <strong>{data.drawingSymbols}</strong>
            </div>
            <div>
              <span className="muted">{t('profile.watchlists')}</span>
              <strong>{data.watchlists}</strong>
            </div>
            <div>
              <span className="muted">{t('profile.alerts')}</span>
              <strong>{t('profile.alertsValue', { active: data.activeAlerts, total: data.alerts })}</strong>
            </div>
            <div>
              <span className="muted">{t('profile.notes')}</span>
              <strong>{data.notes}</strong>
            </div>
            <div>
              <span className="muted">{t('profile.updatedAt')}</span>
              <strong>{timeAgo(data.updatedAt)}</strong>
            </div>
            {data.settings && (
              <>
                <div>
                  <span className="muted">{t('profile.theme')}</span>
                  <strong>{t(`theme.${data.settings.theme}`)}</strong>
                </div>
                <div>
                  <span className="muted">{t('profile.language')}</span>
                  <strong>{data.settings.language}</strong>
                </div>
              </>
            )}
          </div>

          {!data.profiles.length && <p className="muted">{t('profile.empty')}</p>}

          {data.profiles.map((p) => (
            <section key={p.id} className="card profile">
              <h3>
                {p.name}
                {p.active && <span className="tag">{t('profile.active')}</span>}
                <span className="muted"> · {t('profile.tabs', { count: p.tabs.length })}</span>
              </h3>
              <ul>
                {p.tabs.map((tab) => (
                  <li key={tab.id}>
                    <strong>{tab.name}</strong>
                    <span className="muted">
                      {t('profile.charts', { count: tab.charts })} · {t('profile.layout', { layout: tab.layout })}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
};

export default User_Data_Page;
