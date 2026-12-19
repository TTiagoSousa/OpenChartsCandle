import { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  annualizedFunding,
  isPerpetual,
  providerInfo,
  type DerivativesSnapshot,
  type FundingPoint,
  type Liquidation,
  type OpenInterestPeriod,
  type OpenInterestPoint,
} from '@candledesk/shared';
import { useCharts } from '../../../Contexts/Charts_Context';
import { formatPrice, formatVolume } from '../../../Service/format';
import { countdown, formatRate, subscribeLiquidations } from '../../../Service/derivatives';
import './Derivatives_Panel.scss';

/** O resumo atualiza-se a cada 15 s; os históricos a cada minuto. */
const SNAPSHOT_MS = 15_000;
const HISTORY_MS = 60_000;
const MAX_LIQUIDATIONS = 100;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Uma linha pequena com os valores, da esquerda (mais antigo) para a direita. */
const Sparkline = ({ values, height = 44 }: { values: number[]; height?: number }) => {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const w = 100;
  const points = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(2)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(2)}`).join(' ');
  const up = values[values.length - 1] >= values[0];
  return (
    <svg className={`deriv-spark ${up ? 'up' : 'down'}`} viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" height={height} aria-hidden>
      <polyline points={points} fill="none" vectorEffect="non-scaling-stroke" />
    </svg>
  );
};

/** Barras do funding liquidado: para cima positivo, para baixo negativo. */
const FundingBars = ({ points, height = 40 }: { points: FundingPoint[]; height?: number }) => {
  if (!points.length) return null;
  const max = Math.max(...points.map((p) => Math.abs(p.rate))) || 1;
  const w = 100 / points.length;
  const mid = height / 2;
  return (
    <svg className="deriv-bars" viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" height={height} aria-hidden>
      <line x1="0" x2="100" y1={mid} y2={mid} vectorEffect="non-scaling-stroke" />
      {points.map((p, i) => {
        const h = Math.max(0.5, (Math.abs(p.rate) / max) * (mid - 1));
        return <rect key={p.time} className={p.rate >= 0 ? 'up' : 'down'} x={i * w + w * 0.15} width={w * 0.7} y={p.rate >= 0 ? mid - h : mid} height={h} />;
      })}
    </svg>
  );
};

const Derivatives_Panel = () => {
  const { t, i18n } = useTranslation();
  const charts = useCharts();
  const symbol = charts.activeSymbol;
  const perp = !!symbol && isPerpetual(symbol);
  const precision = symbol ? charts.symbolInfo(symbol)?.precision : undefined;

  const [snap, setSnap] = useState<DerivativesSnapshot | null>(null);
  const [snapError, setSnapError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [period, setPeriod] = useState<OpenInterestPeriod>('1h');
  const [oiHistory, setOiHistory] = useState<OpenInterestPoint[]>([]);
  const [fundingHistory, setFundingHistory] = useState<FundingPoint[]>([]);
  const [liquidations, setLiquidations] = useState<Liquidation[]>([]);

  // O resumo (funding e posições em aberto), de 15 em 15 s.
  useEffect(() => {
    setSnap(null);
    setSnapError(null);
    if (!symbol || !perp) return;
    let alive = true;
    const load = async () => {
      setBusy(true);
      try {
        const s = await window.candledesk.derivatives.snapshot(symbol);
        if (alive) {
          setSnap(s);
          setSnapError(null);
        }
      } catch (e) {
        if (alive) setSnapError(errorText(e));
      } finally {
        if (alive) setBusy(false);
      }
    };
    void load();
    const timer = setInterval(() => void load(), SNAPSHOT_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [symbol, perp, reload]);

  const features = snap?.supported ? snap.features : null;
  const periods = features?.openInterestHistory ?? [];
  const shownPeriod = periods.includes(period) ? period : periods[0];

  // O histórico das posições em aberto, no período escolhido.
  useEffect(() => {
    setOiHistory([]);
    if (!symbol || !shownPeriod) return;
    let alive = true;
    const load = () =>
      window.candledesk.derivatives.openInterestHistory(symbol, shownPeriod, 200).then(
        (rows) => alive && setOiHistory(rows),
        () => undefined,
      );
    void load();
    const timer = setInterval(() => void load(), HISTORY_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [symbol, shownPeriod, reload]);

  // O funding liquidado (as últimas 90 vezes).
  const hasFundingHistory = !!features?.fundingHistory;
  useEffect(() => {
    setFundingHistory([]);
    if (!symbol || !hasFundingHistory) return;
    let alive = true;
    void window.candledesk.derivatives.fundingHistory(symbol, 90).then(
      (rows) => alive && setFundingHistory(rows),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [symbol, hasFundingHistory, reload]);

  // As liquidações em tempo real.
  const hasLiquidations = !!features?.liquidations;
  useEffect(() => {
    setLiquidations([]);
    if (!symbol || !hasLiquidations) return;
    return subscribeLiquidations(symbol, (l) => setLiquidations((list) => [l, ...list].slice(0, MAX_LIQUIDATIONS)));
  }, [symbol, hasLiquidations]);

  // O relógio da contagem decrescente.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const totals = useMemo(
    () =>
      liquidations.reduce(
        (acc, l) => {
          acc[l.side] += l.value;
          return acc;
        },
        { long: 0, short: 0 },
      ),
    [liquidations],
  );

  const timeFmt = useMemo(() => new Intl.DateTimeFormat(i18n.language === 'en' ? 'en-GB' : 'pt-PT', { hour: '2-digit', minute: '2-digit', second: '2-digit' }), [i18n.language]);

  const head = (
    <div className="panel-head">
      <strong>{t('tools.derivatives.title')}</strong>
      <div className="panel-actions">
        {perp && (
          <button className="icon-btn" onClick={() => setReload((n) => n + 1)} title={t('tools.derivatives.refresh')} aria-label={t('tools.derivatives.refresh')}>
            <RefreshCw size={14} className={busy ? 'spin' : ''} />
          </button>
        )}
      </div>
    </div>
  );

  if (!symbol || !perp) {
    return (
      <div className="panel derivatives-panel">
        {head}
        <p className="muted empty">{symbol ? t('tools.derivatives.onlyPerps', { symbol }) : t('tools.derivatives.noChart')}</p>
      </div>
    );
  }

  if (snap && !snap.supported) {
    return (
      <div className="panel derivatives-panel">
        {head}
        <p className="muted empty">{t('tools.derivatives.unsupported', { symbol })}</p>
      </div>
    );
  }

  const f = snap?.funding ?? null;
  const oi = snap?.openInterest ?? null;
  const fundingAvg = fundingHistory.length ? fundingHistory.reduce((s, p) => s + p.rate, 0) / fundingHistory.length : null;
  const first = oiHistory[0];
  const oiChange = first && oi ? (oi.openInterest - first.openInterest) / first.openInterest : null;
  const provider = snap?.provider ? (providerInfo(snap.provider)?.name ?? snap.provider) : null;

  return (
    <div className="panel derivatives-panel">
      {head}
      <div className="deriv-body">
        <div className="deriv-symbol">
          <strong>{symbol}</strong>
          {provider && <span className="muted small">{t('tools.derivatives.source', { name: provider })}</span>}
        </div>
        {snapError && <p className="error-text small pad">{t('tools.derivatives.error', { message: snapError })}</p>}

        <section className="deriv-section">
          <h3>{t('tools.derivatives.funding')}</h3>
          {f ? (
            <>
              <div className="deriv-big">
                <span className={`big ${f.rate >= 0 ? 'up' : 'down'}`}>{formatRate(f.rate)}</span>
                <span className="muted small">
                  {t('tools.derivatives.annualized')} {formatRate(annualizedFunding(f.rate, f.intervalHours), 2)}
                </span>
              </div>
              <dl className="wl-stats">
                <dt>{t('tools.derivatives.next')}</dt>
                <dd>{f.nextFundingTime ? countdown(f.nextFundingTime, now) : '—'}</dd>
                <dt>{t('tools.derivatives.interval')}</dt>
                <dd>{t('tools.derivatives.hours', { hours: f.intervalHours })}</dd>
                <dt>{t('tools.derivatives.mark')}</dt>
                <dd>{f.markPrice !== null ? formatPrice(f.markPrice, precision) : '—'}</dd>
                <dt>{t('tools.derivatives.index')}</dt>
                <dd>{f.indexPrice !== null ? formatPrice(f.indexPrice, precision) : '—'}</dd>
              </dl>
            </>
          ) : (
            <p className="muted small">{snap?.errors.funding ? t('tools.derivatives.error', { message: snap.errors.funding }) : t('tools.derivatives.loading')}</p>
          )}
          {fundingHistory.length > 0 && (
            <div className="deriv-history">
              <FundingBars points={fundingHistory} />
              <span className="muted small">
                {t('tools.derivatives.fundingHistory', { count: fundingHistory.length })}
                {fundingAvg !== null && f && ` · ${t('tools.derivatives.average')} ${formatRate(fundingAvg)} (${formatRate(annualizedFunding(fundingAvg, f.intervalHours), 2)}/${t('tools.derivatives.year')})`}
              </span>
            </div>
          )}
        </section>

        <section className="deriv-section">
          <h3>{t('tools.derivatives.openInterest')}</h3>
          {oi ? (
            <>
              <div className="deriv-big">
                <span className="big">{formatVolume(oi.openInterest)}</span>
                {oi.value !== null && <span className="muted small">≈ {formatVolume(oi.value)}</span>}
                {oiChange !== null && Number.isFinite(oiChange) && (
                  <span className={`small ${oiChange >= 0 ? 'up' : 'down'}`}>
                    {formatRate(oiChange, 2)} ({oiHistory.length} × {shownPeriod})
                  </span>
                )}
              </div>
            </>
          ) : (
            <p className="muted small">{snap?.errors.openInterest ? t('tools.derivatives.error', { message: snap.errors.openInterest }) : t('tools.derivatives.loading')}</p>
          )}
          {periods.length > 0 ? (
            <>
              <div className="segmented deriv-periods">
                {periods.map((p) => (
                  <button key={p} className={p === shownPeriod ? 'on' : ''} onClick={() => setPeriod(p)}>
                    {p}
                  </button>
                ))}
              </div>
              <Sparkline values={oiHistory.map((p) => p.openInterest)} />
            </>
          ) : (
            snap && <p className="muted small">{t('tools.derivatives.noHistory')}</p>
          )}
        </section>

        <section className="deriv-section deriv-liquidations">
          <h3>{t('tools.derivatives.liquidations')}</h3>
          {!snap ? null : !hasLiquidations ? (
            <p className="muted small">{t('tools.derivatives.liquidationsUnsupported')}</p>
          ) : (
            <>
              <p className="small deriv-totals">
                <span className="down">
                  {t('tools.derivatives.long')} {formatVolume(totals.long)}
                </span>
                <span className="up">
                  {t('tools.derivatives.short')} {formatVolume(totals.short)}
                </span>
              </p>
              {liquidations.length ? (
                <ul className="deriv-liq-list">
                  {liquidations.map((l, i) => (
                    <li key={`${l.time}-${i}`} className={l.side === 'long' ? 'down' : 'up'}>
                      <span className="muted">{timeFmt.format(l.time)}</span>
                      <span>{t(`tools.derivatives.${l.side}`)}</span>
                      <span className="num">{formatPrice(l.price, precision)}</span>
                      <span className="num">{formatVolume(l.value)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">{t('tools.derivatives.liquidationsWaiting')}</p>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
};

export default Derivatives_Panel;
