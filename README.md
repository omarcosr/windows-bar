# WindowsBar

Uma barra de tarefas com widgets para o Windows 11. Fica no lugar da barra do Windows, com seus apps, música, relógio, clima, bandeja e mais de 90 widgets para escolher, em sete materiais: do padrão com cara de Windows a vidro e pérola.

[![A barra mudando de material, respondendo ao mouse, abrindo o painel de música e passando de flutuante a barra inteira](docs/media/windowsbar.webp)](docs/media/windowsbar.mp4)

**[Baixar para Windows 11](https://github.com/omarcosr/windows-bar/releases/latest)** · [Materiais](#materiais) · [Widgets](#widgets) · [Como usar](#como-usar) · [Configurações](#configurações) · [Criando widgets](#criando-widgets)

Grátis e de código aberto. Interface desenhada nativamente com [Tarve](https://tarve.dev), sem navegador embutido. Inspirada na [Luma Bar](https://lumabar.xyz/).

## Materiais

![A mesma barra em Padrão, Gelo, Cristal, Pérola, Luz, Pérola negra e Fumê](docs/media/materials.webp)

O vidro e a pérola pegam a cor do seu wallpaper; menus e painéis acompanham. Brilho, fosco, refração, transparência e intensidade das cores são ajustáveis.

## Flutuante ou inteira

![Em cima, a barra flutuante em Pérola negra; embaixo, a barra inteira em Pérola](docs/media/formats.webp)

Nos dois formatos a barra pode reservar o espaço dela na tela, seguir a cor do app aberto ou se ocultar sozinha.

## Vários monitores

A barra pode aparecer só na tela principal, como no Windows ou em todas as telas. As outras telas têm a própria lista de widgets, os mesmos apps fixados e os efeitos da principal; quais janelas cada barra mostra segue o que está escolhido no Windows. Os ícones da bandeja ficam na barra principal.

## Painéis

![Painel de música aberto sobre a barra em Pérola, com capa, tempo e controles](docs/media/music.webp)

Passe o mouse na música para ver capa, tempo e controles. Nos apps, aparecem as miniaturas das janelas abertas.

Os blocos da barra também abrem painéis próprios, que você monta escolhendo os blocos e a ordem:

- **Início**: notificações, música e calendário.
- **Configurações rápidas**: Wi-Fi, Bluetooth, volume de cada app, brilho e modo de energia.
- **Processador e memória**: uso, histórico e os programas que mais pesam.
- **Discos**: o espaço de cada unidade.

Quem preferir os painéis do Windows pode continuar com eles, nas opções de cada widget.

<sub>Imagens ilustrativas, com o vidro e a pérola desenhados pelo código do app. Música, horário e números são exemplos.</sub>

## Instalação

1. Baixe o `WindowsBar-Setup-<versão>-win32-x64.exe` em [Releases](https://github.com/omarcosr/windows-bar/releases/latest).
2. Execute. A instalação é por usuário (não pede administrador) e vai para `%LOCALAPPDATA%\Programs\WindowsBar`.
3. Escolha se quer atalho na área de trabalho e se o WindowsBar deve iniciar com o Windows.

> O executável ainda não é assinado digitalmente, então o Windows SmartScreen pode avisar na primeira execução. Clique em **Mais informações → Executar assim mesmo**.

Prefere sem instalar? Baixe o `.zip` da mesma página, extraia e rode `WindowsBar.exe` (essa versão não se atualiza sozinha).

Requisitos: Windows 11, 64 bits.

## Como usar

| Ação | Onde |
| --- | --- |
| Abrir um app / alternar janelas | Clique no ícone. Com várias janelas abertas, aparece o preview para escolher. |
| Menu do app (fixar, fechar, abrir local do arquivo) | Clique direito no ícone. |
| Reordenar apps | Arraste o ícone. |
| Ver as janelas de um app | Passe o mouse no ícone. |
| Menu Iniciar | Clique no botão do Windows; clique direito abre o menu de sistema (como o Win+X). |
| Adicionar, remover e reordenar widgets | Clique direito em uma área vazia → **Configurações da barra…** → **Na barra** ou **Adicionar**. |
| Configurações da barra | Clique direito em uma área vazia → **Configurações da barra…**. |
| Menu de um widget (mover, remover) | Clique direito no widget. |
| Fechar o WindowsBar | Clique direito em uma área vazia → **Sair do WindowsBar**. |

### Widgets

São mais de 90, em **Configurações da barra → Adicionar**, com busca e categorias:

| Categoria | Alguns deles |
| --- | --- |
| Relógio e clima | Relógio e clima, relógio flip e analógico, relógios mundiais, calendário de 7 dias, previsão por hora, nascer e pôr do sol |
| Sistema | CPU e RAM, temperatura, rede, armazenamento, seis estilos de bateria, brilho, notificações, idioma do teclado, bandeja |
| Apps | Apps fixados e abertos (com os contadores de notificação de cada um), pesquisa, abertos recentemente, lixeira, tela de fundo |
| Mídia | Tocando agora (Spotify, navegador, Apple Music e outros), saída de áudio, microfone |
| Finanças | Câmbio, cripto, ações, Stripe, Shopify, Paddle, Gumroad, Polar, Lemon Squeezy |
| Produtividade | Pomodoro, timer, tarefas, notas, agenda (iCal), tempo de tela, GitHub, Linear, limites de uso do Claude, Codex e outras IAs |

Alguns widgets de serviços pedem uma chave de acesso, informada nas opções do próprio widget. Sem ela, mostram dados de exemplo ou o aviso para conectar. Prefira chaves somente de leitura.

### Configurações

Em **Configurações** você ajusta:

- **Aparência**: formato e material, escolhidos por imagem, com os ajustes de cada um (brilho, fosco, refração, cores na borda; em Luz, as luzes do app em uso, da capa da música e do mouse); altura, cantos, tamanho dos ícones e espaço entre widgets.
- **Posição**: em quais telas a barra aparece, alinhamento, distância da borda, reserva de espaço para as janelas maximizadas, faixa em volta do dock (ou a barra inteira) na cor do app aberto e ocultar automaticamente.
- **Efeitos**: a onda que o mouse levanta na borda da barra e a gota com que os painéis e menus saem dela, com altura, largura, velocidade e movimento.
- **Ícones e janelas**: movimento suave ou elástico (com a elasticidade que você quiser), efeito ao passar o mouse, luz ao passar o mouse nos blocos (efeito, cor, intensidade e velocidade), linha de app aberto, ícones empilhados, comportamento do clique, miniaturas e menus que surgem suavemente.
- **Avisos**: como o ícone de um app pede sua atenção.
- **Painéis**: a aparência de tudo o que abre da barra (tamanho, cantos, material, transparência, cor e animação) e o conteúdo de cada painel.
- **Sistema**: idioma (português, inglês, japonês ou chinês simplificado; por padrão segue o Windows, com inglês para os demais idiomas), abrir com o Windows, atualizações automáticas e restaurar os padrões.
- **Na barra**: ordem e opções de cada widget que está na barra, a da tela principal ou a das outras.
- **Adicionar**: todos os widgets, com busca e categorias.

A configuração fica em `%APPDATA%\windows-bar\config.json`.

## Atualizações

O WindowsBar procura novas versões um minuto depois de abrir e a cada 6 horas. Na maioria das versões o download é só o código do app (algumas centenas de KB), sem baixar o executável inteiro de novo. Com **Baixar atualizações sozinho** ligado, a nova versão é baixada e verificada (assinatura digital) em segundo plano e instalada quando você clicar em **Reiniciar e atualizar** em **Configurações da barra → Sistema**. Também dá para procurar na hora pelo ícone do WindowsBar na bandeja → **Procurar atualizações**.

## Desinstalar

**Configurações do Windows → Apps → Aplicativos instalados → WindowsBar → Desinstalar.** A barra do Windows volta automaticamente.

Se o WindowsBar for encerrado à força (pelo Gerenciador de Tarefas, por exemplo) ou falhar, um pequeno vigia devolve a barra do Windows como ela estava; se o Explorer tiver fechado junto, ele espera o Explorer voltar por até uns 10 minutos. Depois de uma falha, se o WindowsBar estava aberto havia mais de um minuto, o vigia também o abre de novo (não depois de você fechá-lo, nem pelo Gerenciador de Tarefas). Se mesmo assim a barra do Windows não voltar ou continuar se ocultando sozinha, abra o WindowsBar e feche-o pelo menu do ícone na bandeja.

## Problemas e sugestões

Abra uma [issue](https://github.com/omarcosr/windows-bar/issues) com a versão do Windows, a versão do WindowsBar (em **Configurações da barra → Sistema**) e, se possível, um print.

Se a barra deu erro ou travou, anexe também os registros em `%APPDATA%\windows-bar`: `errors.log` (os erros, com chaves e tokens mascarados) e `stalls.log` (cada travamento, com a chamada ou tarefa que segurou a barra e se ela estava calculando ou esperando). Eles podem conter caminhos e nomes de arquivos, incluindo o seu nome de usuário do Windows: confira o conteúdo antes de anexá-los a uma issue, que é pública.

---

## Criando widgets

Cada widget é um arquivo `.tsx` com `defineWidget()`. Ainda não há carregamento de plugins externos: widgets novos entram no app por pull request.

### Ambiente

Requer Windows 11 x64 e [Bun](https://bun.sh) 1.3+, o único runtime do app no desenvolvimento, no build e no release. O executável distribuído já inclui o runtime: quem usa o app não precisa instalar nada. `bun run build` gera `dist/bun/WindowsBar.exe`.

O vigia que confere e devolve a barra do Windows depois que o dock termina, de qualquer jeito (saída, encerrado à força, travamento) (`watchdog/`, um exe pequeno em Rust) é compilado com [Rust](https://rustup.rs) e o toolchain MSVC (Visual Studio Build Tools com "Desenvolvimento para desktop com C++"): `bun run build:watchdog` gera `dist/watchdog/release/windowsbar-watchdog.exe`, e `bun run dev`, `bun start`, `bun run build`, o release e os testes que precisam dele já o compilam (o cargo não refaz nada quando ele está em dia).

Por que Bun com o renderer de GPU: veja [docs/performance.md](docs/performance.md). Os limites conhecidos do Tarve estão em [docs/tarve-gaps.md](docs/tarve-gaps.md).

```powershell
git clone https://github.com/omarcosr/windows-bar
cd windows-bar
bun install
bun run dev                 # roda o dock e recarrega ao salvar
bun start -- --widgets      # roda e abre a galeria de widgets
bun run typecheck
bun test scripts
```

Só roda um WindowsBar por vez: com uma cópia instalada aberta, a segunda execução apenas abre a galeria da primeira, então feche a instalada (clique direito na barra → **Sair do WindowsBar**) antes de desenvolver.

### Um widget mínimo

`src/widgets/builtin/counter.tsx`:

```tsx
import { Text, store } from "@tarve/core";
import { ui } from "../../theme";
import { Tile } from "../ui";
import { defineWidget } from "../types";

export default defineWidget({
  type: "counter",                  // id único, salvo na configuração
  name: "Contador",                 // nome na galeria
  description: "Conta cliques.",
  category: "productivity",         // clock | apps | system | media | finance | productivity
  defaultConfig: { step: 1 },       // config por instância
  setup(ctx) {
    const state = store({ count: 0 });   // store: mudanças redesenham o widget
    ctx.every(60_000, () => {});         // polling, cancelado quando o widget sai da barra
    ctx.onDispose(() => {});             // qualquer outra limpeza
    return state;
  },
  View({ state, ctx, preview }) {
    return (
      <Tile width={90} onClick={() => (state.count += ctx.config.step)}>
        <Text size={16} weight={700} color={ui.text}>{String(state.count)}</Text>
      </Tile>
    );
  },
  menu({ state, ctx }) {
    // Itens próprios do clique direito; o dock acrescenta mover, widgets e remover.
    return [[{ label: "Zerar", icon: "x", onSelect: () => (state.count = 0) }]];
  },
});
```

E registre em `src/widgets/builtin/index.ts`:

```ts
import counter from "./counter";
// ...
for (const widget of [clockWeather, start, apps, /* ... */, counter]) registerWidget(widget);
```

### API

| | |
| --- | --- |
| `setup(ctx)` | Roda uma vez por instância na barra (dois relógios têm estado e config separados). Retorne um `store`. |
| `View({ state, ctx, preview })` | Desenha o widget. `preview` é `true` quando ele aparece na galeria: evite efeitos colaterais ali. |
| `menu({ state, ctx })` | Opcional. Seções de itens `{ label, icon?, danger?, onSelect }` do clique direito. |
| `ctx.config` | Config salva da instância (reativa). Depois de alterar, chame `ctx.save()`. |
| `ctx.every(ms, fn)` | Roda `fn` agora e a cada `ms` enquanto o widget está montado. Erros são registrados, não lançados. |
| `ctx.onDispose(fn)` | Limpeza quando o widget é removido. |
| `ctx.app` | O `AppHandle` do Tarve (janelas, menus nativos etc.). |

### O que reaproveitar

- **Componentes** (`src/widgets/ui.tsx`): `Tile` (o bloco padrão, já com hover e altura da barra), `Sparkline`, `Meter`, `RoundButton`, `Dot`, `Spacer`, `WindowsLogo` e `iconHover()` para aplicar o efeito de hover escolhido pelo usuário.
- **Tema** (`src/theme.ts`): cores (`ui.text`, `ui.faint`, `ui.green`, `ui.danger`...) e `numeric` para números com largura fixa. Use-os para o widget combinar com a barra.
- **Serviços** (`src/services/`): dados compartilhados que só são consultados enquanto algum widget usa: janelas e apps (`windows.ts`, inclusive `launch()`), CPU/RAM (`system.ts`), mídia (`media.ts`), clima (`weather.ts`), rede/volume/bateria (`status.ts`), ícones de apps (`icons.ts`).

Componentes de layout e texto (`Row`, `Column`, `View`, `Text`, `Image`...) e `store` vêm do `@tarve/core`; veja a [documentação do Tarve](https://tarve.dev).

### Boas práticas

- Use `ctx.every` em vez de `setInterval`, para o polling parar quando o widget for removido.
- Mantenha o widget na altura da barra: o `Tile` já cuida disso; prefira larguras fixas.
- Nada de bloquear a thread principal: chamadas de rede com `fetch` assíncrono, trabalho pesado em serviços.
- Textos da interface em português, inglês, japonês e chinês simplificado, sempre por `t()` (veja abaixo).
- Rode `bun run typecheck` antes de abrir o PR e inclua um print do widget na barra.

### Como o app está organizado

| Camada | Arquivos |
| --- | --- |
| Janela nativa: posição, reserva de espaço, esconder a barra do Windows, tela cheia | `src/native/dock-window.ts`, `src/native/win32.ts` |
| Barras das outras telas: um processo por monitor, iniciado e seguido pela principal | `src/runtime/bar.ts`, `bar-processes.ts`, `bar-channel.ts` |
| Vigia que confere e devolve a barra do Windows depois que o dock termina | `watchdog/src/main.rs`, `src/native/watchdog.ts` |
| Bandeja e contadores de notificação (repassados ao Explorer) | `src/native/tray-host.ts`, `src/services/taskbar-host.ts`, `src/services/badges.ts` |
| Serviços de dados | `src/services/` |
| Sistema de widgets | `src/widgets/types.ts`, `registry.ts`, `host.ts` |
| Widgets incluídos | `src/widgets/builtin/` |
| Dock, galeria e configurações | `src/dock/`, `src/gallery/` |
| Vidro, pérola e transições | `src/glass/` |
| Textos da interface (i18next) | `src/i18n/`, `src/locales/<idioma>/translation.json` |

Todo texto visível passa por `t("namespace.chave")`, com a mesma chave em cada `src/locales/<idioma>/translation.json` (`pt-BR`, `en-US`, `ja-JP` e `zh-CN`; em japonês e chinês os plurais têm só a forma `_other`); o `typecheck` acusa chaves inexistentes.

As imagens e o vídeo deste README saem de `bun scripts/readme-media.ts` (precisa do Edge e do ffmpeg).

Para publicar versões, veja [RELEASING.md](RELEASING.md).

## Licença

[MIT](LICENSE).
