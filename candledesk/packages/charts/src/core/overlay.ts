import type { PaneView } from './view';

/** Etiqueta no eixo de preços pedida por uma camada (alertas, posição do replay…). */
export interface OverlayAxisLabel {
  price: number;
  color: string;
  /** Texto da etiqueta. Por omissão: o preço formatado como os outros. */
  text?: string;
  /** Ícone desenhado à direita da etiqueta. */
  icon?: 'bell';
  /** Cor do texto. Por omissão: contraste com `color`. */
  fg?: string;
}

/** Ponto do rato em coordenadas do painel principal (x pode passar para o eixo de preços). */
export interface OverlayPointer {
  x: number;
  y: number;
  /** O ponteiro está sobre o eixo de preços (x >= largura do painel). */
  onAxis: boolean;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  clientX: number;
  clientY: number;
}

/**
 * Uma camada desenhada por cima do painel principal, com interação própria: alertas, replay, comparação…
 * Todos os métodos são opcionais. As coordenadas são as do painel principal (`v`).
 */
export interface ChartOverlay {
  /** Desenhado antes da série (fundos). */
  drawBehind?(v: PaneView): void;
  /** Desenhado depois da série, dos indicadores e dos desenhos. */
  draw?(v: PaneView): void;
  /** Etiquetas no eixo de preços do painel principal. */
  axisLabels?(v: PaneView): OverlayAxisLabel[];
  /** Intervalo de preços que a escala automática deve incluir, para as barras `from`..`to`. */
  range?(v: PaneView, from: number, to: number): [number, number] | null;
  /** Cursor a mostrar quando o rato está sobre algo desta camada, ou null. */
  hover?(v: PaneView, p: OverlayPointer): string | null;
  /** Clique: true = a camada fica com o arrasto (pointerMove/pointerUp seguintes). */
  pointerDown?(v: PaneView, p: OverlayPointer): boolean;
  pointerMove?(v: PaneView, p: OverlayPointer): void;
  pointerUp?(v: PaneView, p: OverlayPointer): void;
}
