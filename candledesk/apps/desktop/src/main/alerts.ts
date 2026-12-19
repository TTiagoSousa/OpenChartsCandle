import { Notification } from 'electron';
import { createAlertState, evaluateAlerts, watchedSymbols, type Quote } from '@candledesk/shared';
import { normalizeAlerts, type AlertFired, type PriceAlert } from '../preload/models';
import type { Backend } from './backend';

/** De quanto em quanto tempo se revê a lista de símbolos vigiados (os alertas que expiram saem dela). */
const EXPIRY_CHECK_MS = 60_000;

/** Os textos da notificação, na língua da app (a janela manda-os com a lista). */
export interface AlertTexts {
  /** "Alerta em {{price}}", com {{price}} no sítio do nível. */
  fallback: string;
}

/**
 * Vigia os alertas de preço com as cotações em tempo real, mesmo com o gráfico noutro símbolo.
 * A janela manda a lista sempre que muda; quando um dispara, mostra uma notificação do Windows
 * e avisa a janela (que o marca como disparado, junta-o ao registo e o guarda). A avaliação é a
 * do `@candledesk/shared` (`evaluateAlerts`), com testes.
 */
export class AlertMonitor {
  private alerts: PriceAlert[] = [];
  private state = createAlertState();
  private unsub: (() => void) | null = null;
  private watched = '';
  private texts: AlertTexts = { fallback: 'Alerta em {{price}}' };
  private expiryTimer: ReturnType<typeof setInterval> | null = null;
  /** As notificações mostradas: sem uma referência, o Windows pode perder o clique. */
  private shown = new Set<Notification>();

  constructor(
    private backend: () => Backend,
    private onFired: (fired: AlertFired, alert: PriceAlert) => void,
    /** Clicaram na notificação: a app vem para a frente com o símbolo do alerta. */
    private onClick: (symbol: string) => void,
  ) {}

  set(list: unknown, texts?: Partial<AlertTexts>): void {
    this.alerts = normalizeAlerts(list);
    if (typeof texts?.fallback === 'string' && texts.fallback.includes('{{price}}')) this.texts = { fallback: texts.fallback.slice(0, 120) };
    this.resubscribe();
    this.expiryTimer ??= setInterval(() => this.resubscribe(), EXPIRY_CHECK_MS);
  }

  /** Depois de trocar de modo (local ↔ servidor): volta a subscrever na nova fonte de dados. */
  restart(): void {
    this.unsub?.();
    this.unsub = null;
    this.watched = '';
    this.state.last.clear();
    this.resubscribe();
  }

  stop(): void {
    this.unsub?.();
    this.unsub = null;
    this.watched = '';
    if (this.expiryTimer) clearInterval(this.expiryTimer);
    this.expiryTimer = null;
  }

  private resubscribe(): void {
    const symbols = watchedSymbols(this.alerts, Date.now());
    const key = symbols.join(',');
    if (key === this.watched) return;
    this.unsub?.();
    this.unsub = null;
    this.watched = key;
    if (!symbols.length) return;
    this.unsub = this.backend().subscribeQuotes(symbols, (event) => {
      if (event.type === 'quote') this.check(event.quote);
    });
  }

  private check(quote: Quote): void {
    const now = Date.now();
    const fired = evaluateAlerts(this.alerts, quote.symbol, quote.last, this.state, now);
    for (const alert of fired) {
      this.notify(alert, quote.last);
      this.onFired({ id: alert.id, price: quote.last, at: new Date(now).toISOString() }, alert);
    }
    if (fired.some((a) => !a.active)) this.resubscribe();
  }

  private notify(alert: PriceAlert, price: number): void {
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: `${alert.symbol} · ${price}`,
      body: alert.message || this.texts.fallback.replace('{{price}}', String(alert.price)),
      silent: false,
    });
    this.shown.add(n);
    n.on('click', () => {
      this.shown.delete(n);
      this.onClick(alert.symbol);
    });
    n.on('close', () => this.shown.delete(n));
    // As que ficam na central de notificações também se esquecem ao fim de um tempo.
    setTimeout(() => this.shown.delete(n), 10 * 60_000).unref?.();
    n.show();
  }
}
