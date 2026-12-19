import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { depthStats, depthSteps, groupDepth, stepDecimals, supportsDepth, type DepthBook, type DepthLevel } from '@candledesk/shared';
import { useCharts } from '../../../Contexts/Charts_Context';
import { formatPrice } from '../../../Service/format';
import { formatSize, subscribeDepth } from '../../../Service/depth';
import './Order_Book_Panel.scss';

/** Níveis pedidos de cada lado (chegam para agrupar até 1000 passos de preço sem ficar vazio). */
const LEVELS = 300;
/** Linhas de cada lado no ecrã, no máximo (o painel mostra as que couberem). */
const ROWS = 40;

interface Row extends DepthLevel {
  total: number;
}

/** Junta o total acumulado a partir do melhor preço. */
const withTotals = (levels: DepthLevel[]): Row[] => {
  let total = 0;
  return levels.map((l) => ({ ...l, total: (total += l.size) }));
};

/** O livro de ordens (L2) do símbolo do gráfico ativo, como a escada do TradingView. */
const Order_Book_Panel = () => {
  const { t } = useTranslation();
  const charts = useCharts();
  const symbol = charts.activeSymbol;
  const info = symbol ? charts.symbolInfo(symbol) : undefined;
  const supported = supportsDepth(info);
  const tick = info ? 10 ** -info.precision : 0;
  const steps = useMemo(() => depthSteps(tick), [tick]);
  const [step, setStep] = useState(0);
  const [book, setBook] = useState<DepthBook | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setBook(null);
    setError(null);
    setStep(0);
    if (!symbol || !supported) return;
    return subscribeDepth(symbol, LEVELS, (e) => {
      if (e.type === 'depth') {
        setBook(e.depth);
        setError(null);
      } else setError(e.message);
    });
  }, [symbol, supported]);

  const size = step || steps[0] || 0;
  const grouped = useMemo(() => (book ? groupDepth(book, size, ROWS) : null), [book, size]);
  const asks = useMemo(() => withTotals(grouped?.asks ?? []), [grouped]);
  const bids = useMemo(() => withTotals(grouped?.bids ?? []), [grouped]);
  const max = Math.max(1e-12, ...asks.map((r) => r.size), ...bids.map((r) => r.size));
  const stats = book ? depthStats(book) : null;
  // Os preços agrupados são múltiplos do degrau: chegam as casas decimais dele.
  const price = (v: number) => formatPrice(v, stepDecimals(size));

  const row = (r: Row, side: 'bid' | 'ask') => (
    <div key={r.price} className={`ob-row ${side}`}>
      <span className="ob-bar" style={{ width: `${(r.size / max) * 100}%` }} />
      <span className="ob-price">{price(r.price)}</span>
      <span className="ob-num">{formatSize(r.size)}</span>
      <span className="ob-num">{formatSize(r.total)}</span>
    </div>
  );

  return (
    <div className="panel order-book-panel">
      <div className="panel-head">
        <strong>{t('tools.orderBook.title', { symbol: symbol ?? '' })}</strong>
        {supported && steps.length > 0 && (
          <div className="panel-actions">
            <select className="input compact" value={size} onChange={(e) => setStep(Number(e.target.value))} aria-label={t('tools.orderBook.grouping')} title={t('tools.orderBook.grouping')}>
              {steps.map((s) => (
                <option key={s} value={s}>
                  {formatPrice(s, stepDecimals(s))}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {!symbol && <p className="muted empty">{t('tools.orderBook.noSymbol')}</p>}
      {symbol && !supported && <p className="muted empty">{t('tools.orderBook.unsupported')}</p>}
      {symbol && supported && (
        <>
          <div className="ob-header">
            <span>{t('tools.orderBook.price')}</span>
            <span>{t('tools.orderBook.size')}</span>
            <span>{t('tools.orderBook.total')}</span>
          </div>
          {!book && <p className="muted empty">{error ?? t('tools.orderBook.connecting')}</p>}
          {book && (
            <div className="ob-ladder">
              <div className="ob-side asks">{asks.map((r) => row(r, 'ask'))}</div>
              <div className="ob-spread" title={t('tools.orderBook.spreadHint')}>
                <strong>{stats?.mid !== null && stats?.mid !== undefined ? formatPrice(stats.mid, (info?.precision ?? 2) + 1) : '—'}</strong>
                <span className="muted">
                  {t('tools.orderBook.spread')}{' '}
                  {stats?.spread !== null && stats?.spread !== undefined && stats.mid
                    ? `${formatPrice(stats.spread, info?.precision)} · ${((stats.spread / stats.mid) * 10_000).toFixed(1)} bps`
                    : '—'}
                </span>
              </div>
              <div className="ob-side bids">{bids.map((r) => row(r, 'bid'))}</div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default Order_Book_Panel;
