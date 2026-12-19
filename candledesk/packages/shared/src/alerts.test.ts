import { describe, expect, it } from 'vitest';
import { alertExpired, alertHit, createAlertState, evaluateAlerts, repeatMs, watchedSymbols, type AlertRule } from './alerts';

const rule = (over: Partial<AlertRule> = {}): AlertRule => ({
  id: 'a1',
  symbol: 'BTCUSDT',
  price: 100,
  condition: 'crossing',
  active: true,
  once: true,
  ...over,
});

const MIN = 60_000;

describe('alertHit', () => {
  it('crossing fires in either direction, never on the first price', () => {
    expect(alertHit('crossing', 100, undefined, 120)).toBe(false);
    expect(alertHit('crossing', 100, 99, 100)).toBe(true);
    expect(alertHit('crossing', 100, 101, 99)).toBe(true);
    expect(alertHit('crossing', 100, 101, 102)).toBe(false);
  });

  it('crossing up and down only in their direction', () => {
    expect(alertHit('crossing_up', 100, 99, 101)).toBe(true);
    expect(alertHit('crossing_up', 100, 101, 99)).toBe(false);
    expect(alertHit('crossing_down', 100, 101, 99)).toBe(true);
    expect(alertHit('crossing_down', 100, 99, 101)).toBe(false);
  });

  it('greater and less hold while the price is on that side', () => {
    expect(alertHit('greater', 100, undefined, 101)).toBe(true);
    expect(alertHit('greater', 100, 101, 100)).toBe(false);
    expect(alertHit('less', 100, undefined, 99)).toBe(true);
    expect(alertHit('less', 100, 99, 100)).toBe(false);
  });
});

describe('evaluateAlerts', () => {
  it('detects a crossing from the previous quote and turns a once alert off', () => {
    const state = createAlertState();
    const rules = [rule()];
    expect(evaluateAlerts(rules, 'BTCUSDT', 98, state, 0)).toEqual([]);
    const fired = evaluateAlerts(rules, 'BTCUSDT', 101, state, 1000);
    expect(fired.map((r) => r.id)).toEqual(['a1']);
    expect(rules[0].active).toBe(false);
    // Já desligado: cruzar outra vez não dispara.
    evaluateAlerts(rules, 'BTCUSDT', 99, state, 2000);
    expect(evaluateAlerts(rules, 'BTCUSDT', 101, state, 3000)).toEqual([]);
  });

  it('keeps the previous price per symbol', () => {
    const state = createAlertState();
    const rules = [rule({ symbol: 'ETHUSDT' })];
    evaluateAlerts(rules, 'ETHUSDT', 99, state, 0);
    // Uma cotação de outro símbolo não conta como preço anterior.
    evaluateAlerts(rules, 'BTCUSDT', 200, state, 0);
    expect(evaluateAlerts(rules, 'ETHUSDT', 100.5, state, 0)).toHaveLength(1);
  });

  it('every time: waits the minimum gap before firing again', () => {
    const state = createAlertState();
    const rules = [rule({ condition: 'greater', once: false, repeatMinutes: 5 })];
    expect(evaluateAlerts(rules, 'BTCUSDT', 101, state, 0)).toHaveLength(1);
    expect(evaluateAlerts(rules, 'BTCUSDT', 102, state, 4 * MIN)).toHaveLength(0);
    expect(evaluateAlerts(rules, 'BTCUSDT', 103, state, 5 * MIN)).toHaveLength(1);
    expect(rules[0].active).toBe(true);
  });

  it('every time without a gap uses one minute', () => {
    expect(repeatMs({})).toBe(MIN);
    expect(repeatMs({ repeatMinutes: 0 })).toBe(MIN);
    expect(repeatMs({ repeatMinutes: 15 })).toBe(15 * MIN);
    expect(repeatMs({ repeatMinutes: Number.NaN })).toBe(MIN);
  });

  it('expired alerts never fire', () => {
    const state = createAlertState();
    const expiresAt = new Date(10_000).toISOString();
    const rules = [rule({ condition: 'greater', expiresAt })];
    expect(alertExpired(rules[0], 9_999)).toBe(false);
    expect(alertExpired(rules[0], 10_000)).toBe(true);
    expect(evaluateAlerts(rules, 'BTCUSDT', 101, state, 20_000)).toEqual([]);
    expect(evaluateAlerts(rules, 'BTCUSDT', 101, state, 5_000)).toHaveLength(1);
  });

  it('ignores prices that are not numbers', () => {
    const state = createAlertState();
    expect(evaluateAlerts([rule({ condition: 'greater' })], 'BTCUSDT', Number.NaN, state, 0)).toEqual([]);
    expect(state.last.size).toBe(0);
  });
});

describe('watchedSymbols', () => {
  it('lists the symbols of live alerts once, sorted', () => {
    const rules = [
      rule({ id: '1', symbol: 'SOLUSDT' }),
      rule({ id: '2', symbol: 'BTCUSDT' }),
      rule({ id: '3', symbol: 'BTCUSDT' }),
      rule({ id: '4', symbol: 'ETHUSDT', active: false }),
      rule({ id: '5', symbol: 'XRPUSDT', expiresAt: new Date(0).toISOString() }),
    ];
    expect(watchedSymbols(rules, 1000)).toEqual(['BTCUSDT', 'SOLUSDT']);
  });
});
