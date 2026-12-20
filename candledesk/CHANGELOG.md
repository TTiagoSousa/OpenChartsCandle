# Changelog

As versões do CandleDesk (tags `candledesk-vX.Y.Z`). A secção de cada versão é usada como
notas do release no GitHub e aparece na página Versões do admin.

## 0.6.1

- **Admin, página Versões**: a lista de versões já não fica vazia quando a API do GitHub recusa
  (limite de 60 pedidos por hora por IP). O servidor passa a ler o feed das releases e o
  CHANGELOG, que não contam para esse limite, e guarda a última lista em disco para depois de
  um reinício.

## 0.6.0

### Indicadores
- **Diálogo novo**, como o do TradingView: secções à esquerda (Favoritos, Todos, Médias móveis,
  Tendência, Osciladores, Volume, Volatilidade, Bandas e canais, Perfis de volume) e uma
  estrela em cada indicador.
- **Favoritos**: os indicadores com estrela ficam na secção Favoritos e no menu da estrela ao
  lado do botão Indicadores. São os mesmos em todos os gráficos e vão com a área de trabalho.
- **Visible Range Volume Profile**: o perfil de volume das velas no ecrã, preso ao lado direito
  do gráfico (ou ao esquerdo), com POC, VAH e VAL.
- **Fixed Range Volume Profile**: nova opção "Perfil do lado direito", e aparece no diálogo dos
  indicadores (com o Anchored VWAP).
- **24 indicadores novos**: Moving Average Ribbon, MA Cross, EMA Cross, Typical Price, Moving
  Average Channel, Median, Chande Kroll Stop, Volatility Stop, Chop Zone, Price Oscillator,
  Know Sure Thing, SMI Ergodic Indicator e Oscillator, Connors RSI, Rank Correlation Index,
  Bull Bear Power, Accumulative Swing Index, Klinger Oscillator, Net Volume, Volume
  Oscillator, Standard Deviation, Relative Volatility Index, Mass Index e Average Day Range.

## 0.5.1

- **Modo servidor**: os futuros contínuos (ES1!, NQ1!, GC1!, CL1!, ZC1!, 6E1!…) voltam a abrir.
  O servidor recusava símbolos com `!`, e também os da NSE com `&` (NSE:ARE&M), os da MEXC com
  parênteses (GOLD(PAXG)USDT) e as moedas com nome em chinês: 74 símbolos no total. Uma
  watchlist com um destes também deixava de receber cotações.
- Atalhos para os painéis novos: Alt+D (Derivados), Alt+B (Livro de ordens) e Alt+P (Opções).
- Livro de ordens da OKX: verifica o checksum quando a OKX o manda e pede outra fotografia se
  não bater (hoje a OKX manda 0 e a verificação fica parada).

## 0.5.0

### Novos painéis (barra da direita)
- **Derivados**: funding atual (anualizado, com contagem até ao próximo) e o seu histórico,
  posições em aberto (open interest) com histórico, e liquidações em tempo real para os
  perpétuos da Binance, Bybit, OKX, Bitget, MEXC e Hyperliquid (histórico do OI e liquidações
  na Binance, Bybit e OKX).
- **Livro de ordens** (L2) em tempo real da Binance (à vista e perpétuos), Bybit, OKX e
  Coinbase: escada com barras de tamanho, spread, preço médio e agrupamento de preços.
- **Opções (Deribit)** de BTC e ETH: posições em aberto por strike (calls e puts), sorriso da
  volatilidade implícita, dor máxima (max pain) e rácio put/call por vencimento.

### Alertas
- Disparam uma vez ou sempre (com um intervalo mínimo), podem ter data de fim e ficam num
  **registo de alertas**. Clicar na notificação do Windows abre o símbolo.

### Definições por fonte
- **Yahoo**: sessão das ações (só a normal, ou com pré e pós-mercado), ajuste dos preços e
  sessão dos futuros. **Futuros chineses**: com ou sem a sessão noturna. Na app (modo local)
  em Definições → Fontes; no servidor, no admin → Fontes de dados.

### Outros
- Ligação em tempo real à OKX pela porta 443 (a OKX vai desligar a 8443).

## 0.4.2

### Servidor
- O botão **Atualizar** da página Versões volta a funcionar (o script da 0.3.0 parava logo no
  arranque). Enquanto a atualização está em espera, a página já não mostra o log da anterior.
- A lista do Eastmoney (China e Hong Kong) fica guardada em disco: depois de reiniciar, está
  disponível logo, em vez de demorar minutos.
- Dependências de build atualizadas (tar, semver, glob, minimatch, effect): sem vulnerabilidades
  altas ou críticas.

### App e admin
- As chaves de API das corretoras aparecem como **opcionais** (os dados são públicos); a OANDA e
  a Shinnytech, que só dão dados com conta, como **obrigatórias**.
- Futuros chineses com o nome em inglês ao lado do chinês (Gold 黄金, Iron Ore 铁矿石…).
- A app também guarda a lista do Eastmoney entre arranques (no modo local).

## 0.4.1

A 0.4.0 não chegou a ser publicada (falhou nos testes da CI); estas são as novidades das duas.

### Mercados (as mesmas fontes do OpenBar)
- **Ações e ETFs dos EUA**: a lista toda da Nasdaq, NYSE, Arca e Cboe (~12 000), com logótipos.
- **Índia** (NSE, ~2 600 ações), **Coreia**, **Japão** e **Brasil** pelo Yahoo.
- **Futuros da CME** (NQ, ES, YM, RTY, ouro, prata, cobre, petróleo, gás, cereais, obrigações,
  moedas…), **18 pares de forex** e **19 índices** mundiais (S&P 500, Nasdaq 100, Dow, VIX, DAX,
  FTSE 100, Nikkei 225, KOSPI, Nifty…).
- **China e Hong Kong**: ações A de Xangai e Shenzhen, ETF, índices e ações de Hong Kong pelo
  Eastmoney.
- Novas corretoras: **MEXC**, **Bitget**, **Bitstamp** (histórico desde 2011) e **Hyperliquid**
  (incluindo as ações e índices dos mercados HIP-3).
- **Biquote**: forex, índices e matérias-primas sem chave.
- Com conta própria: **OANDA** (token da API) e **futuros chineses** pela Shinnytech (conta 快期
  gratuita), em Fontes de dados.
- Os símbolos antigos do Yahoo (AAPL, ^GSPC, EURUSD=X, GC=F) continuam a funcionar nos gráficos e
  listas guardados.

### Quando uma API falha
- Um servidor que responde "demasiados pedidos" fica em descanso (o tempo que pedir, no mínimo
  1 minuto) em vez de continuar a ser chamado.
- Fontes de reserva automáticas: o Sina e o Naver quando o Yahoo falha, o Tencent quando o
  Eastmoney falha. Volta-se à principal quando recupera, e a página de estado mostra quando se
  está a usar a reserva.

### App
- Se abrires a app enquanto ela ainda está a fechar (a guardar ou a instalar uma atualização),
  volta a abrir no fim em vez de fechar logo.
- Registo de diagnóstico em `%APPDATA%\CandleDesk\logs\main.log` (quando abre, fecha e porquê).
- A pesquisa aceita o prefixo da bolsa (`HKEX:700`, `BYBIT:BTC`).

## 0.3.0

### Servidor
- Página **Versões** no admin: mostra as versões publicadas com as notas e instala a nova
  com um botão, com o progresso ao vivo. Antes de atualizar guarda a base de dados; se algo
  falhar, volta sozinho à versão anterior.
- Só se atualiza para a frente (as migrações da base de dados não andam para trás).

### App
- Sem mudanças além da versão: as instalações atualizam-se sozinhas.

## 0.2.0

### Mercados
- Todos os pares da **Binance**, **Bybit** e **OKX** (à vista e perpétuos) e a **Coinbase** nova:
  mais de 5 600 símbolos, com as listas vindas das corretoras.

### App
- Pesquisa de símbolos como a do TradingView: filtros por tipo e por corretora, o mesmo par
  seguido nas várias corretoras e carregamento à medida que se desce.
- Logótipos das moedas e emblemas das corretoras na pesquisa, abas, barra de cima e watchlist.

### Servidor
- As listas de símbolos carregam ao arrancar e o nginx comprime-as.

## 0.1.0

- Primeira versão: app de Windows, servidor e admin.
