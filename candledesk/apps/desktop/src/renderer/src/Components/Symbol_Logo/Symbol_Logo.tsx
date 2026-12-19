import { useState } from 'react';
import type { SymbolInfo } from '@candledesk/charts';
import { useCharts } from '../../Contexts/Charts_Context';
import { coinIcon, exchangeBadge, monogramColor, stockLogo, symbolParts } from '../../Service/symbolMeta';
import './Symbol_Logo.scss';

interface Props {
  symbol: string;
  size?: number;
  /** Mostra o emblema da corretora no canto, como o TradingView. */
  withExchange?: boolean;
  /** A informação do símbolo, se quem chama já a tem (evita a procura). */
  info?: SymbolInfo;
}

/** O logótipo do ativo (ou um círculo com a inicial) e, opcionalmente, o emblema da corretora. */
const Symbol_Logo = ({ symbol, size = 20, withExchange = false, info }: Props) => {
  const { symbolInfo } = useCharts();
  const meta = info ?? symbolInfo(symbol);
  const parts = symbolParts(symbol, meta);
  const crypto = !meta?.type || meta.type === 'crypto' || (meta.type === 'futures' && parts.perp);
  const remote = stockLogo(symbol, meta);
  const [failed, setFailed] = useState<string | null>(null);
  const icon = (crypto ? coinIcon(parts.base) : undefined) ?? (remote && failed !== remote ? remote : undefined);
  const ex = withExchange && parts.exchange ? exchangeBadge(parts.exchange) : null;
  return (
    <span className="symbol-logo" style={{ width: size, height: size }}>
      {icon ? (
        <img src={icon} alt="" width={size} height={size} draggable={false} loading="lazy" onError={() => setFailed(icon)} />
      ) : (
        <span className="logo-mono" style={{ background: monogramColor(parts.base), fontSize: Math.round(size * 0.5) }}>
          {parts.base.charAt(0)}
        </span>
      )}
      {ex && (
        <span className="logo-ex" title={parts.exchange} style={{ background: ex.bg, color: ex.fg, fontSize: Math.max(6, Math.round(size * 0.3)) }}>
          {ex.label}
        </span>
      )}
    </span>
  );
};

/** Só o emblema da corretora (pesquisa, detalhe do símbolo). */
export const Exchange_Badge = ({ exchange, size = 16 }: { exchange: string; size?: number }) => {
  const b = exchangeBadge(exchange);
  return (
    <span className="exchange-badge" title={exchange} style={{ width: size, height: size, background: b.bg, color: b.fg, fontSize: Math.round(size * 0.5) }}>
      {b.label}
    </span>
  );
};

export default Symbol_Logo;
