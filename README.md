# codefuse

Painel local para Windows que controla vários projetos numa tela só, com três IAs: Claude, Codex e Antigravity. Cada projeto tem uma aba por IA, cada uma com a conta que você escolher.

Especificação em `docs/PRD.md`, decisões em `docs/CONTEXTO-CONVERSA.md`, referência visual em `docs/design/proposta-visual.html`. O protótipo antigo está em `docs/referencia/prototipo/` só como referência.

## Requisitos

- Windows 10/11, Node.js 20+, Git for Windows
- Claude e Codex vêm junto: o codefuse usa o `claude.exe` do Claude Agent SDK e o `codex.exe` do pacote `@openai/codex`. Não precisa instalar os comandos.
- O Antigravity é instalado à parte, só se você for usar (veja As três IAs).

## As três IAs

| IA | Conta | Programa | Pasta padrão da conta |
| --- | --- | --- | --- |
| Claude | Claude | vem com o codefuse | `%USERPROFILE%\.claude-<id>` |
| Codex | ChatGPT | vem com o codefuse | `%USERPROFILE%\.codex-<id>` |
| Antigravity | Google | instalado à parte | `%USERPROFILE%\.antigravity-<id>` |

**Instalar o Antigravity.** O `agy` vem do instalador oficial do Google. No PowerShell:

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

Ele fica em `%LOCALAPPDATA%\agy\bin\agy.exe`. O codefuse procura em `AGY_EXECUTAVEL`, no `PATH` e nesse caminho a cada turno, então não precisa reabrir o app depois de instalar. Sem o `agy`, a mensagem para o Antigravity volta com o erro "Antigravity CLI (agy) não encontrado" e o comando acima. Claude e Codex continuam funcionando.

**Entrar em cada conta, pela tela.** Em Contas, crie a conta escolhendo a IA e clique em Entrar. Abre uma janela do PowerShell com o título "codefuse: entrar na conta <nome>":

- **Claude:** o navegador abre; entre com a conta Claude que deve ficar ali. A conta aparece como logada sozinha.
- **Codex:** o navegador abre; entre com a conta ChatGPT. O login fica em `auth.json`, na pasta da conta, e a conta aparece como logada sozinha.
- **Antigravity:** siga o link da janela, entre com a conta Google e cole o código de volta na janela. O painel não tem como conferir esse login, então a conta não mostra se está logada; o primeiro turno confirma.

Mensagem enviada sem login volta com um erro claro: "Conta ChatGPT sem login. Clique em Entrar na conta." ou "Conta Google do Antigravity sem login. Clique em Entrar na conta."

**Uma conta Google por usuário do Windows.** O `agy` guarda o login no Gerenciador de Credenciais do Windows, com um nome fixo. A pasta de cada conta separa configuração e conversas, mas não o login: entrar numa segunda conta Google tende a trocar a conta de todas. Para duas contas Google, use dois usuários do Windows. Claude e Codex não têm esse limite: cada conta guarda o login na própria pasta.

**Abas por projeto.** Um projeto nasce com uma IA. As outras entram pelas abas do projeto aberto, cada uma com a própria conversa, fila, permissões e conta. Remover uma aba pede a IA parada, e o projeto precisa de pelo menos uma.

**Rodar juntas: cópia isolada.** Se outra IA já está trabalhando na mesma pasta de um repositório git, a que chega vai para uma cópia isolada (`git worktree`, no branch `codefuse/<ia>`) e fica nela. Juntar traz o trabalho para a pasta principal; se houver conflito, a pasta fica como estava e o painel lista os arquivos. Descartar apaga a cópia. Fora de um repositório git não há cópia: o painel avisa no log e as IAs dividem a pasta.

**Troca de conta só manual.** A conta de cada aba muda só pelo seletor do projeto aberto, com a IA parada, e só para outra conta da mesma IA. O codefuse nunca troca de conta nem de IA sozinho. Quando o limite acaba, a aba pausa e retoma na mesma conta.

## Configurar

Tudo pela interface do codefuse. O primeiro uso vem com uma conta "Pessoal" sem login e nenhum projeto.

- **Contas:** crie uma conta por login (ex.: "Pessoal", "Empresa"). Cada conta tem uma IA e uma pasta própria; no Claude, a pasta vira o `CLAUDE_CONFIG_DIR` dela. "Entrar" abre uma janela do PowerShell com o título "codefuse: entrar na conta <nome>" rodando o login da IA (no Claude, `claude auth login`); o navegador abre e você entra com a conta que deve ficar ali. Quando o login termina, a conta aparece como logada sozinha e a janela fecha. Se o navegador já estiver em outra conta Claude, saia dela antes ou use uma janela anônima. Remover uma conta só tira do painel (a pasta e o login ficam); não dá para remover uma conta em uso por algum projeto.
- **Projetos:** escolha a pasta (com o navegador de pastas ou colando o caminho), o nome e a conta. A sessão nasce na hora, sem reiniciar. Editar muda nome, pasta e prioridade (1 aparece primeiro); a conta muda pelo seletor do projeto aberto. Remover tira do painel, mas não apaga a pasta nem a conversa. Editar e remover pedem o projeto parado.
- O assistente de voz também cadastra projetos quando você pede ("adiciona a pasta loja dentro de C:\dev na conta Pessoal"). Se faltar a pasta ou a conta, ele pergunta; ele nunca escolhe a conta sozinho.

Avançado: a mesma configuração fica em `config/perfis.json` (`id`, `nome`, `pasta`) e `config/projetos.json` (`id`, `nome`, `pasta`, `perfil`, `prioridade`). Edite com o servidor parado. Pelo terminal, `.\scripts\login-perfis.ps1` faz o login das contas sem login (`-Status` mostra quem está logado, `-Perfil <id>` refaz um login); ele usa o `claude` do PATH ou, se não houver, o `claude.exe` do SDK.

## Rodar

- Dois cliques em `iniciar.cmd`: instala, compila o painel se faltar e abre http://localhost:4777.
- Ou: `npm install`, `npm run build`, `npm start`.
- Desenvolvimento: `npm run dev` (servidor e painel com recarga). Checagem: `npm run check`. Testes: `npm test`.

Para abrir o VS Code com uma conta específica: `.\scripts\vscode-com-perfil.ps1 -Perfil empresa -Pasta C:\dev\financeiro`.

## App para Windows

O painel também roda como app próprio (Electron), com janela, ícone na bandeja e instalador. O servidor sobe dentro do app, na mesma porta 4777 e só em `127.0.0.1`.

- **Gerar o instalador:** `npm install` e `npm run dist`. O resultado fica em `release\codefuse Setup <versão>.exe`; a pasta `release\win-unpacked\` tem o app sem instalar.
- **Rodar em desenvolvimento:** `npm run app` (compila o painel e o processo do Electron e abre a janela com o código local). Se o terminal tiver `ELECTRON_RUN_AS_NODE=1` (o terminal do VS Code e o Claude Code podem definir), remova a variável antes.
- **Instalar:** rode o instalador. Ele instala só para o seu usuário (sem pedir administrador), deixa escolher a pasta e cria atalhos na área de trabalho e no Menu Iniciar. Desinstalar não apaga os seus dados.
- **Veio do Painel Claude:** se `%APPDATA%\Painel Claude` existir e `%APPDATA%\codefuse` ainda não tiver `config\`, a primeira abertura copia `config\`, `data\` e `modelos\` para a pasta nova (com a voz baixada, pode levar alguns segundos antes da janela abrir). A pasta antiga fica como está; apague quando quiser. Feche o app antigo antes: ele também usa a porta 4777.
- **Escolher pasta:** no app, "Escolher pasta" abre o seletor do Windows.
- **Configuração e dados:** ficam em `%APPDATA%\codefuse`: `config\perfis.json`, `config\projetos.json`, `data\estado.json` e `modelos\` (voz). No primeiro uso o app copia os exemplos de `config\` para lá (uma conta "Pessoal" e nenhum projeto); contas e projetos se criam pela interface. Para usar os scripts com o app, defina antes `$env:PAINEL_DADOS = "$env:APPDATA\codefuse"`.
- **Bandeja:** fechar a janela só esconde o painel; os projetos continuam rodando. Clique no ícone para abrir. No menu do ícone: "Abrir painel", "Iniciar com o Windows" (abre direto na bandeja ao entrar no Windows) e "Sair", que interrompe os turnos em andamento e encerra.
- **Atalho de voz:** segurar Ctrl+Espaço fala com o painel mesmo com a janela oculta. A tecla também chega ao programa em foco.
- **Porta ocupada:** se o `npm start` ou outra cópia já estiver na porta 4777, o app avisa e fecha. Abrir o app de novo só traz a janela que já está aberta.
- **Aviso do Windows:** o instalador e o app não têm assinatura digital. O SmartScreen mostra "O Windows protegeu o computador"; clique em "Mais informações" e "Executar assim mesmo". Com o Controle Inteligente de Aplicativos (Smart App Control) ligado, o Windows pode bloquear o app sem essa opção, ou bloquear só o `ffmpeg.dll` dele: o ícone aparece na bandeja e a janela não abre. Nesse caso, rode pelo código (`npm run app` ou `iniciar.cmd`).

Para recriar o ícone a partir da marca do design: `powershell -ExecutionPolicy Bypass -File build\gerar-icone.ps1`.

## Como funciona

- **Contas.** Todas ficam logadas ao mesmo tempo, cada uma na sua pasta. A troca de conta de um projeto é sempre manual, no cabeçalho do projeto aberto, só com o projeto parado. A conversa é copiada para a conta nova.
- **Limite.** Quando a conta de um projeto atinge o limite, o projeto fica "Pausado" e retoma sozinho na mesma conta 1 minuto após a renovação. O painel nunca troca de conta sozinho. Para seguir antes, ative créditos extras na própria conta ou use uma chave de API no projeto.
- **Cobrança.** Cada sessão roda sem `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` e `CLAUDE_CODE_OAUTH_TOKEN`, então usa a assinatura mesmo que essas variáveis existam no sistema. A exceção é o modo API de um projeto (abaixo).
- **Prioridade.** Com o uso de uma conta em 80% ou mais, os projetos dessa conta com prioridade menor ficam "Em espera": o turno em andamento termina, mas a próxima mensagem só começa quando o uso cair abaixo de 80% ou a conta renovar. O botão "Rodar mesmo assim" libera o projeto até o uso cair e subir de novo. A conta nunca muda. Projetos em modo API não entram nessa conta nem no indicador de uso.
- **Permissões.** Edições de arquivo são aceitas sozinhas. Comandos e outras ferramentas pedem Permitir ou Negar no painel.
- **Segurança.** O servidor escuta só em `127.0.0.1`. O painel nunca lê as credenciais; só verifica se `.credentials.json` existe.

## Sessões abertas no VS Code (hooks)

O painel recebe os hooks `Stop` e `Notification` do Claude Code em `POST /api/hooks`. Quando a pasta da sessão é a pasta de um projeto, o projeto mostra "Sessão aberta no VS Code" com a última mensagem e o painel avisa. Sessões em pastas que não são projetos são ignoradas, assim como as sessões do próprio painel.

```powershell
.\scripts\instalar-hooks.ps1                  # instala em todos os perfis
.\scripts\instalar-hooks.ps1 -Perfil empresa  # só num perfil
.\scripts\instalar-hooks.ps1 -Padrao          # também em %USERPROFILE%\.claude
.\scripts\instalar-hooks.ps1 -Remover         # desfaz
```

O script faz backup do `settings.json` (`settings.json.bak-<data>`), não duplica e preserva os hooks que já existem. Com o painel fechado, o hook sai em silêncio. Reabra as sessões do VS Code depois de instalar.

## Cobrança por projeto (chave de API)

No menu "⋯" do projeto, "Cobrança" alterna entre a assinatura da conta e uma chave de API. A chave fica no Gerenciador de Credenciais do Windows (`codefuse`, `api:<projeto>`), nunca em arquivo, log ou na tela. O modo fica em `cobranca` no `config/projetos.json`. Só em modo API a sessão recebe `ANTHROPIC_API_KEY`, lida na hora de cada turno. Mude a cobrança com o projeto parado.

## Voz

Segure Ctrl Espaço (ou o microfone ao lado do campo de mensagem) e fale: "no financeiro, roda os testes". A transcrição é local, com o modelo Parakeet em `data/modelos`; na primeira vez o painel oferece "Baixar modelo de voz (~490 MB)". Com o nome do projeto no início, o envio é imediato. Sem o nome, o Haiku decide pelo perfil fixo de `config/voz.json` (`{ "perfilRoteador": "<id>" }`; padrão: o primeiro perfil logado). Na dúvida, o painel pergunta "Para qual projeto?" e a próxima fala responde. Também entende "permitir", "negar", "parar", "status" e "próximo".

Os projetos que precisam de você são falados um por vez, por prioridade; "próximo" (falado ou clicado) passa para o seguinte. Depois de 20 minutos sem uso, ao voltar aparece um resumo do que mudou. O microfone do topo só liga e desliga os avisos falados.

## Assistente de voz

O botão "Modo conversa" na barra superior (ou Ctrl Shift Espaço, inclusive com a janela do app oculta) liga o microfone contínuo. Não precisa apertar nada para falar: o painel percebe quando você começa e termina, transcreve no computador e responde em voz natural em português. Ele sabe de qual projeto você fala, consulta o estado e pode mandar tarefas, aprovar ou negar pedidos e parar projetos quando você pedir.

- Interromper: fale por cima e ele para na hora. Esc ou "Parar de falar" também calam a voz.
- Nova conversa: esquece o histórico. A conversa fica em `data/jarvis.json` e sobrevive a reinícios.
- Sem falar: no campo de mensagem, troque o destino de "Projeto aberto" para "Assistente" e digite.
- Ctrl Espaço continua igual: comandos diretos ("no financeiro, roda os testes") vão pelo roteador rápido; perguntas e o que ele não resolver vão para o assistente, que responde falando.
- Voz e velocidade: em "Preferências", escolha entre seis vozes Piper (padrão Miro), ouça uma amostra e ajuste a velocidade. A troca vale na hora e fica em `config/voz.json` (`voz`, `velocidade`, e opcionalmente `modeloAssistente`).
- Modelos locais: ao ligar o modo conversa pela primeira vez o painel oferece baixar a voz (~21 MB), a detecção de fala (~2 MB) e, se faltar, a transcrição (~490 MB).
- Avisos falados (terminou, erro, pedido de permissão, fila de atenção, resumo ao voltar) usam a mesma voz quando ela está baixada; sem ela, a voz do navegador.

O assistente usa a API do DeepSeek, cobrada à parte, e não gasta o limite das contas Claude. Cadastre a chave em "Preferências" do assistente: ela vai direto para o Gerenciador de Credenciais do Windows e nunca é mostrada, gravada em arquivo ou registrada em log. O assistente não troca nem escolhe conta de projeto.

## Atalhos

| Tecla | Ação |
| --- | --- |
| Ctrl 1–9 | Abre o projeto da posição |
| Ctrl K | Busca projeto |
| Enter | Aprova o primeiro pedido pendente |
| Esc | Nega o pedido em foco |
| Ctrl . | Para o projeto aberto |
| Ctrl Espaço | Segura para falar |
| Ctrl Shift Espaço | Liga e desliga o modo conversa |
| Esc | Cala o assistente enquanto ele fala |

## Cuidados

- Não abra o mesmo projeto no painel e no VS Code ao mesmo tempo: são duas conversas editando os mesmos arquivos.
- Uso pessoal, na sua máquina, com as suas contas.
