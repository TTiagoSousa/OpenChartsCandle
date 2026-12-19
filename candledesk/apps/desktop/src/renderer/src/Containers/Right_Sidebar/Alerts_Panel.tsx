import { useEffect, useState, type FormEvent } from 'react';
import { Bell, BellOff, Eraser, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { alertExpired, ALERT_CONDITIONS, DEFAULT_REPEAT_MINUTES, MAX_REPEAT_MINUTES } from '@candledesk/shared';
import type { AlertCondition, PriceAlert } from '../../../../preload/models';
import { useTools } from '../../Contexts/Tools_Context';
import { useCharts, useQuotes } from '../../Contexts/Charts_Context';
import { useDialog } from '../../Contexts/Dialog_Context';
import { formatDateTime, formatPrice } from '../../Service/format';

const CONDITIONS = ALERT_CONDITIONS;

interface Draft {
  id?: string;
  symbol: string;
  condition: AlertCondition;
  price: string;
  message: string;
  once: boolean;
  /** "Sempre": a pausa entre disparos, em minutos (texto do campo). */
  repeat: string;
  /** A data de expiração no formato do <input type="datetime-local"> (vazio = não expira). */
  expires: string;
}

/** Uma data ISO no formato do <input type="datetime-local">, na hora deste computador. */
const toLocalInput = (iso?: string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const fromLocalInput = (value: string): string | undefined => {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};

export interface AlertRequest {
  symbol: string;
  price?: number;
  nonce: number;
}

const Alerts_Panel = ({ request }: { request: AlertRequest | null }) => {
  const { t, i18n } = useTranslation();
  const tools = useTools();
  const charts = useCharts();
  const dialog = useDialog();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [view, setView] = useState<'alerts' | 'log'>('alerts');
  const symbolForQuote = draft?.symbol ?? charts.activeSymbol ?? '';
  const quotes = useQuotes(symbolForQuote ? [symbolForQuote] : []);

  const open = (symbol: string, price?: number) => {
    const last = quotes[symbol]?.last;
    const p = price ?? last;
    setView('alerts');
    setDraft({
      symbol,
      condition: 'crossing',
      price: p !== undefined ? String(+p.toFixed(charts.symbolInfo(symbol)?.precision ?? 4)) : '',
      message: '',
      once: true,
      repeat: String(DEFAULT_REPEAT_MINUTES),
      expires: '',
    });
  };

  useEffect(() => {
    if (request) open(request.symbol, request.price);
  }, [request?.nonce]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const price = Number(draft.price.replace(',', '.'));
    if (!Number.isFinite(price) || !draft.symbol) return;
    const repeat = Number(draft.repeat);
    tools.saveAlert({
      id: draft.id,
      symbol: draft.symbol,
      condition: draft.condition,
      price,
      message: draft.message.trim(),
      once: draft.once,
      repeatMinutes: Number.isFinite(repeat) ? Math.min(MAX_REPEAT_MINUTES, Math.max(1, Math.round(repeat))) : DEFAULT_REPEAT_MINUTES,
      expiresAt: fromLocalInput(draft.expires),
      active: true,
    });
    setDraft(null);
  };

  const edit = (a: PriceAlert) =>
    setDraft({
      id: a.id,
      symbol: a.symbol,
      condition: a.condition,
      price: String(a.price),
      message: a.message,
      once: a.once,
      repeat: String(a.repeatMinutes),
      expires: toLocalInput(a.expiresAt),
    });

  const clearLog = async () => {
    if (await dialog.confirm(t('tools.alerts.confirmClearLog'))) tools.clearAlertLog();
  };

  const remove = async (a: PriceAlert) => {
    if (await dialog.confirm(t('tools.alerts.confirmDelete', { symbol: a.symbol, price: a.price }))) tools.removeAlert(a.id);
  };

  const sorted = [...tools.alerts].sort((a, b) => Number(b.active) - Number(a.active) || b.createdAt.localeCompare(a.createdAt));

  return (
    <div className="panel alerts-panel">
      <div className="panel-head">
        <strong>{t('tools.alerts.title')}</strong>
        <div className="panel-actions">
          {view === 'log' && tools.alertLog.length > 0 && (
            <button className="icon-btn" onClick={() => void clearLog()} title={t('tools.alerts.clearLog')} aria-label={t('tools.alerts.clearLog')}>
              <Eraser size={16} />
            </button>
          )}
          <button className="icon-btn" disabled={!charts.activeSymbol} onClick={() => charts.activeSymbol && open(charts.activeSymbol)} title={t('tools.alerts.new')} aria-label={t('tools.alerts.new')}>
            <Plus size={16} />
          </button>
        </div>
      </div>

      <div className="segmented pad alert-tabs">
        {(['alerts', 'log'] as const).map((v) => (
          <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>
            {t(`tools.alerts.views.${v}`)}
          </button>
        ))}
      </div>

      {draft && view === 'alerts' && (
        <form className="alert-form" onSubmit={save}>
          <label className="field">
            <span>{t('tools.alerts.symbol')}</span>
            <select className="input" value={draft.symbol} onChange={(e) => setDraft({ ...draft, symbol: e.target.value })}>
              {charts.symbols.map((s) => (
                <option key={s.symbol} value={s.symbol}>
                  {s.symbol}
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            <label className="field">
              <span>{t('tools.alerts.condition')}</span>
              <select className="input" value={draft.condition} onChange={(e) => setDraft({ ...draft, condition: e.target.value as AlertCondition })}>
                {CONDITIONS.map((c) => (
                  <option key={c} value={c}>
                    {t(`tools.alerts.conditions.${c}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('tools.alerts.price')}</span>
              <input className="input" inputMode="decimal" value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} required autoFocus />
            </label>
          </div>
          <label className="field">
            <span>{t('tools.alerts.message')}</span>
            <input className="input" value={draft.message} maxLength={200} onChange={(e) => setDraft({ ...draft, message: e.target.value })} />
          </label>
          <div className="row">
            <label className="field">
              <span>{t('tools.alerts.trigger')}</span>
              <select className="input" value={draft.once ? 'once' : 'every'} onChange={(e) => setDraft({ ...draft, once: e.target.value === 'once' })}>
                <option value="once">{t('tools.alerts.once')}</option>
                <option value="every">{t('tools.alerts.everyTime')}</option>
              </select>
            </label>
            {!draft.once && (
              <label className="field">
                <span>{t('tools.alerts.repeatMinutes')}</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={MAX_REPEAT_MINUTES}
                  step={1}
                  value={draft.repeat}
                  onChange={(e) => setDraft({ ...draft, repeat: e.target.value })}
                  required
                />
              </label>
            )}
          </div>
          <label className="field">
            <span>{t('tools.alerts.expires')}</span>
            <input className="input" type="datetime-local" value={draft.expires} onChange={(e) => setDraft({ ...draft, expires: e.target.value })} />
          </label>
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setDraft(null)}>
              {t('actions.cancel')}
            </button>
            <button className="btn primary">{t('actions.save')}</button>
          </div>
        </form>
      )}

      {view === 'log' ? (
        <ul className="alert-list alert-log">
          {tools.alertLog.map((e, i) => (
            <li key={`${e.alertId}-${e.at}-${i}`}>
              <button className="alert-main" onClick={() => charts.openSymbol(e.symbol)}>
                <strong>
                  {e.symbol} · {formatPrice(e.price, charts.symbolInfo(e.symbol)?.precision)}
                </strong>
                <span>
                  {t(`tools.alerts.conditions.${e.condition}`)} {formatPrice(e.level, charts.symbolInfo(e.symbol)?.precision)}
                </span>
                {e.message && <span className="muted">{e.message}</span>}
                <span className="muted small">{formatDateTime(e.at, i18n.language)}</span>
              </button>
            </li>
          ))}
          {!tools.alertLog.length && <p className="muted empty">{t('tools.alerts.logEmpty')}</p>}
        </ul>
      ) : (
      <ul className="alert-list">
        {sorted.map((a) => (
          <li key={a.id} className={a.active ? '' : 'inactive'}>
            <button className="alert-main" onClick={() => charts.openSymbol(a.symbol)}>
              <strong>{a.symbol}</strong>
              <span>
                {t(`tools.alerts.conditions.${a.condition}`)} {formatPrice(a.price, charts.symbolInfo(a.symbol)?.precision)}
              </span>
              {a.message && <span className="muted">{a.message}</span>}
              <span className="muted small">
                {a.once ? t('tools.alerts.once') : t('tools.alerts.everyMinutes', { count: a.repeatMinutes })}
                {a.expiresAt &&
                  ` · ${t(alertExpired(a, Date.now()) ? 'tools.alerts.expired' : 'tools.alerts.expiresAt', { time: formatDateTime(a.expiresAt, i18n.language) })}`}
              </span>
              {a.triggeredAt && (
                <span className="muted small">{t('tools.alerts.triggered', { time: formatDateTime(a.triggeredAt, i18n.language), price: a.triggeredPrice ?? '' })}</span>
              )}
            </button>
            <div className="row-actions">
              <button className="icon-btn" onClick={() => tools.toggleAlert(a.id)} title={a.active ? t('tools.alerts.pause') : t('tools.alerts.resume')} aria-label={a.active ? t('tools.alerts.pause') : t('tools.alerts.resume')}>
                {a.active ? <Bell size={14} /> : <BellOff size={14} />}
              </button>
              <button className="icon-btn" onClick={() => edit(a)} title={t('actions.rename')} aria-label={t('actions.rename')}>
                <Pencil size={14} />
              </button>
              <button className="icon-btn danger" onClick={() => void remove(a)} title={t('actions.delete')} aria-label={t('actions.delete')}>
                <Trash2 size={14} />
              </button>
            </div>
          </li>
        ))}
        {!sorted.length && !draft && <p className="muted empty">{t('tools.alerts.empty')}</p>}
      </ul>
      )}
    </div>
  );
};

export default Alerts_Panel;
