import type { DepthEvent, OptionsChain, OptionsCurrency } from '@candledesk/shared';

/** O livro de ordens chega do processo principal por IPC; cada subscrição tem um id. */
type Handler = (event: DepthEvent) => void;
const handlers = new Map<string, Handler>();
let listening = false;
let counter = 0;

/** O livro de ordens de um símbolo (os `levels` melhores de cada lado, até 4 vezes por segundo). */
export function subscribeDepth(symbol: string, levels: number, handler: Handler): () => void {
  if (!listening) {
    listening = true;
    window.candledesk.depth.onEvent((subId, event) => handlers.get(subId)?.(event));
  }
  const subId = `d${Date.now().toString(36)}${(counter++).toString(36)}`;
  handlers.set(subId, handler);
  void window.candledesk.depth.subscribe(subId, symbol, levels).catch((error: unknown) => {
    handlers.delete(subId);
    handler({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  });
  return () => {
    handlers.delete(subId);
    void window.candledesk.market.unsubscribe(subId);
  };
}

/** As opções da Deribit de uma moeda (o processo principal ou o servidor guardam-nas 30 s). */
export function optionsChain(currency: OptionsCurrency): Promise<OptionsChain> {
  return window.candledesk.options.chain(currency);
}

/** Uma quantidade curta: 0.0123, 12.35, 1.25K. */
export function formatSize(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${(v / 1e3).toFixed(1)}K`;
  if (a >= 100) return v.toFixed(1);
  if (a >= 1) return v.toFixed(3);
  return v.toFixed(4);
}
