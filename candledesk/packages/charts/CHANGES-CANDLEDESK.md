# Mudanças do CandleDesk (para levar para a biblioteca)

Tudo é aditivo: as opções novas têm valores por omissão, o estado guardado antigo (`${storageKey}.state`,
`${storageKey}.drawings.${symbol}`) continua a carregar e a API anterior não mudou.

## Ficheiros novos

- `src/core/overlay.ts` — interface `ChartOverlay` (camadas com desenho, etiquetas no eixo, escala automática e rato).
- `src/core/transforms.ts` — Renko, Line Break, Kagi, Ponto e Figura (cálculo e desenho).
- `src/core/csv.ts` — `chartToCsv(chart)`.
- `src/overlays/alerts.ts` — `AlertLayer`, `ChartAlert`, `ALERT_CONDITIONS`, `ALERT_COLOR`.
- `src/ui/replay.ts` — Bar Replay com negociação simulada (`Replay`, `REPLAY_SPEEDS`).
- `src/ui/compare.ts` — comparação de símbolos (`Compare`, `COMPARE_COLORS`).
- `src/ui/object-tree.ts` — árvore de objetos.
- `src/ui/dialogs-extra.ts` — diálogos de alerta, ir para data, definições dos tipos derivados, relatório do replay.
- `src/styles/_candledesk.scss` — estilos de tudo o que é novo (importado em `main.scss`).

## Tipos

- `ChartType` ganha `'renko' | 'linebreak' | 'kagi' | 'pnf'` (os valores antigos ficam iguais).
- `ChartAlert { id, symbol, price, condition, message?, color?, active }`,
  `AlertCondition = 'crossing' | 'crossing_up' | 'crossing_down' | 'greater' | 'less'`.
- `DerivedSettings { renko: { mode: 'atr'|'fixed', atrLength, boxSize }, linebreak: { lines }, kagi: { mode: 'percent'|'atr'|'fixed', percent, atrLength, reversal }, pnf: { mode: 'atr'|'fixed', atrLength, boxSize, reversal } }`, `DEFAULT_DERIVED_SETTINGS`, `DerivedBar`, `DerivedChartType`, `DERIVED_TYPES`, `isDerivedType(t)`.
- `ChartOverlay`, `OverlayAxisLabel`, `OverlayPointer`, `AxisPlusEvent`.
- `RangeDef { id, label, tf, bars, tip }`, `RANGES` (ids `'1D' | '5D' | '1M' | '3M' | 'YTD' | 'ALL'`).
- `TerminalToolState { tool, cursorMode, magnet, stayInDrawingMode, drawingsLocked, drawingsHidden, logScale, percentScale, autoScale, chartType }`.
- Exportados para as barras da aplicação: `CHART_TYPES` (`{ id, label }[]`, ícone = `icon(id)`), `CURSORS` (`{ id, label, icon }[]`), `RANGES`, `ICONS` e `icon(name)` (os SVG da biblioteca), `TOOL_GROUPS` / `ALL_TOOLS` (já existiam), `TIMEFRAMES` (já existia).

## Chart (`core/chart.ts`)

Opções novas em `ChartOptions`:
- `derivedSettings?: Partial<DerivedSettings>`
- `measureTool?: boolean` — régua com Shift + arrastar no modo cursor (Δ preço, %, barras, duração, volume; some ao largar). Default true.

Propriedades / métodos:
- `addOverlay(o)`, `removeOverlay(o)` — camadas no painel principal (desenho antes/depois da série, etiquetas no eixo de preços com ícone de sino, intervalo para a escala automática, rato no painel e no eixo de preços).
- `axisPlus: boolean` — botão "+" junto ao eixo de preços à altura do cursor (emite `axisPlusClick`). Default false no Chart; o Terminal liga-o com `alerts`.
- `measureTool: boolean`, `isMeasuring` (getter).
- `countdown: boolean` — contagem até ao fecho na etiqueta do último preço (o replay desliga-a). Default true.
- `derivedSettings`, `setDerivedSettings(patch)`, `derivedBars()`, `derivedBoxSize` (getter).

Eventos novos:
- `axisPlusClick: Emitter<{ price, clientX, clientY }>`
- `paneClick: Emitter<{ price, time, clientX, clientY }>` — clique sem arrastar no painel principal.
- `ContextMenuEvent` ganha `price?: number | null` e `time?: number | null`.

Comportamento:
- Zoom com a roda na barra mais recente: mantém a margem direita (como no TradingView); com o gráfico para trás, continua preso ao cursor.
- As coordenadas do rato usam `offsetX/offsetY` (sem `getBoundingClientRect` a cada movimento).

## Terminal (`ui/terminal.ts`)

### Opções novas (`TerminalOptions`)

| opção | default | o quê |
|---|---|---|
| `alerts` | `true` | linhas de alerta, botão "+" no eixo, item no menu de contexto, Alt+A, botão "Alerta" |
| `replay` | `true` | botão "Replay" (Bar Replay) |
| `compare` | `true` | botão "Comparar" |
| `derivedSettings` | — | definições iniciais dos tipos derivados (as guardadas ganham) |
| `customTimeframes` | `true` | escrever um intervalo fora da lista ("3h", "2D", "45") usa-o |
| `objectTree` | `true` | árvore de objetos (Alt+O, botão na barra de cima) |
| `goToDate` | `true` | "Ir para data" (Alt+G, menu "⋯") |
| `exportCsv` | `true` | "Exportar dados do gráfico (CSV)" no menu "⋯" |

Estado guardado ganha campos opcionais: `compare?: string[]`, `derived?: Partial<DerivedSettings>`, `favoriteTools?: string[]`.

### Eventos novos

- `alertRequested: Emitter<{ symbol, price }>` — o utilizador pediu um alerta. Sem ouvintes, o terminal cria um ("Cruzamento") e emite `alertChanged`.
- `alertChanged: Emitter<ChartAlert>` — arrastado, editado, ativado/desativado (ou criado sem `alertRequested`).
- `alertRemoved: Emitter<ChartAlert>` — removido pelo utilizador (× da etiqueta, árvore, diálogo).
- `replayChanged: Emitter<{ active, time }>` — `time` = última barra mostrada (null a escolher o início).
- `chartTypeChanged: Emitter<ChartType>`
- `toolChanged: Emitter<{ tool, cursorMode }>`
- `undoChanged: Emitter<{ canUndo, canRedo }>`
- `stateChanged: Emitter<TerminalToolState>` — só quando algo muda (íman, bloquear, ocultar, manter desenho, log/%/auto, tipo, cursor, ferramenta).
- `favoritesChanged: Emitter<{ timeframes, tools }>`

### Métodos e getters novos

Alertas (o terminal só mostra e edita; quem avalia é a aplicação):
- `alerts` (getter, cópias), `setAlerts(list)`, `addAlert(partial & { price }) → ChartAlert`, `removeAlert(id)` (sem evento).

Replay:
- `startReplay()`, `stopReplay()` / `exitReplay()`, `replayActive` (getter).
- Fluxo: escolher a barra (à direita esbatido) → barra flutuante: ✂ novo corte, play/pausa (Shift+↓), avançar (Shift+→), recuar (Shift+←), velocidade 0.5×–10×, quantidade + Comprar / Vender / Fechar, P&L aberto e realizado, sair (Esc). Ao sair: relatório (negociações, taxa de acerto, resultado, rebaixamento máximo) e volta ao tempo real. As barras em tempo real ficam guardadas (a subscrição continua); mudar de intervalo mantém o replay no mesmo instante; mudar de símbolo sai.

Comparar:
- `openCompare()`, `addCompare(symbol)`, `removeCompare(symbol)`, `compareSymbols` (getter).

Tipos de gráfico:
- `setChartType(t)` (agora público), `chartType` (getter), `openDerivedSettings()`.

Ferramentas e diálogos:
- `openSymbolSearch(initialText?)`, `openIndicators()`, `openObjectTree()`, `openGoToDate()`, `goToTime(time)`.
- `exportCsv(): string` (o menu faz o download com Blob + âncora).
- `screenshot(action = 'download' | 'copy' | 'dataUrl'): string`, `toggleFullscreen(el?)`, `toggleWatchlistPanel()`.
- `selectTool(id | null)`, `activeTool`, `setCursorMode(m)`, `cursorMode`.
- `setMagnet(m)`, `magnet`, `lockDrawings(on)`, `drawingsLocked`, `hideDrawings(on)`, `drawingsHidden`, `removeAllDrawings()`, `removeAllIndicatorsFromChart()`, `setStayInDrawingMode(on)`, `stayInDrawingMode`.
- `undo()`, `redo()`, `canUndo`, `canRedo`.
- `setRange(id)`, `availableRanges()`, `setLogScale(on)` / `logScale`, `setPercentScale(on)` / `percentScale`, `setAutoScale(on)` / `autoScale`, `resetView()`, `scrollToRealtime()`.
- `availableTimeframes` (getter), `favoriteTimeframes` / `setFavoriteTimeframes(ids)`, `favoriteTools` / `setFavoriteTools(ids)`, `groupTools` (getter).
- `toolState` (getter).

### Teclado

- Alt+A alerta (preço do cursor ou último), Alt+G ir para data, Alt+O árvore de objetos.
- Replay: Shift+→ / Shift+← / Shift+↓, Esc sai.
- Escrever no gráfico: um número abre "Alterar intervalo" ("15", "3h", "2D", "1W", "30s" + Enter, aceita intervalos fora da lista); uma letra abre a pesquisa de símbolo com essa letra ("D"/"W" sozinhos continuam a ser intervalos; uma segunda letra passa para a pesquisa). Funciona também sem seletor de intervalos (barras da aplicação).
- **Mudança de comportamento:** com vários terminais com `keyboard` ligados, só o último em que o utilizador clicou/focou responde ao teclado (antes todos respondiam, p. ex. Ctrl+Z desfazia em todos). Com um só terminal nada muda. O aviso "Alterar intervalo" aparece no gráfico desse terminal (antes ia sempre para o primeiro `.tc-chart-wrap` da página).

### Fluidez

- Ticks em tempo real juntos por frame (só a última versão de cada barra é aplicada uma vez por `requestAnimationFrame`).
- Medição (página de teste, 4 terminais sem barras, ~960×475 px cada, 1000 barras, MA 50): `draw()` ≈ 0,25–0,34 ms por gráfico com a vista normal e ≈ 0,7–1,1 ms com as 1000 barras visíveis.

### Barras da interface (todas opcionais)

Novos botões na barra de cima: "Comparar", "Alerta", "Replay" (à esquerda, depois de "Indicadores") e, à direita, árvore de objetos e menu "⋯" (Ir para data, Árvore de objetos, Exportar CSV). Em `compact` os rótulos de texto escondem-se. Desligam-se com as opções acima. Com `topbar/leftToolbar/bottomBar/watchlist: false` tudo continua a funcionar: teclado, menu de contexto, legenda (com as linhas da comparação), barra do replay (flutua sobre o gráfico) e sino/“+” no eixo de preços.

## Pesquisa de símbolo da app (`onSymbolSearch`)

Opção nova `onSymbolSearch({ query, purpose: 'symbol' | 'compare', exclude })`. Quando existe, o
terminal não abre o seu diálogo de pesquisa: chama esta função ao escrever uma letra no gráfico,
no botão do símbolo, em `openSymbolSearch()` e em `openCompare()`. A app mostra a pesquisa dela e
chama depois `setSymbol(...)` ou `addCompare(...)`. Sem a opção, tudo fica como antes.

O diálogo de pesquisa da biblioteca passa a mostrar no máximo 200 linhas de cada vez (com
milhares de símbolos ficava lento); escrever filtra o resto.
