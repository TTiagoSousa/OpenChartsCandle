/**
 * A avaliação dos alertas de preço, sem Electron nem rede: a app chama-a no processo principal
 * com cada cotação que chega (mesmo com o gráfico noutro símbolo) e os testes chamam-na direto.
 */

export type AlertCondition = 'crossing' | 'crossing_up' | 'crossing_down' | 'greater' | 'less';

export const ALERT_CONDITIONS: AlertCondition[] = ['crossing', 'crossing_up', 'crossing_down', 'greater', 'less'];

/** O que a avaliação precisa de um alerta (a app guarda mais: mensagem, datas, último disparo). */
export interface AlertRule {
  id: string;
  symbol: string;
  price: number;
  condition: AlertCondition;
  active: boolean;
  /** Dispara uma vez e desliga-se, ou sempre que a condição volta a acontecer. */
  once: boolean;
  /** "Sempre": a pausa mínima entre dois disparos, em minutos (por omissão 1). */
  repeatMinutes?: number;
  /** Depois desta data (ISO) o alerta deixa de disparar. */
  expiresAt?: string;
}

export const DEFAULT_REPEAT_MINUTES = 1;
export const MAX_REPEAT_MINUTES = 7 * 24 * 60;

/** A pausa de um alerta entre disparos, em ms (entre 1 min e 7 dias). */
export function repeatMs(rule: Pick<AlertRule, 'repeatMinutes'>): number {
  const m = rule.repeatMinutes;
  const minutes = typeof m === 'number' && Number.isFinite(m) ? Math.min(MAX_REPEAT_MINUTES, Math.max(1, Math.round(m))) : DEFAULT_REPEAT_MINUTES;
  return minutes * 60_000;
}

/** O alerta já passou da data de expiração? (Sem data, nunca expira; uma data inválida também não.) */
export function alertExpired(rule: Pick<AlertRule, 'expiresAt'>, now: number): boolean {
  if (!rule.expiresAt) return false;
  const at = Date.parse(rule.expiresAt);
  return Number.isFinite(at) && at <= now;
}

/** O alerta está à espera de disparar (ativo e dentro da validade)? */
export const alertLive = (rule: Pick<AlertRule, 'active' | 'expiresAt'>, now: number): boolean => rule.active && !alertExpired(rule, now);

/**
 * A condição de um alerta entre dois preços seguidos. "crossing" é cruzar em qualquer sentido;
 * "greater"/"less" disparam enquanto o preço estiver do lado certo. Sem preço anterior (a
 * primeira cotação) não há cruzamento.
 */
export function alertHit(condition: AlertCondition, level: number, previous: number | undefined, current: number): boolean {
  switch (condition) {
    case 'greater':
      return current > level;
    case 'less':
      return current < level;
    case 'crossing_up':
      return previous !== undefined && previous < level && current >= level;
    case 'crossing_down':
      return previous !== undefined && previous > level && current <= level;
    default:
      return previous !== undefined && ((previous < level && current >= level) || (previous > level && current <= level));
  }
}

/** O que a avaliação lembra entre cotações: o último preço de cada símbolo e quando disparou cada alerta. */
export interface AlertState {
  last: Map<string, number>;
  firedAt: Map<string, number>;
}

export const createAlertState = (): AlertState => ({ last: new Map(), firedAt: new Map() });

/**
 * Avalia os alertas de `symbol` com um preço novo e devolve os que dispararam. Os de uma só vez
 * ficam com `active = false` (a lista é mudada no sítio); os outros esperam `repeatMinutes`
 * antes de voltar a disparar. Os que expiraram nunca disparam.
 */
export function evaluateAlerts<T extends AlertRule>(rules: T[], symbol: string, price: number, state: AlertState, now: number): T[] {
  if (!Number.isFinite(price)) return [];
  const previous = state.last.get(symbol);
  state.last.set(symbol, price);
  const fired: T[] = [];
  for (const rule of rules) {
    if (rule.symbol !== symbol || !alertLive(rule, now)) continue;
    if (!alertHit(rule.condition, rule.price, previous, price)) continue;
    const last = state.firedAt.get(rule.id);
    if (last !== undefined && now - last < repeatMs(rule)) continue;
    state.firedAt.set(rule.id, now);
    if (rule.once) rule.active = false;
    fired.push(rule);
  }
  return fired;
}

/** Os símbolos que é preciso vigiar: os dos alertas ativos e dentro da validade, sem repetidos e por ordem. */
export function watchedSymbols(rules: AlertRule[], now: number): string[] {
  return [...new Set(rules.filter((r) => alertLive(r, now)).map((r) => r.symbol))].sort();
}
