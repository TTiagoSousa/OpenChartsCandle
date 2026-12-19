/**
 * Baseado no OpenBar (MIT). Um leitor mínimo de protobuf para os streams spot da MEXC, que só
 * vêm em protobuf (os de JSON foram desligados). Lê só as mensagens que se usam: a vela
 * (PublicSpotKlineV3Api) e o dia de um par (PublicMiniTickerV3Api), dentro do
 * PushDataV3ApiWrapper. As respostas às subscrições e aos pings vêm em JSON.
 */

/** Um campo: o número, o valor de um varint (`v`) ou os bytes de um texto ou mensagem (`b`). */
type FieldFn = (num: number, v: number, b: Uint8Array | null) => void;

/** Lê um varint a partir de `pos`; devolve o valor e a posição seguinte. Até 2^53 sem perdas. */
function varint(data: Uint8Array, pos: number): [number, number] {
  let value = 0;
  let scale = 1;
  for (let i = 0; i < 10; i++) {
    if (pos >= data.length) throw new Error('protobuf: varint cortado');
    const byte = data[pos++];
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) return [value, pos];
    scale *= 128;
  }
  throw new Error('protobuf: varint demasiado longo');
}

/** Percorre os campos de uma mensagem. Os de 32 e 64 bits fixos (a MEXC não os usa) saltam-se. */
export function pbFields(data: Uint8Array, fn: FieldFn): void {
  let pos = 0;
  while (pos < data.length) {
    const [key, next] = varint(data, pos);
    pos = next;
    const num = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) {
      const [v, after] = varint(data, pos);
      pos = after;
      fn(num, v, null);
    } else if (wire === 2) {
      const [len, after] = varint(data, pos);
      if (after + len > data.length) throw new Error('protobuf: comprimento errado');
      fn(num, 0, data.subarray(after, after + len));
      pos = after + len;
    } else if (wire === 1 || wire === 5) {
      const w = wire === 1 ? 8 : 4;
      if (pos + w > data.length) throw new Error('protobuf: campo fixo cortado');
      pos += w;
    } else {
      throw new Error(`protobuf: tipo ${wire}`);
    }
  }
}

const decoder = new TextDecoder();
const text = (b: Uint8Array | null) => (b ? decoder.decode(b) : '');

export interface MexcKline {
  interval: string;
  /** Início em segundos. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MexcMiniTicker {
  price: number;
  /** A variação na janela subscrita (24H), em fração. */
  rate: number;
  high: number;
  low: number;
  /** Volume do dia na moeda base. */
  volume: number;
  /** Volume do dia na moeda da cotação. */
  quoteVolume: number;
}

/** O que o stream spot mandou: o canal, o símbolo, quando, e uma vela ou o dia do par. */
export interface MexcPush {
  channel: string;
  symbol: string;
  at: number;
  kline?: MexcKline;
  ticker?: MexcMiniTicker;
}

/**
 * Lê um PushDataV3ApiWrapper: 1 o canal, 3 o símbolo, 5 quando foi feito, 308 uma vela,
 * 309 o dia de um par.
 */
export function parseMexcPush(data: Uint8Array): MexcPush {
  const push: MexcPush = { channel: '', symbol: '', at: 0 };
  let kline = null as Uint8Array | null;
  let mini = null as Uint8Array | null;
  pbFields(data, (num, v, b) => {
    if (num === 1) push.channel = text(b);
    else if (num === 3) push.symbol = text(b);
    else if (num === 5) push.at = v;
    else if (num === 308) kline = b;
    else if (num === 309) mini = b;
  });
  if (kline) {
    // 1 o intervalo, 2 o início em segundos, 3 abertura, 4 fecho, 5 máximo, 6 mínimo, 7 volume.
    const k: MexcKline = { interval: '', time: 0, open: NaN, high: NaN, low: NaN, close: NaN, volume: NaN };
    pbFields(kline, (num, v, b) => {
      if (num === 1) k.interval = text(b);
      else if (num === 2) k.time = v;
      else if (num === 3) k.open = +text(b);
      else if (num === 4) k.close = +text(b);
      else if (num === 5) k.high = +text(b);
      else if (num === 6) k.low = +text(b);
      else if (num === 7) k.volume = +text(b);
    });
    if (![k.open, k.high, k.low, k.close].every(Number.isFinite)) throw new Error('mexc: vela sem preços');
    push.kline = k;
  } else if (mini) {
    // 2 o preço, 4 a variação na janela subscrita, 5 máximo, 6 mínimo, 7 volume na cotação, 8 na base.
    const t: MexcMiniTicker = { price: NaN, rate: 0, high: NaN, low: NaN, volume: NaN, quoteVolume: NaN };
    pbFields(mini, (num, _v, b) => {
      if (num === 2) t.price = +text(b);
      else if (num === 4) t.rate = +text(b);
      else if (num === 5) t.high = +text(b);
      else if (num === 6) t.low = +text(b);
      else if (num === 7) t.quoteVolume = +text(b);
      else if (num === 8) t.volume = +text(b);
    });
    if (!Number.isFinite(t.price)) throw new Error('mexc: dia sem preço');
    push.ticker = t;
  }
  return push;
}
