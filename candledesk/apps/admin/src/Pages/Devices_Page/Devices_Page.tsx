import { Unplug } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, type DeviceRow } from '../../Service/endPoints';
import { dateTime, timeAgo } from '../../Service/format';
import { usePolling } from '../../Hooks/usePolling';
import { useAlert } from '../../Contexts/Alert_Context';
import { useConfirm } from '../../Contexts/Confirm_Context';

const Devices_Page = () => {
  const { t } = useTranslation();
  const alert = useAlert();
  const confirm = useConfirm();
  const { data, refresh } = usePolling(api.devices, 30_000);

  const revoke = async (d: DeviceRow) => {
    if (!(await confirm(t('devices.confirmRevoke', { name: d.name })))) return;
    try {
      await api.revokeDevice(d.id);
    } catch (e) {
      alert.fail(e);
    }
    void refresh();
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{t('devices.title')}</h1>
          <p>{t('devices.subtitle')}</p>
        </div>
      </div>
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('devices.name')}</th>
              <th>{t('devices.user')}</th>
              <th>{t('devices.platform')}</th>
              <th>{t('devices.version')}</th>
              <th>{t('devices.lastSeen')}</th>
              <th>{t('devices.ip')}</th>
              <th>{t('devices.createdAt')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data?.map((d) => (
              <tr key={d.id}>
                <td>
                  <strong>{d.name}</strong>
                </td>
                <td>{d.user.username}</td>
                <td>{d.platform}</td>
                <td>{d.appVersion}</td>
                <td>{timeAgo(d.lastSeenAt)}</td>
                <td className="muted">{d.lastIp ?? '—'}</td>
                <td className="muted">{dateTime(d.createdAt)}</td>
                <td>
                  <button className="btn ghost danger" onClick={() => void revoke(d)}>
                    <Unplug size={15} />
                    {t('devices.revoke')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.length && <p className="muted">{t('devices.none')}</p>}
      </div>
    </div>
  );
};

export default Devices_Page;
