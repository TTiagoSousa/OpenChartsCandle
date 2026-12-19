import type { CheckStatus } from '@candledesk/shared';
import { useTranslation } from 'react-i18next';
import './Status_Badge.scss';

/** A cor de cada estado: verde, amarelo, vermelho ou cinzento. */
export const statusTone = (status: CheckStatus | null): 'ok' | 'warn' | 'bad' | 'off' => {
  if (status === 'online') return 'ok';
  if (status === 'degraded' || status === 'unconfigured') return 'warn';
  if (status === 'offline' || status === 'key_rejected') return 'bad';
  return 'off';
};

/** `optional`: uma chave que não faz falta para os dados (sem ela, a fonte funciona na mesma). */
const Status_Badge = ({ status, optional = false }: { status: CheckStatus; optional?: boolean }) => {
  const { t } = useTranslation();
  if (optional && status === 'unconfigured') return <span className="status-badge off">{t('status.optionalKey')}</span>;
  return <span className={`status-badge ${statusTone(status)}`}>{t(`status.statuses.${status}`)}</span>;
};

export default Status_Badge;
