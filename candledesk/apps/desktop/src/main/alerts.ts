import { Notification } from 'electron';
import type { Quote } from '@candledesk/shared';
import { alertHit, normalizeAlerts, type AlertFired, type PriceAlert } from '../preload/models';
import type { Backend } from './backend';

/** Pausa entre disparos de um alerta que não é de uma só vez. */
const REPEAT_MS = 60_000;

/**
 * Vigia os alertas de preço com as cotações em tempo real, mesmo com o gráfico noutro símbolo.
 * A janela manda a lista sempre que muda; quando um dispara, mostra uma notificação do Windows
 * e avisa a janela (que o marca como disparado e o guarda).
 */
export class AlertMonitor {
  private alerts: PriceAlert[] = [];
  private last = new Map<string, number>();
  private firedAt = new Map<string, number>();
  private unsub: (() => void) | null = null;
  private watched = '';

  constructor(
    private backend: () => Backend,
    private onFired: (fired: AlertFired, alert: PriceAlert) => void,
    private onClick: () => void,
  ) {}

  set(list: unknown): void {
    this.alerts = normalizeAlerts(list);
    this.resubscribe();
  }

  /** Depois de trocar de modo (local ↔ servidor): volta a subscrever na nova fonte de dados. */
  restart(): void {
    this.unsub?.();
    this.unsub = null;
    this.watched = '';
    this.last.clear();
    this.resubscribe();
  }

  stop(): void {
    this.unsub?.();
    this.unsub = null;
    this.watched = '';
  }

  private resubscribe(): void {
    const symbols = [...new Set(this.alerts.filter((a) => a.active).map((a) => a.symbol))].sort();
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
    const previous = this.last.get(quote.symbol);
    this.last.set(quote.symbol, quote.last);
    const now = Date.now();
    for (const alert of this.alerts) {
      if (!alert.active || alert.symbol !== quote.symbol) continue;
      if (!alertHit(alert.condition, alert.price, previous, quote.last)) continue;
      if (now - (this.firedAt.get(alert.id) ?? 0) < REPEAT_MS) continue;
      this.firedAt.set(alert.id, now);
      if (alert.once) alert.active = false;
      const fired: AlertFired = { id: alert.id, price: quote.last, at: new Date(now).toISOString() };
      this.notify(alert, quote.last);
      this.onFired(fired, alert);
    }
    if (this.alerts.some((a) => !a.active && a.symbol === quote.symbol)) this.resubscribe();
  }

  private notify(alert: PriceAlert, price: number): void {
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: `${alert.symbol} · ${price}`,
      body: alert.message || `Alerta em ${alert.price}`,
      silent: false,
    });
    n.on('click', this.onClick);
    n.show();
  }
}
