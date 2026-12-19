import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { app } from 'electron';
import {
  createProviders,
  DerivativesHub,
  DeribitOptions,
  Market,
  PROVIDERS,
  type BarsQuery,
  type CheckResult,
  type DerivativesEvent,
  type OpenInterestPeriod,
  type DepthEvent,
  type OptionsCurrency,
  type ProviderId,
  type StreamEvent,
} from '@candledesk/shared';
import type { StoreChanges } from '../preload/api';
import type { Backend } from './backend';
import { config } from './config';
import { fileListCache } from './list-cache';
import { FileStore, storeFile } from './store';

const sign = async (secret: string, payload: string): Promise<string> => createHmac('sha256', secret).update(payload).digest('hex');

/** As fontes correm neste computador, com as chaves guardadas no Windows. */
export class LocalBackend implements Backend {
  readonly kind = 'local' as const;
  private market = new Market(
    createProviders({
      binance: { sign },
      credentials: (id) => config().credentials(id),
      listCache: fileListCache(join(app.getPath('userData'), 'cache')),
      settings: (id) => config().providerSettings(id),
    }),
    (id) => config().isEnabled(id),
  );
  private store = new FileStore(storeFile('store.json'));
  private derivs = new DerivativesHub(this.market);
  private deribit = new DeribitOptions();

  /** As credenciais de uma fonte mudaram (OANDA, Shinnytech): volta a entrar com as novas. */
  credentialsChanged(id: ProviderId) {
    this.market.credentialsChanged(id);
  }

  /** As definições de uma fonte mudaram (sessão, ajuste…): a fonte passa a usá-las. */
  settingsChanged(id: ProviderId, values: unknown) {
    this.market.settingsChanged(id, values);
  }

  symbols() {
    return this.market.symbols();
  }

  async bars(query: BarsQuery) {
    return (await this.market.providerFor(query.symbol)).bars(query);
  }

  subscribeBars(symbol: string, tf: number, emit: (event: StreamEvent) => void): () => void {
    let unsub: (() => void) | null = null;
    let closed = false;
    void this.market.providerFor(symbol).then(
      (p) => {
        if (closed) return;
        unsub = p.subscribeBars(
          symbol,
          tf,
          (bar) => emit({ type: 'bar', bar }),
          () => emit({ type: 'resync' }),
        );
      },
      () => undefined,
    );
    return () => {
      closed = true;
      unsub?.();
    };
  }

  subscribeQuotes(symbols: string[], emit: (event: StreamEvent) => void): () => void {
    const unsubs: (() => void)[] = [];
    let closed = false;
    void (async () => {
      const groups = new Map<string, string[]>();
      for (const s of symbols) {
        try {
          const p = await this.market.providerFor(s);
          groups.set(p.id, [...(groups.get(p.id) ?? []), s]);
        } catch {
          /* símbolo de uma fonte desligada */
        }
      }
      if (closed) return;
      for (const [id, list] of groups) {
        const p = this.market.all().find((x) => x.id === id);
        if (p) unsubs.push(p.subscribeQuotes(list, (quote) => emit({ type: 'quote', quote })));
      }
    })();
    return () => {
      closed = true;
      unsubs.forEach((u) => u());
    };
  }

  derivatives(symbol: string) {
    return this.derivs.snapshot(symbol);
  }

  fundingHistory(symbol: string, limit: number) {
    return this.derivs.fundingHistory(symbol, limit);
  }

  openInterestHistory(symbol: string, period: OpenInterestPeriod, limit: number) {
    return this.derivs.openInterestHistory(symbol, period, limit);
  }

  subscribeLiquidations(symbol: string, emit: (event: DerivativesEvent) => void): () => void {
    return this.derivs.subscribeLiquidations(symbol, (liquidation) => emit({ type: 'liquidation', liquidation }));
  }

  subscribeDepth(symbol: string, levels: number, emit: (event: DepthEvent) => void): () => void {
    return this.market.subscribeDepth(symbol, levels, emit);
  }

  options(currency: OptionsCurrency) {
    return this.deribit.chain(currency);
  }

  async storeAll() {
    return this.store.all();
  }

  storeApply(changes: StoreChanges): void {
    this.store.apply(changes);
  }

  async health(): Promise<CheckResult[]> {
    const results = await Promise.all(
      PROVIDERS.map(async (info): Promise<CheckResult[]> => {
        const provider = this.market.provider(info.id);
        if (!provider) return [];
        if (!config().isEnabled(info.id)) {
          return [
            { id: info.id, provider: info.id, label: info.name, status: 'disabled', latencyMs: null, checkedAt: new Date().toISOString() },
          ];
        }
        return provider.probe(config().credentials(info.id));
      }),
    );
    return results.flat();
  }

  async close(): Promise<void> {
    this.store.flush();
    this.derivs.close();
    this.market.close();
  }
}
