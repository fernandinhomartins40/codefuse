# Contexto da conversa — Painel Claude

Registro completo da conversa entre Luiz e o Claude (4 de novembro de 2026) que deu origem a este projeto. Serve para a IA que vai implementar entender não só o que construir, mas por que cada decisão foi tomada e o que foi descartado.

Ordem de leitura recomendada para quem implementa: este arquivo (para o contexto), depois `PRD.md` (o que construir), depois `design/proposta-visual.html` (como deve parecer).

---

## Resumo em 10 linhas

1. Luiz trabalha no Windows com várias janelas do VS Code, cada uma com o plugin do Claude Code, uma por projeto.
2. A dor: abrir janela por janela para ver o estado e pedir para continuar; trocar de conta exige refazer login.
3. A solução: um painel local que roda cada projeto como uma sessão do Claude Agent SDK, sem janela própria, controlado por texto e depois por voz.
4. O login continua sendo o OAuth da assinatura, igual ao plugin. O SDK reaproveita esse login.
5. Várias contas ficam logadas ao mesmo tempo, cada uma numa pasta de perfil (`CLAUDE_CONFIG_DIR`).
6. A troca de conta por projeto é sempre manual. Troca automática quando o limite acaba foi pedida e recusada (motivo abaixo).
7. Quando o limite de uma conta acaba, o projeto pausa e retoma sozinho, na mesma conta, quando o limite renova.
8. Construir do zero em TypeScript; não fazer fork de ferramentas existentes.
9. Interface: duas colunas (lista por estado + projeto aberto), escura por padrão, sóbria, com seção "Precisa de você" no topo.
10. Implementação em fases: núcleo, integração e cobrança, voz, app de bandeja.

---

## Linha do tempo

### 1. A ideia inicial

**Luiz pediu** uma análise do dia a dia dele: VS Code com várias janelas, plugin do Claude Code em cada uma, abrindo aba por aba para ver o que está acontecendo e pedindo por texto ou áudio para a IA continuar. Trabalha com vários projetos ao mesmo tempo, estoura o limite de uso e precisa trocar de conta fazendo login de novo. Queria um "centro de programação": um programa só, gerenciando 5, 6, 7 projetos num painel, conversando por voz (pedindo e recebendo por voz), e gerenciando as contas para já estar logado em todas e "ir mudando de conta quando acabasse os limites". Perguntou o que criaria com o Claude Code, olhando como engenheiro de software.

**Resposta do Claude:**
- Tirar o Claude Code de dentro das janelas do VS Code. Cada projeto vira uma sessão sem interface, controlada por um orquestrador. O VS Code fica só para revisar código.
- Arquitetura proposta (com diagrama): Você → camada de voz (transcrição, fala, roteador) → orquestrador (estado, fila de pedidos, painel) → sessões por projeto (Agent SDK), com um gestor de uso ao lado.
- Peças: sessões com o Agent SDK em git worktree ou pasta própria; hooks `Stop` e `Notification` para avisar o painel; painel com um card por projeto; voz com Whisper ou Deepgram, roteamento com Haiku e TTS; atalho push-to-talk.
- Primeiro alerta: alternar várias contas para contornar o limite provavelmente fere os termos da Anthropic e pode levar a bloqueio. Alternativas: pausar projetos de baixa prioridade perto do limite, usar chave de API paga por uso, ou plano Max.
- Ordem sugerida: orquestrador com 2 projetos, hooks, voz, gestor de uso. Citou Claude Squad, Crystal e o app desktop do Claude Code como coisas a olhar antes.

### 2. "Eu faço login pelo plugin, pelo OAuth"

**Luiz lembrou** que o login dele é OAuth, pelo plugin.

**Resposta do Claude** (com pesquisa na web):
- Isso não muda a arquitetura: o Agent SDK roda o próprio `claude` CLI por baixo e reaproveita o login OAuth já feito. Não precisa de chave de API.
- Cuidado: se existir `ANTHROPIC_API_KEY` no ambiente, ela tem prioridade sobre o OAuth e muda a cobrança para pagamento por token. O orquestrador deve remover essa variável.
- Perfis: cada perfil é uma pasta definida por `CLAUDE_CONFIG_DIR`, com login próprio; todos logados ao mesmo tempo.
- Como o uso é contado: a Anthropic chegou a anunciar que o uso via Agent SDK e `claude -p` sairia dos limites da assinatura e passaria para um crédito mensal separado (a partir de 15/06/2026). Na versão mais recente da página de ajuda, essa mudança foi pausada e o uso pelo SDK continua saindo dos limites normais da assinatura. Por isso o orquestrador deve ter um "modo de cobrança" configurável.
- Restrição: vale para uso pessoal, na máquina do usuário. A Anthropic não permite que terceiros ofereçam login do Claude.ai ou roteiem requisições pelas credenciais Pro/Max em nome de outros usuários. Se virar produto para outras pessoas, precisa de chave de API.
- Fonte: [Use the Claude Agent SDK with your Claude plan](https://support.claude.com/articles/15036540).

### 3. "Consigo fazer login com várias contas premium numa máquina só?"

**Resposta do Claude:** sim, tecnicamente, com uma pasta por conta:

```bash
CLAUDE_CONFIG_DIR=~/.claude-conta1 claude login
CLAUDE_CONFIG_DIR=~/.claude-conta2 claude login
CLAUDE_CONFIG_DIR=~/.claude-conta2 claude
```

- No macOS as credenciais vão para o Keychain; conferir se um login não sobrescreve o outro.
- O plugin do VS Code usa a pasta padrão; para outro perfil, abrir o VS Code com a variável definida.
- Reforço do alerta: várias contas com propósitos diferentes (pessoal, empresa, cliente) é tranquilo; usá-las em rodízio só para continuar quando o limite acaba pode violar os termos e levar ao bloqueio.

### 4. "A estrutura precisa trocar de conta automaticamente conforme acabam os limites" + "precisa rodar no Windows"

**Luiz pediu** troca automática de conta quando o limite acaba e volta quando o limite retorna, além da estrutura completa: se vai usar fork, o que implementar, e que rode no Windows.

**Resposta do Claude:**
- **Recusou a troca automática de conta.** Rodar contas em rodízio para contornar o limite é o que os termos proíbem; um sistema que faz isso de forma automática e sistemática é o caminho mais rápido para bloquear todas as contas.
- **Aceitou a outra metade:** detectar o limite, pausar, avisar por voz e retomar sozinho quando o limite volta, na mesma conta. Cada projeto com uma conta fixa escolhida pelo usuário.
- **Fork ou do zero:** do zero. Claude Squad depende de tmux (não roda nativo no Windows); outras foram pensadas primeiro para Mac. O núcleo é pequeno porque o SDK faz o trabalho pesado.
- **Stack para Windows:** Claude Code nativo no Windows (com Git for Windows), sem WSL; Electron + Node + TypeScript (depois); React para o painel; SQLite para estado (depois simplificado para JSON na fase 1).
- **Módulos:** gerenciador de sessões (`projects.json`, `CLAUDE_CONFIG_DIR` por perfil, ID de sessão para retomar, remoção de `ANTHROPIC_API_KEY`); receptor de hooks; monitor de limite; painel; voz; fila de atenção.
- **Fases:** 1 sessões + painel; 2 hooks, notificações e monitor de limite; 3 voz e fila de atenção; 4 modo de cobrança com chave de API.

### 5. "Implemente para conectar com várias contas e usar a que tem limite"

**Luiz insistiu** de outra forma: conectar várias contas e usar a que ainda tem limite; perguntou se, quando acabar, para tudo.

**Resposta do Claude:**
- Manteve a recusa: escolher automaticamente a conta que ainda tem limite é o mesmo rodízio com outro nome. O risco é perder as assinaturas inteiras.
- Explicou que não para tudo. Três saídas legítimas: pausa inteligente com prioridade e retomada automática; continuar na mesma conta pagando o excedente com créditos de uso extra (preço de API); chave de API em projetos específicos. E, se o limite acaba sempre, avaliar um plano Max 20x.

### 6. "Implemente para que eu possa trocar de forma manual, mas com todas logadas"

**Luiz aceitou** a troca manual, com todas as contas logadas ao mesmo tempo.

**O Claude implementou e testou um protótipo da fase 1** (está em `prototipo-referencia/`):
- Servidor Node/TypeScript com Express e WebSocket na porta 4777, só em `127.0.0.1`.
- `config/perfis.json` e `config/projetos.json`; `data/estado.json` com o ID da conversa de cada projeto.
- Classe `Sessao` com fila, permissões via `canUseTool`, leitura de `rate_limit_event`, pausa e retomada na mesma conta, troca manual de perfil copiando o histórico `<perfil>/projects/<pasta>/<sessionId>.jsonl` para o novo perfil.
- Ambiente por sessão: cópia de `process.env`, remoção de `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` e `CLAUDE_CODE_OAUTH_TOKEN`, definição de `CLAUDE_CONFIG_DIR`. Descoberta importante: a opção `env` do SDK **substitui** o ambiente inteiro, não mescla.
- Scripts PowerShell: `login-perfis.ps1` (`claude auth login` por perfil, `-Status`, `-Perfil`) e `vscode-com-perfil.ps1`.
- Painel HTML simples com cards, seletor de conta, aprovação de permissões e aviso falado.
- Teste real feito: uma sessão foi criada e respondeu, o ID foi salvo, e a troca de perfil copiou o histórico corretamente.
- Detalhes do SDK confirmados nos tipos (`sdk.d.ts`, versão 0.3.318): `query({ prompt, options })`; opções `cwd`, `resume`, `env`, `permissionMode` (`default`, `acceptEdits`, `bypassPermissions`, `plan`, `dontAsk`, `auto`), `canUseTool`, `settingSources`, `pathToClaudeCodeExecutable`, `abortController`; evento `rate_limit_event` com `rate_limit_info.status` (`allowed`, `allowed_warning`, `rejected`), `resetsAt`, `rateLimitType`, `utilization`; mensagem `result` com `subtype`, `is_error`, `result`.

### 7. "Eu não quero que você implemente, quero o projeto, um PRD e um prompt"

**Luiz pediu** só o PRD e um prompt para implementar ele mesmo no Claude Code e no VS Code.

**O Claude criou o PRD** (documento no Claude Docs e depois `PRD.md` para baixar), com: visão geral; objetivos e não objetivos (troca automática explicitamente fora); cenários de uso; requisitos RF-01 a RF-20 por fase; requisitos não funcionais; arquitetura e stack com diagrama; estrutura de pastas e API local; fases com critérios de aceite em checklist; riscos e questões em aberto; e o prompt.

### 8. "O que faremos de fork? Quero interface limpa e organizada"

**Resposta do Claude:**
- Sem fork. Claude Squad depende de tmux; Crystal é um app Electron grande com arquitetura própria; Opcode é Rust/Tauri, uma segunda linguagem. Em todos, muito código herdado que não serve e luta para encaixar perfis e voz. Aproveitar só ideias de tela.
- Propôs trocar a grade de cards por **duas colunas** (como app de e-mail), com mockup: lista ordenada por urgência, uma cor por estado, só um projeto aberto, detalhe escondido até pedir, contas discretas no topo, atalhos de teclado.
- Sugeriu trocar o painel de HTML puro para **React + Vite + Tailwind + shadcn/ui**.

### 9. "Queria uma interface disruptiva"

**O Claude propôs um "modo cockpit"**: uma decisão por vez no centro (fila única de pendências), projetos como faixas de pulso no topo, voz como controle principal, briefing ao voltar, conversa completa um nível abaixo. Alertou que interface muito diferente cansa no controle fino e sugeriu manter as duas colunas como segundo modo.

### 10. "Concordo com o seu alerta e essa proposta está muito estranha"

**Decisão:** voltar para as duas colunas, familiar, com a diferença nos detalhes:
- seção "Precisa de você" fixa no topo da lista (a única parte do cockpit que ficou), com Enter aprovando o primeiro pedido;
- voz embutida, não central: microfone no campo e atalho global, aviso falado e resumo ao voltar, desligável;
- visual com personalidade mas sóbrio: escuro por padrão, tipografia forte nos nomes, linhas em vez de cards, uma cor por estado.

### 11. "Crie uma proposta de design completa com visual"

**O Claude criou** a proposta como página clicável (`design/proposta-visual.html`): tela principal funcionando com dados de exemplo (trocar projeto, aprovar/negar, trocar conta com confirmação, microfone), cinco estados, momentos-chave (permissão, limite, troca de conta, resumo ao voltar), cores, tipografia, atalhos e regras de design.

### 12. "Crie com o Claude Design"

**O Claude recriou** a proposta num canvas do Claude Design com três pranchas: tela principal interativa, estados e momentos-chave, sistema visual. As fontes estão em `design/claude-design-canvas/` (formato `.dc.html`, só funciona dentro do canvas; serve como referência de marcação e valores).

### 13. Este pacote

**Luiz pediu** tudo num zip, um prompt para o Claude Code no VS Code e o conteúdo completo da conversa em `.md` para dar contexto à IA que vai implementar. É este pacote.

---

## Decisões finais

| Tema | Decisão |
| --- | --- |
| Motor | Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`), uma sessão por projeto |
| Login | OAuth da assinatura, reaproveitado pelo SDK; sem chave de API por padrão |
| Contas | Uma pasta `CLAUDE_CONFIG_DIR` por conta, todas logadas ao mesmo tempo |
| Troca de conta | Somente manual, por projeto, com o projeto parado, com confirmação |
| Limite | Pausa e retoma na mesma conta após `resetsAt`; alternativas pagas são escolha do usuário |
| Plataforma | Windows 10/11 nativo, sem WSL e sem tmux |
| Fork | Não; construir do zero, olhar outras ferramentas só como referência de tela |
| Servidor | Node + TypeScript + Express + `ws`, porta 4777, só `127.0.0.1` |
| Painel | React + Vite + TypeScript + Tailwind + shadcn/ui |
| Interface | Duas colunas, lista por estado, "Precisa de você" no topo, escuro por padrão |
| Voz | Embutida e desligável; avisos falados na fase 1, comandos por voz na fase 3 |
| Estado | JSON em `config/` e `data/` na fase 1 |

## O que foi pedido e recusado (não implementar)

- Trocar de conta automaticamente quando o limite acaba.
- Escolher automaticamente a conta que ainda tem limite.
- Qualquer lógica que use o limite restante para decidir qual conta usar.

Motivo: usar várias contas em rodízio para contornar os limites de uso pode violar os termos da Anthropic e levar ao bloqueio de todas as contas envolvidas. A IA que implementar deve manter essa regra mesmo que alguém peça para "só adicionar uma opção".

## Questões em aberto

- `utilization` vem de 0 a 1 ou de 0 a 100? Tratar os dois.
- `resetsAt` vem em segundos ou milissegundos? Tratar os dois.
- Transcrição na fase 3: local (faster-whisper) ou nuvem (Deepgram)?
- As regras de cobrança do Agent SDK podem mudar; conferir a página de ajuda antes de cada fase.
