import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { timeframeById } from '@candledesk/charts';
import { useTools } from '../../Contexts/Tools_Context';
import { useCharts } from '../../Contexts/Charts_Context';
import { datafeed, TIMEFRAME_IDS } from '../../Service/datafeed';
import { screen, type ScreenRow } from '../../Service/screener';
import { formatPrice, formatSigned } from '../../Service/format';

type Col = 'symbol' | 'changePct' | 'rsi' | 'macdHist' | 'trend' | 'rvol' | 'percentB' | 'score';

const Screener_Panel = () => {
  const { t } = useTranslation();
  const tools = useTools();
  const charts = useCharts();
  const [tf, setTf] = useState('60');
  const [rows, setRows] = useState<ScreenRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<'all' | 'buy' | 'sell'>('all');
  const [sort, setSort] = useState<{ col: Col; dir: 1 | -1 }>({ col: 'score', dir: -1 });

  const run = async () => {
    setBusy(true);
    const symbols = tools.watchlist.items.flatMap((i) => (i.kind === 'symbol' ? [i.symbol] : []));
    const timeframe = timeframeById(tf);
    const results = await Promise.all(
      symbols.map(async (symbol) => {
        try {
          const res = await datafeed.getBars(symbol, timeframe, { to: Math.floor(Date.now() / 1000) + timeframe.seconds, countBack: 300, signal: new AbortController().signal, firstRequest: true });
          const bars = Array.isArray(res) ? res : res.bars;
          return screen(symbol, bars);
        } catch {
          return null;
        }
      }),
    );
    setRows(results.filter((r): r is ScreenRow => !!r));
    setBusy(false);
  };

  const shown = rows
    .filter((r) => filter === 'all' || (filter === 'buy' ? r.score >= 2 : r.score <= -2))
    .sort((a, b) => {
      const va = a[sort.col] ?? -Infinity;
      const vb = b[sort.col] ?? -Infinity;
      return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
    });

  const th = (col: Col, label: string) => (
    <th>
      <button className={sort.col === col ? 'sorted' : ''} onClick={() => setSort((s) => ({ col, dir: s.col === col ? (s.dir === 1 ? -1 : 1) : -1 }))}>
        {label}
        {sort.col === col ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );

  return (
    <div className="panel screener-panel">
      <div className="panel-head">
        <strong>{t('tools.screener.title')}</strong>
        <div className="panel-actions">
          <select className="input compact" value={tf} onChange={(e) => setTf(e.target.value)} aria-label={t('tools.screener.timeframe')}>
            {TIMEFRAME_IDS.map((id) => (
              <option key={id} value={id}>
                {timeframeById(id).short}
              </option>
            ))}
          </select>
          <button className="btn" onClick={() => void run()} disabled={busy}>
            <RefreshCw size={14} className={busy ? 'spin' : ''} />
            {t('tools.screener.scan')}
          </button>
        </div>
      </div>
      <p className="muted small pad">{t('tools.screener.intro', { name: tools.watchlist.name })}</p>
      <div className="segmented pad">
        {(['all', 'buy', 'sell'] as const).map((f) => (
          <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
            {t(`tools.screener.filters.${f}`)}
          </button>
        ))}
      </div>
      <div className="screener-table">
        <table>
          <thead>
            <tr>
              {th('symbol', t('tools.watchlist.symbol'))}
              {th('changePct', '%')}
              {th('rsi', 'RSI')}
              {th('macdHist', 'MACD')}
              {th('trend', 'EMA')}
              {th('rvol', 'RVOL')}
              {th('percentB', '%B')}
              {th('score', t('tools.screener.rating'))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.symbol} onClick={() => charts.openSymbol(r.symbol)} title={formatPrice(r.last, charts.symbolInfo(r.symbol)?.precision)}>
                <td className="sym">{r.symbol}</td>
                <td className={r.changePct >= 0 ? 'up' : 'down'}>{formatSigned(r.changePct, 2)}</td>
                <td className={r.rsi !== null && r.rsi < 30 ? 'up' : r.rsi !== null && r.rsi > 70 ? 'down' : ''}>{r.rsi?.toFixed(1) ?? '—'}</td>
                <td className={(r.macdHist ?? 0) >= 0 ? 'up' : 'down'}>
                  {r.macdCross === 1 ? '↗' : r.macdCross === -1 ? '↘' : r.macdHist !== null ? (r.macdHist >= 0 ? '+' : '−') : '—'}
                </td>
                <td className={r.trend > 0 ? 'up' : r.trend < 0 ? 'down' : ''}>{r.trend > 0 ? '▲' : r.trend < 0 ? '▼' : '•'}</td>
                <td>{r.rvol?.toFixed(2) ?? '—'}</td>
                <td>{r.percentB?.toFixed(2) ?? '—'}</td>
                <td>
                  <span className={`rating ${r.rating}`}>{t(`tools.screener.ratings.${r.rating}`)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && !busy && <p className="muted empty">{t('tools.screener.empty')}</p>}
      </div>
    </div>
  );
};

export default Screener_Panel;
