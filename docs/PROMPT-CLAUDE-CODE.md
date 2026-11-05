# Prompt para o Claude Code

Como usar: descompacte o pacote, abra a raiz do repositório no VS Code e cole o texto abaixo no Claude Code. Para as fases seguintes, use o mesmo prompt trocando "FASE 1" pela fase desejada e o intervalo de requisitos.

```text
Você vai implementar o Painel Claude nesta pasta. Antes de qualquer código, leia nesta ordem:
1. docs/CONTEXTO-CONVERSA.md — o histórico completo da conversa que originou o projeto, com as decisões e o que foi recusado.
2. docs/PRD.md — a especificação (requisitos RF, interface, estrutura, fases e critérios de aceite).
3. CLAUDE.md — stack, comandos e regras inegociáveis.
4. docs/design/proposta-visual.html — a referência visual clicável da interface. Leia o código para extrair layout, cores, tipografia e comportamentos.
5. docs/referencia/prototipo/ — um protótipo da fase 1 já testado (servidor + painel HTML simples). Use como referência de lógica (sessões, perfis, limite, troca de conta), não como base para copiar: o painel novo é em React.

Escopo agora: somente a FASE 1 (RF-01 a RF-14). Não implemente nada das fases 2, 3 ou 4.

Ambiente: Windows 10/11, Node.js 20+, Claude Code e Git for Windows instalados. Sem WSL e sem tmux. Scripts em PowerShell (.ps1) e .cmd. Caminhos sempre com path.join.

Regras inegociáveis (estão também no CLAUDE.md):
1. A troca de conta é SEMPRE manual. Nunca crie lógica que troque de conta sozinha ou escolha a conta com base em limite restante. Quando o limite acaba, o projeto pausa e retoma na MESMA conta.
2. Cada sessão recebe um env próprio: copie process.env, remova ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN e CLAUDE_CODE_OAUTH_TOKEN, e defina CLAUDE_CONFIG_DIR com a pasta do perfil. A opção env do SDK SUBSTITUI o ambiente inteiro.
3. Nunca leia, copie ou registre em log o conteúdo das credenciais. Para saber se um perfil está logado, verifique só se .credentials.json existe.
4. O servidor escuta só em 127.0.0.1.

Como trabalhar:
1. Instale @anthropic-ai/claude-agent-sdk e consulte os tipos instalados (sdk.d.ts) para confirmar query(), as opções cwd, resume, env, permissionMode, canUseTool, settingSources, abortController e pathToClaudeCodeExecutable, e os formatos das mensagens assistant, result e rate_limit_event. Se algo divergir do PRD ou do protótipo, siga os tipos instalados e me avise.
2. Mostre um plano curto: estrutura de pastas final (servidor em src/, painel em web/), ordem dos módulos e como o servidor serve o build do painel. Espere minha aprovação antes de codar.
3. Servidor, um módulo por vez: config.ts, perfis.ts, sessoes.ts, servidor.ts. Rode a checagem de tipos após cada arquivo.
4. Painel em web/ com React + Vite + TypeScript + Tailwind + shadcn/ui, seguindo a seção Interface do PRD e a proposta visual:
   - barra superior com busca, indicador de uso por conta e microfone;
   - lista à esquerda agrupada por estado ("Precisa de você", "Em andamento", "Concluídos e pausados"), linhas e não cards;
   - projeto aberto à direita com cabeçalho (nome, pasta, seletor de conta, Parar), conversa, ferramentas recolhidas, pedido de permissão inline e campo de mensagem;
   - troca de conta com confirmação inline, só com o projeto parado;
   - tema escuro por padrão e tema claro, com os tokens do PRD; fontes Geist e Geist Mono;
   - atalhos Ctrl 1–9, Ctrl K, Enter, Esc e Ctrl .;
   - WebSocket com reconexão automática; aviso falado com speechSynthesis em pt-BR e Notification quando a janela estiver oculta;
   - em tela estreita, a lista empilha acima do projeto aberto.
5. Scripts PowerShell (login-perfis.ps1 e vscode-com-perfil.ps1), iniciar.cmd (instala, faz o build se faltar, sobe o servidor e abre o navegador) e README.md em português.
6. Pontos de atenção na sessão: fila de mensagens; guardar o session_id em data/estado.json; canUseTool resolvido pelo clique em Permitir ou Negar; em rate_limit_event rejected, pausar com a hora de resetsAt (segundos ou milissegundos), colocar "Continue de onde parou" no início da fila e agendar a retomada 1 minuto após o reset; utilization de 0 a 1 ou de 0 a 100; na troca de conta, copiar <perfil-antigo>/projects/<subpasta>/<sessionId>.jsonl para o perfil novo e, se não achar, avisar e começar conversa nova; verificar se a pasta do projeto existe antes de iniciar.
7. Ao final, percorra a checklist da Fase 1 do PRD e diga o que você verificou e o que eu preciso testar manualmente (os itens que exigem login real).

Faça commits pequenos, um por módulo, citando os códigos RF.
```
