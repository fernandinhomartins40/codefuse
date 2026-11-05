# PRD — codefuse (antes chamado Painel Claude)

4 de novembro de 2026 · Luiz · versão 2 (inclui o design aprovado)

Leia junto: `CONTEXTO-CONVERSA.md` (histórico completo das decisões) e `design/proposta-visual.html` (referência visual clicável).

## Visão geral

O Painel Claude é um app local para Windows que concentra 5 a 7 projetos do Claude Code num único painel, controlado por texto e, depois, por voz.

**Problema hoje.** Cada projeto vive numa janela do VS Code com o plugin do Claude Code. Para saber o que está acontecendo, é preciso abrir janela por janela, ler o estado e pedir para continuar, um projeto de cada vez. Quem tem mais de uma conta (pessoal, empresa, cliente) ainda precisa refazer login no plugin para trocar.

**Solução.** Cada projeto roda como uma sessão do Claude Agent SDK (o mesmo motor do Claude Code), sem janela própria. Um servidor local orquestra as sessões e mostra um card por projeto. Cada conta fica num perfil separado, todas logadas ao mesmo tempo, e o usuário escolhe manualmente qual conta cada projeto usa. O VS Code continua sendo usado para revisar código, não para conversar com o agente.

## Objetivos e não objetivos

**Objetivos**

- Ver o estado de todos os projetos numa tela só, sem abrir janelas do VS Code.
- Mandar mensagens, aprovar comandos e retomar conversas de qualquer projeto pelo painel.
- Ser avisado (som, voz e notificação do Windows) quando um projeto termina, dá erro ou pede permissão.
- Manter várias contas logadas ao mesmo tempo, cada uma num perfil, com troca manual por projeto sem refazer login.
- Pausar um projeto quando o limite da conta dele acaba e retomá-lo sozinho, na mesma conta, quando o limite renova.
- Controlar tudo por voz (fase 3).

**Não objetivos**

- Trocar de conta automaticamente quando o limite acaba, ou escolher sozinho a conta que ainda tem limite. Esse rodízio contorna os limites de uso, pode violar os termos da Anthropic e levar ao bloqueio das contas. A troca de conta é sempre uma ação manual do usuário.
- Substituir o VS Code como editor.
- Ser usado por outras pessoas com o login do dono. Uso multiusuário exige chave de API.
- Rodar na nuvem. Tudo roda na máquina do usuário.

## Usuário e cenários de uso

Um único usuário: desenvolvedor no Windows, com assinatura(s) do Claude, tocando vários projetos em paralelo e acostumado a conversar com a IA por áudio.

1. **Início do dia.** Abre o painel com dois cliques. Vê os 6 projetos com o último resumo de cada um e manda "continua" nos que estavam no meio de uma tarefa.
2. **Trabalho em paralelo.** Enquanto revisa código no VS Code, ouve "Loja terminou" e "Financeiro pede permissão para rodar npm test". Aprova pelo card sem trocar de janela.
3. **Conta por finalidade.** O projeto de um cliente usa a conta da empresa; os pessoais usam a conta pessoal. Ao mudar um projeto de dono, troca a conta no seletor do card e a conversa continua.
4. **Limite atingido.** A conta pessoal chega ao limite. Os projetos dela ficam "Pausado até 18:10" e voltam sozinhos nesse horário. Se quiser seguir antes, ativa créditos extras na própria conta ou usa uma chave de API naquele projeto.
5. **Voz (fase 3).** Segura um atalho e diz "no financeiro, roda os testes e me avisa". O painel entende o projeto e envia a instrução.

## Requisitos funcionais

Cada requisito tem um código para ser citado nos commits e no prompt de implementação.

| Código | Módulo | Requisito | Fase |
| --- | --- | --- | --- |
| RF-01 | Configuração | Ler projetos de `config/projetos.json` (id, nome, pasta, perfil, prioridade) e perfis de `config/perfis.json` (id, nome, pasta), expandindo `%USERPROFILE%` e `~` | 1 |
| RF-02 | Perfis | Cada perfil é uma pasta usada como `CLAUDE_CONFIG_DIR`, com seu próprio login OAuth; todos ficam logados ao mesmo tempo | 1 |
| RF-03 | Perfis | Script PowerShell que faz `claude auth login` em cada perfil sem login e mostra o status de todos | 1 |
| RF-04 | Perfis | Mostrar no painel se cada perfil está logado (existência de `.credentials.json` na pasta) | 1 |
| RF-05 | Sessões | Uma sessão do Agent SDK por projeto, com `cwd` = pasta do projeto e `resume` = ID salvo da conversa | 1 |
| RF-06 | Sessões | Remover `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` e `CLAUDE_CODE_OAUTH_TOKEN` do ambiente de cada sessão, para a cobrança ficar na assinatura | 1 |
| RF-07 | Sessões | Fila de mensagens por projeto; mensagens enviadas durante um turno entram na fila | 1 |
| RF-08 | Sessões | Salvar o ID da conversa de cada projeto em `data/estado.json` e retomá-la após reiniciar o painel | 1 |
| RF-09 | Permissões | Edições de arquivo aceitas automaticamente (`acceptEdits`); demais ferramentas pedem aprovação no card via `canUseTool` | 1 |
| RF-10 | Troca de conta | Seletor manual de conta por card, habilitado só com o projeto parado; ao trocar, copiar o histórico `<perfil>/projects/<pasta>/<sessionId>.jsonl` para o novo perfil e salvar a escolha em `projetos.json` | 1 |
| RF-11 | Limite | Ler `rate_limit_event` do SDK: mostrar uso em %; em `rejected`, marcar "Pausado até HH:MM" com base em `resetsAt` | 1 |
| RF-12 | Limite | Agendar retomada automática na mesma conta 1 minuto após `resetsAt`, enviando "Continue de onde parou" | 1 |
| RF-13 | Painel | Layout de duas colunas descrito na seção Interface: lista de projetos agrupada por estado à esquerda, projeto aberto à direita com cabeçalho (nome, pasta, conta, Parar), conversa, pedidos de permissão inline e campo de mensagem; botão Nova conversa no menu do projeto | 1 |
| RF-14 | Avisos | Falar em pt-BR e notificar o Windows quando um projeto termina, dá erro ou pede permissão; opção para desligar a voz | 1 |
| RF-15 | Hooks | Receber os hooks `Stop` e `Notification` de sessões abertas fora do painel (VS Code) via POST em `localhost` | 2 |
| RF-16 | Cobrança | Modo por projeto: assinatura ou chave de API (guardada no Gerenciador de Credenciais do Windows) | 2 |
| RF-17 | Prioridade | Com uso da conta acima de 80%, segurar a fila dos projetos de prioridade menor e avisar | 2 |
| RF-18 | Voz | Atalho global push-to-talk, transcrição em pt-BR e roteamento do comando para o projeto certo | 3 |
| RF-19 | Voz | Fila de atenção falada: lê um projeto pendente por vez, por prioridade | 3 |
| RF-20 | App | Ícone na bandeja, iniciar com o Windows, janela própria (Electron) | 4 |

## Requisitos não funcionais

- **Windows nativo.** Windows 10/11, Node.js 20+, Claude Code e Git for Windows instalados. Sem WSL e sem tmux. Caminhos com `\`, scripts em PowerShell e `.cmd`.
- **Segurança.** O servidor escuta só em `127.0.0.1`. Nenhuma credencial é lida, copiada ou registrada em log pelo painel; o login fica nas pastas dos perfis, gerido pelo próprio Claude Code. Chaves de API (fase 2) vão para o Gerenciador de Credenciais do Windows, nunca para arquivos do projeto.
- **Conformidade.** Uso pessoal, na máquina do usuário, com contas dele. Troca de conta somente manual. Nenhum mecanismo que escolha conta com base em limite restante.
- **Desempenho.** Painel atualiza em menos de 1 segundo após cada evento (WebSocket). Suporta pelo menos 8 projetos simultâneos.
- **Resiliência.** Reiniciar o painel não perde conversas. Erro em um projeto não afeta os outros. O navegador reconecta sozinho ao servidor.
- **Simplicidade.** Uma linguagem só (TypeScript) no servidor e no painel. Sem banco de dados na fase 1; JSON basta. Instalação com `npm install` e execução com dois cliques (`iniciar.cmd` faz o build do painel se necessário).

## Arquitetura e stack

Um servidor Node local é o centro: ele cria uma sessão do Agent SDK por projeto, cada uma com o perfil de conta escolhido, e envia o estado ao painel por WebSocket.

```mermaid
flowchart TD
  P["Painel no navegador<br/>cards, permissões, avisos por voz"]
  S["Servidor local (Node + Agent SDK)<br/>fila, permissões, pausa e retomada por limite"]
  C["config/ e data/<br/>projetos, perfis, IDs"]
  S1["Sessão: Loja<br/>cwd = pasta do projeto"]
  S2["Sessão: Financeiro<br/>cwd = pasta do projeto"]
  S3["Sessão: projeto N<br/>cwd = pasta do projeto"]
  PF1["Perfil Pessoal<br/>CLAUDE_CONFIG_DIR + OAuth"]
  PF2["Perfil Empresa<br/>CLAUDE_CONFIG_DIR + OAuth"]
  PF3["Perfil Pessoal<br/>CLAUDE_CONFIG_DIR + OAuth"]
  P <-->|HTTP + WebSocket| S
  S --> C
  S --> S1 --> PF1
  S --> S2 --> PF2
  S --> S3 --> PF3
```

O navegador só conversa com o servidor; cada sessão usa a pasta do seu perfil, e dois projetos podem compartilhar a mesma conta. A conta de cada sessão é escolhida manualmente no card; todos os perfis ficam logados ao mesmo tempo.

| Camada | Escolha | Por quê |
| --- | --- | --- |
| Linguagem | TypeScript (Node.js 20+) | O Agent SDK é Node; uma linguagem só no projeto inteiro |
| Motor | `@anthropic-ai/claude-agent-sdk` | Mesmo motor do Claude Code; reaproveita o login OAuth do perfil via `CLAUDE_CONFIG_DIR` |
| Servidor | Express + `ws` | HTTP para comandos, WebSocket para estado em tempo real |
| Painel | React 18 + Vite + TypeScript + Tailwind CSS + componentes shadcn/ui, na pasta `web/`; o servidor serve o build | Componentes limpos e consistentes para chegar no acabamento do design |
| Estado | Arquivos JSON em `config/` e `data/` | Suficiente para um usuário |
| Voz (fase 3) | faster-whisper local ou Deepgram; Haiku para rotear; edge-tts ou voz do Windows | Funciona em pt-BR e no Windows |
| App (fase 4) | Electron | Bandeja, atalho global e notificações nativas |

**Decisão: construir do zero, sem fork.** Ferramentas conhecidas do gênero (Claude Squad, Crystal, Opcode) dependem de tmux ou foram pensadas primeiro para macOS. O núcleo aqui é pequeno porque o SDK faz o trabalho pesado; vale olhar essas ferramentas só como referência de interface.

## Interface

A interface aprovada é familiar e sóbria: duas colunas, como um app de e-mail. A referência visual clicável está em `design/proposta-visual.html` (abra no navegador). As pranchas do Claude Design estão em `design/claude-design-canvas/` só como referência de marcação; elas não rodam fora do canvas.

**Decisões que foram descartadas:** uma grade com um card e um chat por projeto (poluída demais) e um "modo cockpit" com uma decisão por vez no centro e voz como controle principal (diferente demais e cansativo para controle fino). Da segunda ideia ficou só a seção "Precisa de você" no topo da lista.

### Layout

- **Barra superior:** marca "Painel", busca (Ctrl K), um indicador por conta com nome, barra de uso e porcentagem (a barra fica âmbar acima de 80%), botão de microfone.
- **Coluna esquerda (lista, 300–360 px):** projetos agrupados e ordenados por estado: "Precisa de você" (permissão e erro), "Em andamento", "Concluídos e pausados". Cada linha: ponto de estado, nome em negrito, uma linha de resumo (âmbar para pedido, vermelho para erro) e o tempo à direita em mono. Linha selecionada: fundo levemente elevado e borda esquerda clara de 2 px. Linhas, não cards.
- **Coluna direita (projeto aberto):** cabeçalho com nome (22 px, 600), caminho da pasta em mono, seletor de conta e botão Parar quando está trabalhando. Conversa: mensagens do usuário à direita em balão discreto, respostas do agente em texto corrido, mensagens de sistema em mono cinza, ferramentas usadas recolhidas numa linha "N ferramentas usadas" que abre ao clicar. Pedido de permissão inline com borda âmbar, comando completo em mono e botões Permitir (sólido) e Negar (contorno). Em erro: Pedir para corrigir e Ver log completo. Rodapé: campo de mensagem, microfone e Enviar.
- **Faixa de voz:** quando o microfone está ativo, uma faixa acima do campo mostra a onda e a transcrição ao vivo.
- **Celular ou janela estreita:** a lista empilha acima do projeto aberto.

### Estados (uma cor cada)

| Estado | Cor (escuro) | Comportamento |
| --- | --- | --- |
| Precisa de você | `#F2B04B` | Topo da lista, aviso falado, Enter aprova o primeiro |
| Erro | `#F07A72` | Sobe junto com os pedidos, mostra a última linha do erro |
| Trabalhando | `#8EA2FF` | Ponto pulsando devagar (respeitar prefers-reduced-motion), sem som |
| Pronto | `#5FCB8F` | Mostra há quanto tempo, aviso falado curto |
| Pausado | contorno `#7D8490` | Fim da lista, mostra a hora da retomada na mesma conta |

### Momentos-chave

- **Permissão:** dentro da conversa e na seção "Precisa de você"; botões Permitir, Negar e Sempre neste projeto.
- **Limite atingido:** o projeto fica "Pausado", com a hora da retomada automática; texto explica que para seguir antes dá para ativar créditos extras na conta ou usar chave de API.
- **Troca de conta:** só manual, no cabeçalho do projeto aberto, só com o projeto parado, com confirmação curta "Trocar X para a conta Y? A conversa continua de onde parou."
- **Resumo ao voltar:** após 20 minutos sem uso, mostra e fala duas frases com o que mudou.

### Sistema visual

- **Tema:** escuro por padrão, tema claro com as mesmas funções.
- **Cores (escuro):** fundo `#0E1013`, painel `#15181D`, elevado `#1B1F25`, linha `#262B33`, linha forte `#353B45`, texto `#E8EAED`, texto secundário `#A3A9B3`, texto terciário `#6E7581`, destaque `#8EA2FF`.
- **Cores (claro):** fundo `#F5F6F8`, painel `#FFFFFF`, elevado `#F0F2F5`, linha `#E3E6EB`, texto `#15181D`, secundário `#555C68`, destaque `#3F55D9`, precisa `#9A5B00`, pronto `#1E7A47`, erro `#B3352D`.
- **Tipografia:** Geist (400, 500, 600) para a interface e Geist Mono para comandos, caminhos, horários e porcentagens. Escala: 24/600 título do projeto, 14/600 nome na lista, 14.5/400 conversa, 12.5 secundário, 11 mono para rótulos em caixa alta com espaçamento 0.06em.
- **Forma:** raio 8–10 px em controles, 12 px em blocos; bordas de 1 px; sem sombras e sem gradientes.
- **Regras:** linhas em vez de cards; detalhe sob demanda; só um botão sólido por vez (a ação principal); a voz ajuda mas tudo também funciona por teclado e clique.

### Atalhos

| Tecla | Ação |
| --- | --- |
| Ctrl 1–9 | Abre o projeto da posição |
| Ctrl K | Busca projeto ou comando |
| Enter | Aprova o primeiro pedido pendente |
| Esc | Nega o pedido em foco |
| Ctrl Espaço | Segura para falar (fase 3) |
| Ctrl . | Para o projeto aberto |

## Estrutura de pastas e configuração

```
codefuse/  (raiz do repositório)
  config/
    perfis.json        contas: uma pasta CLAUDE_CONFIG_DIR por conta
    projetos.json      projetos: pasta, conta e prioridade de cada um
  src/
    config.ts          leitura e gravação dos JSON, expansão de caminhos
    perfis.ts          ambiente por perfil, status de login, cópia de histórico
    sessoes.ts         classe Sessao: fila, permissões, limite, retomada
    servidor.ts        Express + WebSocket na porta 4777
  web/                 painel (React + Vite + Tailwind + shadcn/ui)
    src/
      App.tsx          layout de duas colunas
      components/      ListaProjetos, ProjetoAberto, PedidoPermissao, BarraSuperior...
      lib/socket.ts    conexão WebSocket com reconexão
    index.html
  scripts/
    login-perfis.ps1   login OAuth em cada perfil, -Status, -Perfil
    vscode-com-perfil.ps1  abre o VS Code com um perfil
  data/estado.json     ID da conversa por projeto (gerado)
  iniciar.cmd          instala dependências, sobe o servidor e abre o navegador
  CLAUDE.md            regras do projeto para o Claude Code
  docs/
    PRD.md             este documento
    CONTEXTO-CONVERSA.md, PROMPT-CLAUDE-CODE.md
    design/            proposta-visual.html (referência) e pranchas do Claude Design
    referencia/prototipo/  protótipo da fase 1, só referência de lógica
```

Exemplo de `config/perfis.json`:

```json
[
  { "id": "pessoal", "nome": "Pessoal", "pasta": "%USERPROFILE%\\.claude-pessoal" },
  { "id": "empresa", "nome": "Empresa", "pasta": "%USERPROFILE%\\.claude-empresa" }
]
```

Exemplo de `config/projetos.json`:

```json
[
  { "id": "loja", "nome": "Loja virtual", "pasta": "C:\\dev\\loja", "perfil": "pessoal", "prioridade": 1 }
]
```

API local do servidor:

| Método | Rota | Ação |
| --- | --- | --- |
| GET | `/api/estado` | Perfis (com status de login) e projetos |
| POST | `/api/projetos/:id/mensagem` | Envia `{ texto }` para a fila do projeto |
| POST | `/api/projetos/:id/permissao/:pid` | Responde `{ permitir }` a um pedido |
| POST | `/api/projetos/:id/parar` | Interrompe o turno e limpa a fila |
| POST | `/api/projetos/:id/perfil` | Troca manual de conta `{ perfil }` |
| POST | `/api/projetos/:id/nova-conversa` | Esquece o ID da conversa |
| WS | `/ws` | Eventos `estado`, `projeto`, `atencao` |

## Fases e critérios de aceite

Cada fase só começa quando todos os critérios da anterior estão marcados.

**Fase 1 — Núcleo (RF-01 a RF-14)**

- [ ] `login-perfis.ps1` loga 2 contas em perfis diferentes e `-Status` mostra as duas logadas ao mesmo tempo
- [ ] O painel abre com `iniciar.cmd` e segue o layout da seção Interface: lista agrupada por estado à esquerda e projeto aberto à direita, em tema escuro e claro
- [ ] Uma mensagem enviada pelo card recebe resposta e aparece na conversa do card
- [ ] Fechar e reabrir o painel mantém a conversa (a próxima mensagem lembra do contexto)
- [ ] Um comando Bash pedido pelo agente aparece no card com Permitir e Negar, e a escolha é respeitada
- [ ] Trocar a conta com o projeto parado mantém a conversa; com o projeto rodando, o seletor fica bloqueado
- [ ] Com `ANTHROPIC_API_KEY` definida no sistema, a sessão continua usando a assinatura
- [ ] Um limite atingido (simulado com um evento falso em teste) deixa o card "Pausado até HH:MM" e agenda a retomada na mesma conta
- [ ] Avisos falados em pt-BR ao terminar, errar ou pedir permissão; o checkbox desliga a voz
- [ ] Pasta de projeto inexistente gera mensagem clara no card, sem derrubar o servidor

**Fase 2 — Integração e cobrança (RF-15 a RF-17)**

- [ ] Uma sessão aberta no VS Code avisa o painel ao terminar, via hook
- [ ] Um projeto configurado para chave de API roda pela API, e a chave fica no Gerenciador de Credenciais
- [ ] Acima de 80% de uso, projetos de prioridade menor ficam em espera e o painel avisa

**Fase 3 — Voz (RF-18 e RF-19)**

- [ ] Segurar o atalho e falar "no financeiro, roda os testes" envia o texto certo ao projeto certo em até 3 segundos
- [ ] Comando ambíguo gera uma pergunta falada em vez de um palpite
- [ ] Com 3 projetos pendentes, a fila de atenção lê um por vez, por prioridade

**Fase 4 — App (RF-20)**

- [ ] Instalador do Windows, ícone na bandeja e opção de iniciar com o Windows

## Riscos e questões em aberto

| Risco | Impacto | Mitigação |
| --- | --- | --- |
| Regras de cobrança do Agent SDK mudarem (em 2026 a Anthropic anunciou e depois pausou mover o uso do SDK para um crédito separado) | Uso pelo painel passa a ser cobrado de outro jeito | Modo de cobrança configurável por projeto (RF-16); checar a [página de ajuda](https://support.claude.com/articles/15036540) antes de cada fase |
| Uso das contas em rodízio para contornar limite | Bloqueio de todas as contas envolvidas | Troca só manual; nenhuma lógica que escolha conta por limite restante |
| Formato do histórico em `<perfil>/projects/` mudar em versões novas do Claude Code | Troca de conta perde a conversa | Se a cópia falhar, avisar no card e iniciar conversa nova |
| Login de um perfil sobrescrever outro | Conta errada num projeto | `login-perfis.ps1 -Status` após cada login; janela anônima no navegador |
| Mesmo projeto aberto no painel e no VS Code | Duas conversas editando os mesmos arquivos | Aviso no README; na fase 2, o hook mostra no card que há uma sessão externa |
| Muitas sessões simultâneas pesarem na máquina | Lentidão | Limite configurável de sessões ativas ao mesmo tempo (padrão 6) |

**Questões em aberto**

- O campo `utilization` do `rate_limit_event` vem de 0 a 1 ou de 0 a 100? Tratar os dois casos até confirmar.
- `resetsAt` vem em segundos ou milissegundos? Tratar os dois casos até confirmar.
- Na fase 3, transcrição local (faster-whisper, sem custo, exige GPU para ser rápida) ou na nuvem (Deepgram, pago, mais rápida)?

## Prompt para implementar no Claude Code

O prompt está em `PROMPT-CLAUDE-CODE.md`, nesta mesma pasta `docs/`.
