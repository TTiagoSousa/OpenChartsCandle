/**
 * As definições de cada fonte (como no OpenBar): a sessão das ações do Yahoo, o ajuste dos
 * preços, a sessão noturna dos futuros da China… Cada fonte declara as suas no `registry.ts`
 * (`ProviderInfo.settings`); a app e o servidor guardam os valores e passam-nos às fontes
 * ao criá-las (`createProviders`) e quando mudam (`Market.settingsChanged`).
 */

export interface ProviderSettingOption {
  value: string;
  /** O texto por omissão (a app e o admin traduzem pela chave `<fonte>.<definição>.<valor>`). */
  label: string;
}

export interface ProviderSettingDef {
  id: string;
  label: string;
  /** Uma explicação curta (opcional). */
  hint?: string;
  options: ProviderSettingOption[];
  /** O valor quando não há nada guardado (tem de ser um dos `options`). */
  default: string;
}

/** Os valores guardados de uma fonte: id da definição → valor escolhido. */
export type ProviderSettingValues = Record<string, string>;

/**
 * Os valores completos de uma fonte a partir do que está guardado: só as definições que a
 * fonte tem, só valores que existem, e o valor por omissão para o resto.
 */
export function resolveProviderSettings(defs: ProviderSettingDef[] | undefined, raw: unknown): ProviderSettingValues {
  const out: ProviderSettingValues = {};
  const r = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  for (const def of defs ?? []) {
    const v = r[def.id];
    out[def.id] = typeof v === 'string' && def.options.some((o) => o.value === v) ? v : def.default;
  }
  return out;
}

/**
 * Valida uma alteração (do admin ou da app): devolve só as definições conhecidas com valores
 * válidos, ou lança um erro a dizer qual está errada.
 */
export function checkProviderSettings(defs: ProviderSettingDef[] | undefined, patch: unknown): ProviderSettingValues {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) throw new Error('Definições inválidas');
  const out: ProviderSettingValues = {};
  for (const [id, value] of Object.entries(patch as Record<string, unknown>)) {
    const def = defs?.find((d) => d.id === id);
    if (!def) throw new Error(`Definição desconhecida: ${id.slice(0, 60)}`);
    if (typeof value !== 'string' || !def.options.some((o) => o.value === value)) throw new Error(`Valor inválido para ${def.label}`);
    out[id] = value;
  }
  return out;
}
