# Fuseco (nome interno: codefuse)

Painel local para Windows que controla vários projetos do Claude Code ao mesmo tempo. Especificação em `docs/PRD.md`; contexto e decisões em `docs/CONTEXTO-CONVERSA.md`; referência visual em `docs/design/proposta-visual.html`.

## Stack

- Servidor: Node.js 20+, TypeScript, Express, `ws`, `@anthropic-ai/claude-agent-sdk`
- Painel: React 18 + Vite + TypeScript + Tailwind CSS + shadcn/ui, em `web/`
- Estado: JSON em `config/` e `data/`
- Ambiente: Windows 10/11 nativo, PowerShell e `.cmd`; sem WSL e sem tmux

## Comandos

- `npm install` — instala dependências do servidor e do painel
- `npm run dev` — servidor e painel em modo desenvolvimento
- `npm run build` — build do painel
- `npm start` — sobe o servidor servindo o build em http://localhost:4777
- `npm run check` — checagem de tipos
- `npm run app` — app do Windows (Electron) com o código local
- `npm run dist` — instalador do Windows em `release/`

## Regras inegociáveis

1. A troca de conta é SEMPRE manual, pelo seletor do projeto aberto ou pelo cartão do Fuseco, com o toque ou a palavra do dono. Projeto novo usa a conta padrão de cada IA (marcada em Contas), nunca escolhida pelo uso. Nunca criar lógica que troque de conta sozinha ou escolha a conta com base no limite restante. Quando o limite acaba, o projeto pausa e retoma na MESMA conta.
2. Cada sessão recebe um `env` próprio: copiar `process.env`, remover `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` e `CLAUDE_CODE_OAUTH_TOKEN`, definir `CLAUDE_CONFIG_DIR` com a pasta do perfil. A opção `env` do SDK substitui o ambiente inteiro.
3. Nunca ler, copiar ou registrar em log o conteúdo das credenciais. Para saber se um perfil está logado, apenas verificar se `.credentials.json` existe.
4. O servidor escuta só em `127.0.0.1`.
5. Cópias isoladas: com o orquestrador novo desligado (padrão), o coordenador nunca junta cópias isoladas; juntar é sempre do dono. Com o orquestrador novo ligado no projeto (`orquestradorNovo`, rota `POST /api/projetos/:id/orquestrador`), o Fuseco junta as cópias num ramo do plano e, com o portão completo verde, faz commit e push na main (nunca push forçado; desligável por `pushAutomatico`). Decisão do dono em 13/12/2026. Contratos em `src/orquestra/contratos.ts`.

## Convenções

- Textos da interface em português do Brasil, frases curtas, sem "por favor" e sem exclamação.
- Seguir os tokens de cor, tipografia e atalhos da seção Interface do PRD.
- Usar `path.join` para caminhos; nada de barras fixas.
- Commits pequenos, um por módulo, citando os códigos RF.
