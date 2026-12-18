# Changelog

As versões do CandleDesk (tags `candledesk-vX.Y.Z`). A secção de cada versão é usada como
notas do release no GitHub e aparece na página Versões do admin.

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
