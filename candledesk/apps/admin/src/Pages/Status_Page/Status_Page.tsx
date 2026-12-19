import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../Service/endPoints';
import { bytes, duration, percent, timeAgo } from '../../Service/format';
import { usePolling } from '../../Hooks/usePolling';
import { useAlert } from '../../Contexts/Alert_Context';
import Status_Badge from '../../Components/Status_Badge/Status_Badge';
import Uptime_Bar from '../../Components/Uptime_Bar/Uptime_Bar';
import './Status_Page.scss';

const Status_Page = () => {
  const { t } = useTranslation();
  const alert = useAlert();
  const health = usePolling(api.health, 15_000);
  const history = usePolling(() => api.history(24), 60_000);
  const system = usePolling(api.system, 30_000);
  const [checking, setChecking] = useState(false);

  const checks = health.data?.checks ?? [];
  const problems = checks.filter((c) => c.status === 'offline' || c.status === 'key_rejected' || c.status === 'degraded').length;
  const lastCheck = checks.reduce<string | null>((a, c) => (!a || c.checkedAt > a ? c.checkedAt : a), null);

  const checkNow = async () => {
    setChecking(true);
    try {
      health.setData(await api.checkNow());
      void history.refresh();
    } catch (e) {
      alert.fail(e);
    } finally {
      setChecking(false);
    }
  };

  const s = system.data;

  return (
    <div className="page status-page">
      <div className="page-head">
        <div>
          <h1>{t('status.title')}</h1>
          <p>{t('status.subtitle')}</p>
        </div>
        <button className="btn" onClick={() => void checkNow()} disabled={checking}>
          <RefreshCw size={15} className={checking ? 'spin' : ''} />
          {t('actions.checkNow')}
        </button>
      </div>

      {checks.length > 0 && (
        <div className={`summary card ${problems ? 'bad' : 'ok'}`}>
          <strong>{problems ? t('status.someDown', { count: problems }) : t('status.allOnline')}</strong>
          {lastCheck && <span className="muted">{t('status.lastCheck', { time: timeAgo(lastCheck) })}</span>}
        </div>
      )}

      {!checks.length && <p className="muted">{t('status.noData')}</p>}

      <div className="checks">
        {checks.map((c) => {
          const h = history.data?.checks.find((x) => x.id === c.id);
          return (
            <div key={c.id} className="card check">
              <div className="check-head">
                <h3>{c.label}</h3>
                <Status_Badge status={c.status} optional={c.optional} />
              </div>
              <dl className="check-stats">
                <div>
                  <dt>{t('status.latency')}</dt>
                  <dd>{c.latencyMs !== null ? `${c.latencyMs} ms` : '—'}</dd>
                </div>
                <div>
                  <dt>{t('status.uptime')}</dt>
                  <dd>{percent(h?.uptime ?? null)}</dd>
                </div>
                {c.httpStatus ? (
                  <div>
                    <dt>{t('status.http')}</dt>
                    <dd>{c.httpStatus}</dd>
                  </div>
                ) : null}
              </dl>
              {c.error && <p className="check-error">{c.error}</p>}
              {h && <Uptime_Bar buckets={h.buckets} />}
            </div>
          );
        })}
      </div>

      {s && (
        <div className="card system">
          <h3>{t('status.system.title')}</h3>
          <dl>
            <div>
              <dt>{t('status.system.version')}</dt>
              <dd>{s.version}</dd>
            </div>
            <div>
              <dt>{t('status.system.uptime')}</dt>
              <dd>{duration(s.uptimeSeconds)}</dd>
            </div>
            <div>
              <dt>{t('status.system.users')}</dt>
              <dd>{s.users}</dd>
            </div>
            <div>
              <dt>{t('status.system.devices')}</dt>
              <dd>{s.devices}</dd>
            </div>
            <div>
              <dt>{t('status.system.entries')}</dt>
              <dd>{s.entries}</dd>
            </div>
            <div>
              <dt>{t('status.system.database')}</dt>
              <dd>{bytes(s.databaseBytes)}</dd>
            </div>
            <div>
              <dt>{t('status.system.memory')}</dt>
              <dd>{s.memoryMb} MB</dd>
            </div>
            <div>
              <dt>{t('status.system.node')}</dt>
              <dd>{s.node}</dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
};

export default Status_Page;
