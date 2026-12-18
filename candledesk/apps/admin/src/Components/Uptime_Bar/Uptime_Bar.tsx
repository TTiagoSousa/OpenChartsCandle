import { useTranslation } from 'react-i18next';
import type { HistoryBucket } from '../../Service/endPoints';
import { dateTime, percent } from '../../Service/format';
import { statusTone } from '../Status_Badge/Status_Badge';
import './Uptime_Bar.scss';

/** Uma barra por bocado do histórico, com a cor do pior estado que teve. */
const Uptime_Bar = ({ buckets }: { buckets: HistoryBucket[] }) => {
  const { t } = useTranslation();
  return (
    <div className="uptime-bar" aria-label={t('status.history')}>
      {buckets.map((b) => (
        <span
          key={b.from}
          className={`tick ${b.worst ? statusTone(b.worst) : 'none'}`}
          title={`${dateTime(b.from)} · ${percent(b.uptime)}${b.avgLatencyMs !== null ? ` · ${b.avgLatencyMs} ms` : ''}`}
        />
      ))}
    </div>
  );
};

export default Uptime_Bar;
