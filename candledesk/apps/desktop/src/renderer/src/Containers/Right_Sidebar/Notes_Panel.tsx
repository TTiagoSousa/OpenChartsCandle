import { useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTools } from '../../Contexts/Tools_Context';
import { useCharts, useQuotes } from '../../Contexts/Charts_Context';
import { useDialog } from '../../Contexts/Dialog_Context';
import { formatDateTime, formatPrice } from '../../Service/format';

const Notes_Panel = () => {
  const { t, i18n } = useTranslation();
  const tools = useTools();
  const charts = useCharts();
  const dialog = useDialog();
  const [text, setText] = useState('');
  const [all, setAll] = useState(false);
  const symbol = charts.activeSymbol;
  const quotes = useQuotes(symbol ? [symbol] : []);

  const notes = all ? tools.notes : tools.notes.filter((n) => n.symbol === symbol);

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!symbol || !text.trim()) return;
    tools.addNote({ symbol, text: text.trim(), price: quotes[symbol]?.last ?? null, timeframe: charts.activeTimeframe });
    setText('');
  };

  return (
    <div className="panel notes-panel">
      <div className="panel-head">
        <strong>{all ? t('tools.notes.all') : t('tools.notes.title', { symbol: symbol ?? '' })}</strong>
        <label className="check small">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          {t('tools.notes.showAll')}
        </label>
      </div>
      {symbol && (
        <form className="note-form" onSubmit={add}>
          <textarea
            className="input"
            rows={3}
            maxLength={5000}
            placeholder={t('tools.notes.placeholder')}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) add(e);
            }}
          />
          <button className="btn primary" disabled={!text.trim()}>
            {t('tools.notes.add')}
          </button>
        </form>
      )}
      <ul className="note-list">
        {notes.map((n) => (
          <li key={n.id}>
            <div className="note-meta">
              <button className="link" onClick={() => charts.openSymbol(n.symbol)}>
                {n.symbol}
              </button>
              <span className="muted small">
                {formatDateTime(n.createdAt, i18n.language)}
                {n.price !== null ? ` · ${formatPrice(n.price, charts.symbolInfo(n.symbol)?.precision)}` : ''}
                {n.timeframe ? ` · ${n.timeframe}` : ''}
              </span>
              <button
                className="icon-btn danger"
                onClick={async () => (await dialog.confirm(t('tools.notes.confirmDelete'))) && tools.removeNote(n.id)}
                aria-label={t('actions.delete')}
              >
                <Trash2 size={13} />
              </button>
            </div>
            <p>{n.text}</p>
          </li>
        ))}
        {!notes.length && <p className="muted empty">{t('tools.notes.empty')}</p>}
      </ul>
    </div>
  );
};

export default Notes_Panel;
