# Publicando versões

Os releases são gerados pelo GitHub Actions (`.github/workflows/release.yml`) com o instalador, o empacotamento e o updater do Tarve.

## Publicar

1. Atualize `version` no `package.json` e faça o commit.
2. Crie e envie a tag:

   ```powershell
   git tag v0.2.0; git push origin v0.2.0
   ```

   Ou use **Actions → release → Run workflow** informando a versão.

O workflow publica em Releases:

| Arquivo | Para quê |
| --- | --- |
| `WindowsBar-Setup-<v>-win32-x64.exe` | Instalador (por usuário, em `%LOCALAPPDATA%\Programs\WindowsBar`) |
| `WindowsBar-<v>-windows-x64.zip` | Versão portátil |
| `WindowsBar-<v>-win32-x64-bun.tarve` | Pacote incremental: o código e os arquivos do app, sem o runtime |
| `WindowsBar-<v>-win32-x64.exe` | Executável completo, baixado só quando o pacote não serve |
| `latest.json` | Manifesto assinado que o app consulta (enviado por último) |

O executável é gerado com `--packs` e `--trim`. Uma cópia instalada baixa só o `.tarve` quando a nova versão roda no mesmo executável (mesmo runtime, versão do Tarve e funções nativas); senão, baixa o executável inteiro. Os pacotes ficam em `%LOCALAPPDATA%\WindowsBar.Dock\packs`.

Com Tarve 0.13.2, a confirmação do pack é responsabilidade do pack host: saída 0 durante a inicialização confirma o pack; crash ou saída não zero nos primeiros 3 s mantém o rollback. O app não manipula mais `tarve.packHost` nem arquivos `<version>.boot`. A troca de 0.13.0 para 0.13.2 requer executável compatível novo; os smokes de `--update` não homologam download, instalação, reinício ou migração de runtime.

Build, pack e instalador usam o runtime Bun, com renderer de GPU (motivo e medições em [docs/performance.md](docs/performance.md)). Antes da publicação, o pack local chama-se `WindowsBar-bun.tarve`; em `updates/`, recebe versão e plataforma conforme a tabela.

O runner instala só o Bun: o script de release roda nele e chama o CLI do Tarve com `bunx --bun`. Cópias instaladas de versões txiki baixam o executável inteiro (~100 MB) na primeira atualização para Bun.

O vigia da barra de tarefas (`watchdog/`, Rust) é compilado pelo `scripts/release.ts` (e pelos testes que o usam) com `cargo build --release`, antes do executável e do pack, que o embutem; uma cópia instalada o recebe pelo exe inteiro ou pelo pack. O `windows-latest` já traz Rust (rustup, cargo) e o Visual Studio com o linker MSVC. Em release local, instale o Rust ([rustup.rs](https://rustup.rs), toolchain `x86_64-pc-windows-msvc`) e o Visual Studio Build Tools com C++.

O pack não troca o executável. Quando a mudança está no próprio exe (como o commit de pilha gravado por `scripts/stack-commit.ts`), publique uma vez com `--full-exe` (no Actions, a opção **full_exe** do Run workflow; a tag não a oferece): sem pack no manifesto, as cópias instaladas baixam o executável inteiro.

Para testar contra um servidor local: `bun run release 0.2.0 --out <pasta> --base-url http://localhost:8765/`, sirva `<pasta>\updates` e rode a cópia instalada com `WINDOWSBAR_UPDATE_URL=http://localhost:8765/latest.json`; `WindowsBar.exe --update` procura, baixa e instala na hora.

Registros históricos dos ensaios com txiki, Bun e Node, de antes de o app ficar só no Bun: [STEP7-RUNTIME-TESTS.md](STEP7-RUNTIME-TESTS.md) e [STEP8-RELEASE-TESTS.md](STEP8-RELEASE-TESTS.md).

## Chave de assinatura

As atualizações são assinadas com Ed25519. A chave privada fica em `windows-bar-update.key` (gerada com `bunx tarve keygen`, fora do git) e no secret `TARVE_UPDATE_PRIVATE_KEY` do repositório; a chave pública está em `src/services/updater.ts` e `scripts/release.ts`.

```powershell
Get-Content -Raw windows-bar-update.key | gh secret set TARVE_UPDATE_PRIVATE_KEY --repo omarcosr/windows-bar
```

Guarde um backup da chave: sem ela, as cópias instaladas não aceitam novas versões.

## Release local

Pré-requisitos: Windows x64, dependências instaladas com `bun install`, Bun 1.3+ e Rust (cargo, MSVC) no PATH e chave de assinatura. Node não é necessário.

```powershell
bun run release 0.2.0 --out "$env:TEMP\WindowsBar-release"
bun run release 0.2.0 --publish # publica no GitHub com gh
```

Sem `--publish`, nada é enviado ao GitHub. Sem `--out`, usa `dist`: `release/` contém instalador e zip, `updates/` contém exe, pack e `latest.json` assinado. Sem chave o script interrompe antes do build; não gere uma chave nova para atualizar instalações existentes.

**A versão posicional altera `package.json`.** Em um ensaio, anote a versão original e restaure somente esse campo ao terminar (inclusive se houver falha), preservando outras alterações locais. Para manter a versão atual, omita `0.2.0`.

Feche o WindowsBar que estiver rodando de `dist\WindowsBar.exe` antes: o arquivo fica em uso.

O instalador é configurado em `tarve.installer` no `package.json`: ele roda `WindowsBar.exe --quit` antes de instalar ou desinstalar e `--autostart on|off` para a opção de iniciar com o Windows.
