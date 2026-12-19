import type { Liquidation } from '@candledesk/shared';

/**
 * As liquidações em tempo real de um perpétuo, pelo processo principal (modo local: direto à
 * bolsa; modo servidor: pelo SSE do servidor). Cada subscrição tem o seu subId, como as velas.
 */
const handlers = new Map<string, (l: Liquidation) => void>();
let counter = 0;
let listening = false;

export function subscribeLiquidations(symbol: string, onLiquidation: (l: Liquidation) => void): () => void {
  if (!listening) {
    listening = true;
    window.candledesk.derivatives.onEvent((subId, event) => handlers.get(subId)?.(event.liquidation));
  }
  const subId = `l${Date.now().toString(36)}${(counter++).toString(36)}`;
  handlers.set(subId, onLiquidation);
  void window.candledesk.derivatives.liquidations(subId, symbol).catch(() => handlers.delete(subId));
  return () => {
    handlers.delete(subId);
    void window.candledesk.market.unsubscribe(subId);
  };
}

/** 0.0001 → "0.0100%". */
export const formatRate = (rate: number, digits = 4): string => `${rate >= 0 ? '+' : '−'}${Math.abs(rate * 100).toFixed(digits)}%`;

/** Quanto falta até `at` (ms), em hh:mm:ss. */
export function countdown(at: number, now: number): string {
  const s = Math.max(0, Math.floor((at - now) / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
