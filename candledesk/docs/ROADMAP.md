# CandleDesk: plano

Objetivo: ter no CandleDesk o que o TradingView e o OpenBar têm (gráficos, ferramentas, navegação, tema), com os dados e as definições guardados no servidor quando a app está ligada a um.

O código dos gráficos está em `packages/charts`, uma cópia de trabalho de `src/candlestick` da biblioteca (ver `packages/charts/UPSTREAM.md`). Muda-se aqui à vontade; depois as mudanças voltam para a biblioteca.

## Fase 0: base (feito)

- Servidor NestJS + Prisma: login, utilizadores, dispositivos, armazenamento por utilizador, fontes, chaves cifradas, estado das APIs com histórico, mercado por REST e SSE.
- Admin web: estado das APIs, fontes e chaves, utilizadores e os dados de cada um, dispositivos.
- App Electron:
  - modo local, com as chaves cifradas pelo Windows;
  - modo servidor, com cópia offline e fila de envio;
  - perfis, separadores, 16 disposições e sincronização de símbolo e de intervalo.
- Deploy no Proxmox (CT): instalar, atualizar com rollback, backups, restauro.

## Fase 1: gráficos (`packages/charts`)

- Tipos de gráfico Renko, Line Break, Kagi e Point & Figure, além dos que já existem.
- Bar Replay: cortar, avançar e recuar, reproduzir a 0,5×–10×, e paper trading com relatório.
- Comparar símbolos em percentagem no mesmo gráfico.
- Alertas de preço desenhados no gráfico (linha, sino no eixo, arrastar), com eventos para a app.
- Régua (Shift + arrastar), Object Tree, ir para data (Alt+G), intervalos escritos no gráfico (`3h`, `2D`), exportar CSV.

## Fase 1: app (`apps/desktop`)

- Barra lateral à direita, partilhada pelos gráficos do separador, com watchlists (várias, secções, 5 cores, ordenação), detalhes do símbolo, alertas, notas por símbolo e screener técnico.
- Pesquisa global (Ctrl+K, ou escrever no gráfico), atalhos de teclado, maximizar um gráfico, divisórias arrastáveis, mais disposições e sincronização da cruz e da hora.
- Alertas em segundo plano com notificações do Windows. No modo servidor, o servidor também os verifica.

## Fase 2: fontes de dados

- Bybit, OKX e Yahoo (ações, índices, ETFs, forex), com a mesma interface das fontes atuais.
- Livro de ordens L2 (Binance e Bybit).

## Fase 3: Pine Script e trading

- Interpretador de Pine Script v5/v6 (indicadores e `strategy()`), com editor e Strategy Tester.
- Ordens reais nas corretoras (Binance, OKX, Bitget), com confirmação em cada ordem e as chaves no servidor ou no Windows.
