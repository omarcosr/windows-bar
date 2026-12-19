# Gaps do Tarve

Limitações e bugs do Tarve (`@tarve/core`, fonte em `A:\tarve`) que afetam o WindowsBar ou os outros apps feitos com ele. Cada item diz onde o problema está, como aparece e qual contorno existe aqui. Versão atual: `@tarve/core` 0.16.0 (`package.json`).

Legenda: `[ ]` aberto · `[?]` observado, causa não confirmada · `[x]` resolvido no Tarve

## Janelas e ícones

- [ ] **Ícone da janela grande demais.** `window_icons` (`A:\tarve\native\src\runtime.rs:1419-1420`) registra o ícone pequeno com 64 px e o grande (`ICON_BIG`) com 256 px; um app Win32 comum registra o tamanho do sistema (`SM_CXICON`: 32 px a 100%, 40 a 125%). Medido no 0.16.0 nas janelas do WindowsBar, Termio, Wormhole e YouTubeMusic: `ICON_BIG` 256×256, `ICON_SMALL` 64×64 (Windows Terminal: 40×40 e 20×20). Quando o DWM não tem imagem de uma janela minimizada, ele desenha um fundo cinza com o `ICON_BIG` no tamanho original, sem reduzir e sem respeitar o retângulo do thumbnail: no preview do dock o ícone cobre o card inteiro e vaza da borda, e o Alt+Tab usa a mesma representação. Correção sugerida: gerar os dois ícones com `GetSystemMetricsForDpi(SM_CXICON / SM_CXSMICON, dpi)` da janela e refazê-los quando o DPI mudar. Contorno aqui: nenhum.
- [?] **Janela minimizada sem imagem no DWM.** O preview de uma janela minimizada só mostra o conteúdo se o DWM guardou uma imagem dela; sem isso cai no ícone (item acima). Medido com `DwmQueryThumbnailSourceSize`: Termio e Wormhole minimizados dão 250×136 (o tamanho da representação por ícone), o YouTubeMusic minimizado dá 1320×820 (tem imagem). Não se sabe por que só algumas janelas Tarve perdem a imagem; uma hipótese não testada é a renderização ou a liberação da superfície ao minimizar.
- [ ] **`show()` sempre ativa a janela, e uma janela escondida deixa de ser pintada.** Ativar encerra um arrasto em andamento, e uma janela escondida por outro meio volta sem nada desenhado. Contorno: o menu do dock fica "mostrado" para o Tarve e é escondido com `DWMWA_CLOAK` (`src/menu/dock-menu.tsx:415`).
- [ ] **`WindowFocusChange` vazio** quando o Tarve não sabe para onde o foco foi. Contorno: `DockWindow.pointerOn` (`src/native/dock-window.ts:268`).
- [ ] **A instância única é liberada antes do processo terminar**, enquanto o dock ainda devolve a faixa da tela, a barra do Explorer e a bandeja. Contorno: mutex próprio `Local\WindowsBar.Dock` (`src/main.tsx:59`).

## Eventos e renderização

- [ ] **Todo handler de elemento re-renderiza o dock inteiro** (~11 ms no txiki). Contorno: hover e dicas lidos dos eventos `pointer` da janela, não de `onHover`/`onPointerMove` (`src/widgets/builtin/apps.tsx:46`, `src/menu/hover-tip.tsx:198`).
- [ ] **GC completo a cada janela que vai para o fundo.** `collectInBackground` (`node_modules/@tarve/core/dist/npm/index.js:17636`, ainda presente no 0.16.0) roda na thread do JS; os popups do dock se escondem em vez de fechar e cada um dispara a coleta (6 a 23 ms em média, máximo de 108 ms). Medições em `docs/performance.md`, item 4 de "Causas, por impacto". Contorno aqui: nenhum.
- [ ] **`active` só no nó pressionado, soltura testada contra o nó já encolhido e raio padrão do `Pressable` na área de clique.** Cliques na borda do botão se perdiam. Contorno: pressionar vindo dos eventos `pointer` (`watchPresses`) e `radius: 0` no `HitReach` (`docs/performance.md`, item 3).
- [ ] **Clique direito só vai ao `Pressable` mais interno**, nunca ao slot do widget em volta. Contorno: `openWidgetMenuAtPointer` (`src/dock/widget-menu.ts:47`).
- [ ] **`<Image src="x.exe">` pega o quadro do ícone no degrau de tamanho mais próximo** (256 px, ou 32 px para um ícone de 30 px a 125%) e a GPU reescala sem mipmaps, com bordas serrilhadas. Contorno: o shell renderiza o ícone no tamanho exato (`src/services/icons.ts:7`, `src/native/shell-core.ts:82`).

## APIs nativas

- [ ] **`messageWindow` identifica as respostas de `WM_COPYDATA` só por `dwData`.** `Shell_NotifyIconGetRect` não consegue diferenciar posição de tamanho. Contorno parcial: a posição sai exata e o tamanho igual ao ponto (`src/native/tray-host.ts:517`).
- [?] **`messageWindow` com `waitReplies` trava em ciclo com a thread do JS.** A thread da árvore espera `onMessage` por até `replyTimeout`, e a documentação só avisa do caso em que a própria thread do JS faz o `SendMessage`. Qualquer chamada síncrona da thread do JS que espere a thread da árvore fecha o mesmo ciclo: `SetWindowPos` numa janela da árvore, ou `SHAppBarMessage`/`Shell_NotifyIcon`, que acham a bandeja por `FindWindow("Shell_TrayWnd")`. No dump de 19/12 04:49 (`%LOCALAPPDATA%\WindowsBarDiag\WindowsBar-20261219-044917.dmp`) a thread do JS estava em `NtUserSetWindowPos` na bandeja do dock. A thread da bandeja, dentro do `SendMessageTimeoutW` que repassa a mensagem ao Explorer, recebeu outra mensagem, e o window procedure do Tarve ficou num `WaitOnAddress` dentro do `tarve_native.dll`. A bandeja ficou 85 s sem responder e o dock de 10 a 30 s por vez. Sem símbolos (item em "Travamentos e diagnóstico") não dá para confirmar que essa espera é a resposta do JS. Correção sugerida: a thread da árvore não esperar o JS enquanto atende uma mensagem aninhada, ou a documentação de `waitReplies` dizer que nenhuma chamada síncrona da thread do JS pode alcançar a árvore. Contorno: fora do encerramento da sessão e da saída do app, a thread do JS só alcança a bandeja pelos workers do FFI assíncrono (`appBarMessageAsync` em `src/native/win32.ts`, `startTrayHost` em `src/native/tray-host.ts`).
- [ ] **FFI assíncrono só para funções exportadas.** `async: true` existe em `openPluginLibrary`, mas `pointerFunction`, a chamada por endereço usada para métodos COM pela vtable, sempre roda na thread do JS. Chamadas COM que esperam outro processo ou serviço (UI Automation no Explorer, Core Audio, `Shell.Application`) não têm como sair da thread. Além disso, cada instância de biblioteca tem uma fila só: uma chamada lenta atrasa as seguintes da mesma instância. Contornos: `DispCallFunc` do `oleaut32`, declarado `async`, chama o slot da vtable no worker (`onUiaThread` em `src/native/taskbar-buttons.ts`), e chamadas que podem demorar abrem uma instância própria (`openCommandWorker` em `src/native/desktop.ts`).
- [ ] **`app.appBar` não expõe o estado da barra do Explorer nem as notificações do AppBar.** Ele reserva a faixa e acha a barra do Explorer mesmo com um `Shell_TrayWnd` próprio, mas não lê nem grava o auto-ocultar (`ABM_GETSTATE`/`ABM_SETSTATE`) e não entrega `ABN_FULLSCREENAPP`/`ABN_POSCHANGED`. Contornos: `SHAppBarMessage` próprio, com uma rota que baixa a bandeja do dock durante a chamada (`AppBarRoute` em `src/native/win32.ts`, `setAppBarRoute` em `src/native/tray-host.ts`), e um segundo AppBar sem faixa só para receber `ABN_FULLSCREENAPP` (`startShellEvents` em `src/native/shell-events.ts`).

## Travamentos e diagnóstico

- [ ] **`tarve_native.dll` sem PDB correspondente.** Nenhum dos 530 PDBs em `A:\tarve` corresponde à DLL dos dumps do WindowsBar (o dbghelp carrega sem símbolos), então os quadros do Tarve aparecem só como deslocamentos e nenhum travamento dentro dele pode ser nomeado. Correção sugerida: guardar o PDB de cada build publicado junto com a versão. Contorno: nenhum.
- [?] **Travamento de 50 s dentro do `tarve_native.dll`.** No dump de 18/12 02:18 (`%LOCALAPPDATA%\WindowsBarDiag\WindowsBar-20261218-021847.dmp`) a thread do JS e a das janelas esperavam ao mesmo tempo uma trava dentro do Tarve; o dock ficou 50 s parado. Sem símbolos (item acima) a função não foi identificada. Contorno: nenhum.

## Runtimes

- [ ] **txiki: o shim de `Buffer` não implementa UTF-16LE.** Observado no 0.13.0 (`STEP7-RUNTIME-TESTS.md`); não reverificado no 0.16.0. Contorno: `encodeWide`/`decodeWide` (`src/native/wide.ts`).
- [ ] **Node não inicia** (`Could not create native event wake pipe: 231`). Observado no 0.13.7 (`docs/performance.md`); não reverificado no 0.16.0.

## Resolvidos

- [x] txiki: `spawn` com `windowsHide` sem `detached` derrubava o processo (0xC0000005). Corrigido no 0.13.5 (`src/runtime/proc.ts`).
- [x] Thumbnails DWM, Aero Peek e exclusão do Peek: hoje vêm do `@tarve/core` (`windowThumbnail`, `peekWindow`, `setWindowPeek`), usados em `src/menu/window-preview.tsx`.
