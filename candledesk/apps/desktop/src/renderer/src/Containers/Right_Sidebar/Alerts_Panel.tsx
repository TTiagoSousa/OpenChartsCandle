import { useEffect, useState, type FormEvent } from 'react';
import { Bell, BellOff, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AlertCondition, PriceAlert } from '../../../../preload/models';
import { useTools } from '../../Contexts/Tools_Context';
import { useCharts, useQuotes } from '../../Contexts/Charts_Context';
import { useDialog } from '../../Contexts/Dialog_Context';
import { formatDateTime, formatPrice } from '../../Service/format';

const CONDITIONS: AlertCondition[] = ['crossing', 'crossing_up', 'crossing_down', 'greater', 'less'];

interface Draft {
  id?: string;
  symbol: string;
  condition: AlertCondition;
  price: string;
  message: string;
  once: boolean;
}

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
  const symbolForQuote = draft?.symbol ?? charts.activeSymbol ?? '';
  const quotes = useQuotes(symbolForQuote ? [symbolForQuote] : []);

  const open = (symbol: string, price?: number) => {
    const last = quotes[symbol]?.last;
    const p = price ?? last;
    setDraft({ symbol, condition: 'crossing', price: p !== undefined ? String(+p.toFixed(charts.symbolInfo(symbol)?.precision ?? 4)) : '', message: '', once: true });
  };

  useEffect(() => {
    if (request) open(request.symbol, request.price);
  }, [request?.nonce]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const price = Number(draft.price.replace(',', '.'));
    if (!Number.isFinite(price) || !draft.symbol) return;
    tools.saveAlert({ id: draft.id, symbol: draft.symbol, condition: draft.condition, price, message: draft.message.trim(), once: draft.once, active: true });
    setDraft(null);
  };

  const edit = (a: PriceAlert) => setDraft({ id: a.id, symbol: a.symbol, condition: a.condition, price: String(a.price), message: a.message, once: a.once });

  const remove = async (a: PriceAlert) => {
    if (await dialog.confirm(t('tools.alerts.confirmDelete', { symbol: a.symbol, price: a.price }))) tools.removeAlert(a.id);
  };

  const sorted = [...tools.alerts].sort((a, b) => Number(b.active) - Number(a.active) || b.createdAt.localeCompare(a.createdAt));

  return (
    <div className="panel alerts-panel">
      <div className="panel-head">
        <strong>{t('tools.alerts.title')}</strong>
        <div className="panel-actions">
          <button className="icon-btn" disabled={!charts.activeSymbol} onClick={() => charts.activeSymbol && open(charts.activeSymbol)} title={t('tools.alerts.new')} aria-label={t('tools.alerts.new')}>
            <Plus size={16} />
          </button>
        </div>
      </div>

      {draft && (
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
          <label className="check">
            <input type="checkbox" checked={draft.once} onChange={(e) => setDraft({ ...draft, once: e.target.checked })} />
            {t('tools.alerts.once')}
          </label>
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setDraft(null)}>
              {t('actions.cancel')}
            </button>
            <button className="btn primary">{t('actions.save')}</button>
          </div>
        </form>
      )}

      <ul className="alert-list">
        {sorted.map((a) => (
          <li key={a.id} className={a.active ? '' : 'inactive'}>
            <button className="alert-main" onClick={() => charts.openSymbol(a.symbol)}>
              <strong>{a.symbol}</strong>
              <span>
                {t(`tools.alerts.conditions.${a.condition}`)} {formatPrice(a.price, charts.symbolInfo(a.symbol)?.precision)}
              </span>
              {a.message && <span className="muted">{a.message}</span>}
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
    </div>
  );
};

export default Alerts_Panel;
