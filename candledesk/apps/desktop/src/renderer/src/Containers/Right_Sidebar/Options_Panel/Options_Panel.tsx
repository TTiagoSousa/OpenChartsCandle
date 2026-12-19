import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OPTIONS_CURRENCIES, type OptionsChain, type OptionsCurrency, type OptionsExpiry, type OptionsStrike } from '@candledesk/shared';
import { formatPrice } from '../../../Service/format';
import { formatSize, optionsChain } from '../../../Service/depth';
import './Options_Panel.scss';

/** De quanto em quanto tempo se volta a pedir enquanto o painel está aberto. */
const REFRESH_MS = 60_000;
const RANGES = [10, 25, 50, 0] as const; // % à volta do preço; 0 = todos os strikes
type Range = (typeof RANGES)[number];

/** A largura de um elemento, atualizada quando o painel muda de tamanho. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(300);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth || 300));
    observer.observe(el);
    setWidth(el.clientWidth || 300);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

const ROW_H = 14;
const LABEL_W = 64;

/** O interesse aberto por strike: puts para a esquerda, calls para a direita (em borboleta). */
function Oi_Chart({ expiry, strikes, width }: { expiry: OptionsExpiry; strikes: OptionsStrike[]; width: number }) {
  const { t } = useTranslation();
  const max = Math.max(1e-9, ...strikes.map((s) => Math.max(s.callOi, s.putOi)));
  const half = Math.max(20, (width - LABEL_W) / 2);
  const height = strikes.length * ROW_H + 4;
  // A linha do preço do futuro fica entre os dois strikes que o rodeiam.
  const below = strikes.filter((s) => s.strike <= expiry.underlying).length;
  return (
    <svg className="opt-chart" width={width} height={height} role="img" aria-label={t('tools.options.oiChart')}>
      {strikes.map((s, i) => {
        const y = i * ROW_H + 2;
        const pain = s.strike === expiry.maxPain;
        return (
          <g key={s.strike}>
            {pain && <rect className="opt-pain-row" x={0} y={y} width={width} height={ROW_H} />}
            <rect className="opt-put" x={half - (s.putOi / max) * half} y={y + 2} width={(s.putOi / max) * half} height={ROW_H - 4}>
              <title>{`${t('tools.options.puts')} ${s.strike}: ${formatSize(s.putOi)}`}</title>
            </rect>
            <text className={`opt-strike ${pain ? 'pain' : ''}`} x={half + LABEL_W / 2} y={y + ROW_H - 3} textAnchor="middle">
              {formatPrice(s.strike, s.strike < 10 ? 2 : 0)}
            </text>
            <rect className="opt-call" x={half + LABEL_W} y={y + 2} width={(s.callOi / max) * half} height={ROW_H - 4}>
              <title>{`${t('tools.options.calls')} ${s.strike}: ${formatSize(s.callOi)}`}</title>
            </rect>
          </g>
        );
      })}
      {below > 0 && below < strikes.length && <line className="opt-spot" x1={0} x2={width} y1={below * ROW_H + 2} y2={below * ROW_H + 2} />}
    </svg>
  );
}

/** O sorriso da volatilidade: a IV de marcação (da opção fora do dinheiro) por strike. */
function Smile_Chart({ expiry, strikes, width }: { expiry: OptionsExpiry; strikes: OptionsStrike[]; width: number }) {
  const { t } = useTranslation();
  const points = strikes.filter((s): s is OptionsStrike & { iv: number } => s.iv !== null);
  if (points.length < 2) return <p className="muted small pad">{t('tools.options.noSmile')}</p>;
  const height = 150;
  const pad = { l: 34, r: 8, t: 8, b: 18 };
  const [x0, x1] = [points[0].strike, points[points.length - 1].strike];
  const ivs = points.map((p) => p.iv);
  const [y0, y1] = [Math.min(...ivs), Math.max(...ivs)];
  const yLo = y0 - (y1 - y0) * 0.1 - 0.5;
  const yHi = y1 + (y1 - y0) * 0.1 + 0.5;
  const sx = (v: number) => pad.l + ((v - x0) / (x1 - x0 || 1)) * (width - pad.l - pad.r);
  const sy = (v: number) => pad.t + (1 - (v - yLo) / (yHi - yLo)) * (height - pad.t - pad.b);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${sx(p.strike).toFixed(1)},${sy(p.iv).toFixed(1)}`).join(' ');
  const spot = expiry.underlying >= x0 && expiry.underlying <= x1 ? sx(expiry.underlying) : null;
  return (
    <svg className="opt-chart" width={width} height={height} role="img" aria-label={t('tools.options.smile')}>
      {[yLo, (yLo + yHi) / 2, yHi].map((v) => (
        <g key={v}>
          <line className="opt-grid" x1={pad.l} x2={width - pad.r} y1={sy(v)} y2={sy(v)} />
          <text className="opt-axis" x={pad.l - 4} y={sy(v) + 3} textAnchor="end">
            {`${v.toFixed(0)}%`}
          </text>
        </g>
      ))}
      {spot !== null && <line className="opt-spot" x1={spot} x2={spot} y1={pad.t} y2={height - pad.b} />}
      <path className="opt-smile" d={path} />
      {points.map((p) => (
        <circle key={p.strike} className="opt-dot" cx={sx(p.strike)} cy={sy(p.iv)} r={2}>
          <title>{`${p.strike}: ${p.iv.toFixed(1)}%`}</title>
        </circle>
      ))}
      <text className="opt-axis" x={pad.l} y={height - 4}>
        {formatPrice(x0, 0)}
      </text>
      <text className="opt-axis" x={width - pad.r} y={height - 4} textAnchor="end">
        {formatPrice(x1, 0)}
      </text>
    </svg>
  );
}

/** As opções de BTC e ETH da Deribit: interesse aberto por strike, rácio put/call, dor máxima e sorriso. */
const Options_Panel = () => {
  const { t, i18n } = useTranslation();
  const [currency, setCurrency] = useState<OptionsCurrency>('BTC');
  const [chain, setChain] = useState<OptionsChain | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [range, setRange] = useState<Range>(25);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [boxRef, width] = useWidth<HTMLDivElement>();

  useEffect(() => {
    let alive = true;
    const load = async () => {
      setBusy(true);
      try {
        const next = await optionsChain(currency);
        if (!alive) return;
        setChain(next);
        setError(null);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (alive) setBusy(false);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [currency, reload]);

  const current = chain?.currency === currency ? chain : null;
  const expiry = current?.expiries.find((e) => e.code === code) ?? current?.expiries[0] ?? null;
  const strikes = useMemo(() => {
    if (!expiry) return [];
    const near = (s: OptionsStrike) => !range || Math.abs(s.strike / expiry.underlying - 1) <= range / 100;
    return expiry.strikes.filter((s) => near(s) && (s.callOi > 0 || s.putOi > 0 || s.iv !== null));
  }, [expiry, range]);

  const locale = i18n.language === 'en' ? 'en-GB' : 'pt-PT';
  const expiryLabel = (e: OptionsExpiry) => {
    const days = Math.max(0, Math.ceil((e.expiry - Date.now()) / 86_400_000));
    return `${new Date(e.expiry).toLocaleDateString(locale, { day: '2-digit', month: 'short', year: '2-digit', timeZone: 'UTC' })} · ${t('tools.options.days', { count: days })}`;
  };

  return (
    <div className="panel options-panel">
      <div className="panel-head">
        <strong>{t('tools.options.title')}</strong>
        <div className="panel-actions">
          <button className="icon-btn" onClick={() => setReload((n) => n + 1)} disabled={busy} title={t('tools.options.refresh')} aria-label={t('tools.options.refresh')}>
            <RefreshCw size={14} className={busy ? 'spin' : ''} />
          </button>
        </div>
      </div>
      <div className="opt-controls">
        <div className="segmented">
          {OPTIONS_CURRENCIES.map((c) => (
            <button
              key={c}
              className={currency === c ? 'on' : ''}
              onClick={() => {
                setCurrency(c);
                setCode(null);
              }}
            >
              {c}
            </button>
          ))}
        </div>
        <select className="input compact opt-expiry" value={expiry?.code ?? ''} onChange={(e) => setCode(e.target.value)} aria-label={t('tools.options.expiry')} disabled={!current}>
          {current?.expiries.map((e) => (
            <option key={e.code} value={e.code}>
              {expiryLabel(e)}
            </option>
          ))}
        </select>
        <select className="input compact opt-range" value={range} onChange={(e) => setRange(Number(e.target.value) as Range)} aria-label={t('tools.options.range')} title={t('tools.options.range')}>
          {RANGES.map((r) => (
            <option key={r} value={r}>
              {r ? `±${r}%` : t('tools.options.allStrikes')}
            </option>
          ))}
        </select>
      </div>
      <div className="opt-body" ref={boxRef}>
        {error && !current && <p className="muted empty">{t('tools.options.error', { message: error })}</p>}
        {!error && !current && <p className="muted empty">{t('tools.options.loading')}</p>}
        {current && !expiry && <p className="muted empty">{t('tools.options.empty')}</p>}
        {expiry && (
          <>
            <dl className="opt-stats">
              <dt>{t('tools.options.underlying')}</dt>
              <dd>{formatPrice(expiry.underlying, 2)}</dd>
              <dt>{t('tools.options.maxPain')}</dt>
              <dd className="pain">{expiry.maxPain !== null ? formatPrice(expiry.maxPain, 0) : '—'}</dd>
              <dt>{t('tools.options.pcr')}</dt>
              <dd>{expiry.putCallRatio !== null ? expiry.putCallRatio.toFixed(2) : '—'}</dd>
              <dt>{t('tools.options.totalOi')}</dt>
              <dd>
                <span className="up">{formatSize(expiry.callOi)}</span> / <span className="down">{formatSize(expiry.putOi)}</span> {current?.currency}
              </dd>
            </dl>
            <div className="opt-section">
              <span>{t('tools.options.oiChart')}</span>
              <span className="opt-legend">
                <i className="put" />
                {t('tools.options.puts')}
                <i className="call" />
                {t('tools.options.calls')}
              </span>
            </div>
            {strikes.length ? <Oi_Chart expiry={expiry} strikes={strikes} width={width} /> : <p className="muted small pad">{t('tools.options.empty')}</p>}
            <div className="opt-section">
              <span>{t('tools.options.smile')}</span>
            </div>
            <Smile_Chart expiry={expiry} strikes={strikes} width={width} />
            <p className="muted small pad">{t('tools.options.source', { time: new Date(current!.fetchedAt).toLocaleTimeString(locale) })}</p>
          </>
        )}
      </div>
    </div>
  );
};

export default Options_Panel;
