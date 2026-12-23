# Runtime e renderer: por que Bun + GPU

**Decisão:** a versão distribuída do WindowsBar usa o runtime **Bun** (build com `--trim`) e o renderer **`auto`** do Tarve, que no Windows é a GPU (D3D11). Antes era txiki com `renderer: "cpu"` e `lowPower: true`. Depois desta decisão, o suporte a txiki e Node saiu do app: Bun é o único runtime no desenvolvimento, no build e no release. As comparações com txiki e Node abaixo ficam como registro.

| Onde | Configuração |
| --- | --- |
| `src/main.tsx` | `createApp(..., { renderer: "auto" })`, sem `lowPower` (as janelas abertas com `app.openWindow` herdam) |
| `package.json` | `build` → `build:bun`, com `--trim` |
| `scripts/release.ts` | sempre `--runtime bun --trim` |
| `.github/workflows/release.yml` | tags e execução manual publicam a versão Bun |

## Por quê

O dock era menos fluido que outros docks nativos (como o PearUI, em WPF). As medições apontaram duas causas independentes:

- **Renderer de CPU:** cada quadro animado é rasterizado na CPU. O próprio Tarve descreve o `lowPower` como "~90 MB less, more CPU per frame while animating or scrolling".
- **txiki (QuickJS, sem JIT):** cada evento redesenha o dock inteiro no JS, cerca de 7 a 9 ms por atualização no txiki, contra cerca de 2 ms no Bun. Isso gera travadas de vários quadros durante o hover.

## Medições

Tarve 0.13.7, Bun 1.4.6, Core Ultra 7 255HX, tela de 60 Hz na GPU Intel. Para cada combinação: 30 s com o ponteiro varrendo a barra (900 px/s) e 30 s parado, com `WINDOWSBAR_PERF=1` (`src/runtime/perf-probe.ts`) e o CPU do processo lido pelo sistema. Fiz uma rodada por combinação. "highlight" é o efeito de hover padrão; "macos" amplia os ícones e é o mais pesado.

| Versão | Executável | CPU varrendo (highlight / macos) | Atualização do JS p95 (macos) | Espera do mouse p95 (macos) | Pior atraso do loop (macos) | Memória em uso / privada |
| --- | --- | --- | --- | --- | --- | --- |
| txiki + CPU (anterior) | 15 MB | 31% / 42% | 9,0 ms | 7,8 ms | 61 ms | ~100 / ~100 MB |
| txiki + GPU | 15 MB | 6% / 16% | 8,3 ms | 6,8 ms | 53 ms | ~300 / ~295 MB |
| Bun + CPU | 166 MB | 33% / 34% | 1,8 ms | 1,5 ms | 3 ms | ~150 / ~270 MB |
| Bun + GPU | 166 MB | 6% / 11% | 2,1 ms | 1,4 ms | 4 ms | ~345 / ~805 MB |
| **Bun + GPU, `--trim` (atual)** | **100 MB** | 7% / 10% | 2,1 ms | 1,4 ms | 4 ms | ~345 / ~800 MB |
| Bun + GPU, `--trim --aot` | 87 MB | 5% / 8% | 2,1 ms | 1,6 ms | 4 ms | ~315 / ~1120 MB |

Porcentagens de CPU em relação a um núcleo. Parado, todas as versões ficaram abaixo de ~1%, com algumas leituras ruidosas de 3 a 5%.

- A GPU reduz o CPU das animações em 4 a 5 vezes nos dois runtimes.
- O Bun deixa o JS cerca de 4 vezes mais rápido e elimina as travadas: 53 a 61 ms equivalem a 3 ou 4 quadros perdidos a 60 Hz.
- `--trim` remove 66 MB do executável sem efeito mensurável.
- `--aot` ficou de fora: o ganho de CPU foi pequeno e não conclusivo em uma rodada, a memória privada sobe cerca de 320 MB, a opção é experimental, e o `tarve build --aot` só funciona com `TARVE_BYTECODE=0` (`compile.aot cannot be used with bytecode`).
- A versão Node não inicia com o Tarve 0.13.7 (`Could not create native event wake pipe: 231`) e ficou fora da comparação.

## Custos aceitos

- **Executável:** de 15 MB para ~100 MB. Cópias instaladas de versões txiki baixam o executável inteiro na primeira atualização; as seguintes voltam a usar os packs incrementais.
- **Memória:** de ~100 MB para ~345 MB em uso e ~800 MB de memória privada (reservada), principalmente pelo driver da GPU e pelo heap do Bun.

## Problema conhecido, independente desta escolha

Em todas as combinações, o loop do JS trava por 1,4 a 2,9 s logo depois de abrir, em `refreshWindows`. Isso ainda precisa ser investigado. Na medição de fluidez abaixo (Tarve 0.16) ela não se repetiu nessa forma; veja "Abertura".

## Fluidez: da entrada ao quadro na tela

As medições acima olham o tempo do JS e o CPU. Elas não mostram quanto a tela demora a responder nem se os quadros vêm em ritmo regular, que é o que se sente como "pouco fluido".

Tarve 0.16, Bun, RTX 5070 Laptop, tela de 2560×1600 a 240 Hz, animações do Windows desligadas. Configuração igual à do usuário (modo "full", hover "highlight" a 100%, efeito de clique, transição de cor, acrílico, opacidade 0,95), copiada para um `APPDATA` próprio.

**Método:** um medidor externo (fora do repositório) move o ponteiro com `SetCursorPos`, clica com `SendInput` e lê a tela pela DXGI Desktop Duplication (`AcquireNextFrame`), marcando o instante de cada quadro em que os pixels da região observada mudam. Por interação:

- **primeiro quadro:** da entrada até o primeiro quadro diferente na tela;
- **intervalo:** mediana do tempo entre quadros enquanto a animação anda (4,2 ms é cada quadro a 240 Hz; 16,7 ms, a 60 Hz);
- **quadros:** quantos quadros a animação desenhou.

"Antes" é o executável de `dist\bun` anterior a estas mudanças; "depois", o atual. As duas versões rodaram alternadas na mesma sessão (duas rodadas de cada), sem `WINDOWSBAR_PERF`, com o Mapa de Caracteres aberto como app de teste. n = 20 por interação (10 nos cliques e nas dicas; 16 na cor, uma rodada de cada). Valores em ms: mediana / p90.

| Interação | Antes | Depois |
| --- | --- | --- |
| Hover no Iniciar, entrar | 22,0 / 30,9 (intervalo 16,6) | 15,8 / 19,6 (intervalo 4,3) |
| Hover no Iniciar, sair | 22,7 / 29,8 | 15,1 / 19,2 |
| Hover num app, entrar | 19,1 / 24,1 (intervalo 16,6) | 17,4 / 20,7 (intervalo 4,2) |
| Hover num app, sair | 23,2 / 28,9 | 13,5 / 16,7 |
| Varrer a barra: próximo ícone | 19,9 / 30,4 (5 quadros, intervalo 16,5) | 13,7 / 15,6 (14 quadros, intervalo 4,2) |
| Pressionar um app (efeito de clique) | não aparece (0 de 20) | 19,5 / 22,9 (n = 40) |
| Clique que minimiza: o botão muda | 68,5 / 107,9 | 28,2 / 35,1 |
| Clique que minimiza: a janela some | ~15,6 | ~15,6 |
| Clique que restaura: o botão muda | 61,3 / 86,5 | 29,5 / 42,0 |
| Clique que restaura: a janela aparece | 22,3 / 24,3 | 20,0 / 23,1 |
| Menu do app abre | 18,1 / 25,7 | 21,1 / 22,2 |
| Menu do app fecha (Esc) | 7,7 / 9,6 | 7,9 / 10,1 |
| Menu da barra abre | 16,9 / 25,8 | 15,5 / 19,0 |
| Menu da barra fecha (Esc) | 6,5 / 10,2 | 7,7 / 10,9 |
| Dica do relógio aparece (inclui a espera de 500 ms) | ~553 | ~553 |
| Dica some (inclui a tolerância de 150 ms) | 163,8 | 160,3 |
| Arrastar: o ícone começa a sair | 15,6 (17 quadros, intervalo 12,8) | 14,6 (52 quadros, intervalo 4,2) |
| Arrastar: o vizinho desliza | 15,5 (20 quadros, maior intervalo 29,0) | 12,7 (59 quadros, maior intervalo 8,2) |
| Soltar | 12,8 | 9,9 |
| A barra muda para a cor do app clicado | 72,5 / 80,9 (16 quadros, intervalo 16,7) | 65,4 / 70,9 (54 quadros, intervalo 4,2) |

Os menus variam muito de uma rodada para outra (máximo de 57 a 58 ms nas duas versões, 2 de 20 sem resposta em cada) e não mudaram de forma mensurável. As dicas esperam de propósito.

### Causas, por impacto

1. **Animações a 60 quadros por segundo numa tela de 240 Hz.** O `maxFps` do Tarve tem padrão 60: toda transição (hover, clique, deslizar ao arrastar, cor) andava em degraus de 16,7 ms, e uma entrada que chegava logo depois de um quadro esperava o próximo. Correção: `maxFps: null` no `createApp` (`src/main.tsx`), que segue a taxa da tela, como o Windows desenha a própria interface; as janelas abertas com `app.openWindow` herdam.
2. **O botão do app esperava a rajada de eventos do shell terminar.** `scheduleRefresh` (`src/services/windows.ts`) só relia as janelas 30 ms depois do último evento, e cada clique ainda agendava releituras a 120, 300 ou 400 ms. Agora o primeiro evento relê na hora, como a barra do Windows responde, e o resto da rajada vira uma releitura 30 ms depois; as releituras por tempo depois dos cliques saíram, porque os eventos do shell que o clique provoca já releem.
3. **O efeito de clique não aparecia nos apps.** O Tarve aplica `active` só ao nó pressionado, e o clique cai no `HitReach` (a área transparente que estende o botão até as bordas da barra), não no botão que tem o efeito. Pôr o `active` no próprio `HitReach` não serve: o Tarve testa a soltura contra o nó pressionado já encolhido e não manda o clique quando ela cai fora dele, e assim a última linha de pixels da tela e uma faixa de ~5% em cada lado do botão perdiam todos os cliques (0 de 4 em cada ponto). Agora o pressionar vem dos eventos `pointer` que o dock já recebe (`watchPresses` em `src/widgets/builtin/apps.tsx`) e só o ícone encolhe, como na barra do Windows; o `HitReach` e o botão mantêm o tamanho (`pressLook` em `AppIcon`, `OverflowButton` e `WindowButton`). O `HitReach` também ganhou `radius: 0`: o `Pressable` do Tarve tem um raio padrão que arredonda a área que aceita o clique, e os cantos de 2 a 3 px na base do botão perdiam cliques. Com isso, 8 de 8 cliques em cada ponto (centro, última linha, bordas laterais e os dois cantos de baixo) minimizaram ou ativaram o app. O efeito vindo do JS aparece ~2 ms depois do `active` nativo: mediana / p90 de 19,5 / 22,9 ms contra 17,7 / 22,5 ms (n = 40 cada, mesma sessão).
4. **Coleta de lixo completa a cada popup escondido (no Tarve, não corrigido aqui).** Quando uma janela vai para o fundo, o Tarve agenda um GC completo na thread do JS (`collectInBackground`, `node_modules/@tarve/core/dist/npm/index.js:17636`). Os popups do dock se escondem em vez de fechar, então cada um que some dispara essa coleta: rodando do código-fonte com `WINDOWSBAR_PERF=1`, o callback (`index.js:17643`) levou de 6 a 23 ms em média por janela de 30 s, com máximo de 108 ms. Uma entrada nesse intervalo espera. Resolver pede mudança no Tarve. Corrigido no Tarve 0.17.0: com 0.17.1, 72 popups escondidos em 115 s não dispararam a coleta nenhuma vez (veja `docs/tarve-gaps.md`).
5. **Travada na abertura (não resolvida).** Veja "Abertura".

### Renderer dos popups: continua a CPU

`src/dock/surfaces.ts` abre todos os popups com `renderer: "cpu"`, porque cada janela na GPU cria o próprio dispositivo D3D11 e o driver da NVIDIA passa a rodar centenas de threads. Comparação com uma versão idêntica, exceto `POPUP_RENDERER = "auto"`, alternadas em duas rodadas (n = 10; mediana de cada rodada, em ms):

| | Popups na CPU (atual) | Popups na GPU |
| --- | --- | --- |
| Menu do app abre | 17,2 / 13,1 | 32,5 / 29,4 |
| Menu da barra abre | 11,7 / 13,0 | 14,8 / 19,4 |
| Arrastar: o ícone começa a sair (o fantasma é um popup) | 17,6 / 12,7 | 35,3 / 74,2 |
| Arrastar: o vizinho desliza | 13,5 / 15,7 | 14,0 / 30,8 |
| Dica some | 158,9 / 157,6 | 160,2 / 156,7 |
| Threads do processo | 112 | 395–396 |
| Memória privada / em uso | 404–411 / 188–195 MB | 1138–1147 / 245–246 MB |

Na GPU os menus abrem com o dobro da latência, o arrasto demora mais a começar, e o processo usa quase 3 vezes mais memória privada e ~280 threads a mais. A CPU continua.

### CPU

20 s varrendo a barra a 900 px/s, duas rodadas por versão: antes 20,4% e 9,8% de um núcleo, depois 24,8% e 15,1%; parado, 0,3% a 0,8% nas duas. A 240 Hz cada animação desenha até 4 vezes mais quadros, mas a diferença entre rodadas da mesma versão é maior que entre as versões: não há ganho nem perda comprovados.

### Abertura

O medidor abre o dock e passa o ponteiro sobre o Iniciar a cada ~155 ms durante 12 s. Três aberturas alternadas de cada versão:

| | Antes | Depois |
| --- | --- | --- |
| Primeiro hover respondido | 469 / 463 / 793 ms | 482 / 463 / 787 ms |
| Hovers depois dele sem resposta ou acima de 50 ms | 1 / 2 / 4 | 1 / 4 / 3 |
| Maior trecho de hovers lentos ou sem resposta | 155 / 155 / 651 ms | 155 / 620 / 307 ms |
| Mediana dos hovers respondidos | 18,5 / 22,7 / 22,0 ms | 11,6 / 14,4 / 12,7 ms |

Numa das quatro aberturas anteriores da versão antiga, o dock não respondeu ao hover por ~10,6 s, a partir de 1,6 s depois de abrir; isso não se repetiu nas outras 9 aberturas (6 da antiga, 3 da nova). Com `WINDOWSBAR_PERF=1`, os primeiros 30 s tiveram atraso máximo do loop de 683 ms (antes) e 413 ms (depois), mas `refreshWindows` levou no máximo 8 a 10 ms por chamada, e o maior trecho atribuído foi a renderização do Tarve (66 a 116 ms). A origem dessa travada continua desconhecida.

### O que não foi medido

O flyout de mídia, a prévia de widget e o painel de gráfico não entraram no medidor. A prévia de janelas tem outro responsável; no dock atual, o hover em um app abriu a prévia em ~216 ms. A bandeja respondeu ao hover em ~21 ms; com auto-ocultar ligado, encostar na borda mostrou o dock em 22 a 49 ms e sair o escondeu em ~413 ms (só no dock atual, sem comparação).

## Repetir as medições

1. Gere as versões (`bun run build:bun`) com o renderer a comparar em `src/main.tsx`. A opção do `createApp` prevalece sobre `TARVE_RENDERER`.
2. Feche o WindowsBar instalado (`WindowsBar.exe --quit`): só roda um por vez.
3. Rode cada exe com `WINDOWSBAR_PERF=1` e um `APPDATA` próprio (para não tocar na sua configuração), com o stdout redirecionado para um arquivo. Mova o ponteiro sobre a barra no segundo bloco de 30 s. O relatório desse bloco traz `stats dock` com `js.update`, `native.phases.eventWait` e a memória; o CPU do processo vem de `GetProcessTimes`.
4. Para ver o custo de cada quadro na tela, use `TARVE_FRAME_OVERLAY=1`.
