# Inventário da aplicação

Commit de referência: `df89fb5` (antes das correções). As correções seguintes não mudaram a arquitetura; só entraram a rota `POST /api/projetos/:id[/agentes/:provedor]/retomar` e o módulo `src/motores/edicao.ts`.

| ID | Módulo | Jornada | UI / entrada | API / serviço | Persistência / integração | Permissão | Evidência | Estado (pós-correção) |
|---|---|---|---|---|---|---|---|---|
| I-01 | Contas | Criar, editar, remover conta | `web/src/components/Gestao.tsx` | `POST/PATCH/DELETE /api/perfis` → `src/gestao.ts` | `config/perfis.json` (gravação atômica, `src/config.ts`) | Origin/Host local (`src/origem.ts`) | R2 (cliques), R4 (API), `gestao.test.ts` | VERIFICADA |
| I-02 | Login | Entrar na conta (Claude, Codex, Antigravity) | botão Entrar, menu de contas | `POST /api/perfis/:id/login` → `src/gestao-login.ts` → `motor.comandoLogin` | `.credentials.json` / `auth.json` (só existência); `agy` no cofre do Windows | local | Auditor-Chefe no `codefuse.exe`: janela visível, navegador abre, cancelar fecha | PARCIAL: login até o fim não comprovado |
| I-03 | Projetos | Criar, editar, remover, prioridade | `Gestao.tsx`, `ListaProjetos.tsx` | `/api/projetos` → `gestao.ts`, `prioridade.ts` | `config/projetos.json` | local | R2, R4, testes | VERIFICADA |
| I-04 | Agentes | Mensagem, parar, fila, pausa por limite, retomar | `ProjetoAberto.tsx` | `/api/projetos/:id/mensagem`, `/parar`, `/retomar` → `src/sessoes.ts` | `data/estado.json` | local | `sessoes.test.ts` (motor falso); exe real com conta sem login | PARCIAL: sem turno real com conta logada |
| I-05 | Motores | Claude SDK, `codex app-server`, `agy acp` | — | `src/motores/*.ts` | processos filhos, pasta da conta | env por conta (`src/perfis.ts`) | testes com agentes falsos; `verificar-codex`, `verificar-antigravity` (R4) | IMPLEMENTADA, NÃO VERIFICADA com conta real |
| I-06 | Permissões | Permitir, Negar, Sempre | `PedidoPermissao.tsx` | `canUseTool` (Claude), aprovações do Codex e do ACP | — | edições fora da pasta e em `.git/.claude/...` pedem aprovação (`edicao.ts`) | testes de Codex e Antigravity; `canUseTool` sem teste (R4-02) | PARCIAL |
| I-07 | Troca de conta | Troca manual pelo seletor | seletor no projeto | `gestao.ts` → `sessoes.trocarPerfil` | estado.json | só manual (R1, R3) | testes | VERIFICADA |
| I-08 | Cópia isolada | Juntar, Descartar | `ProjetoAberto.tsx` | `src/worktree.ts` | git worktree, branch `codefuse/<projeto>-<ia>` | — | `worktree.test.ts` com git real | VERIFICADA |
| I-09 | Voz | Ditado, escuta contínua, palavra de ativação | `Voz.tsx`, `Assistente.tsx` | `/api/voz/*`, `/ws-voz` → `src/voz/*`, `src/jarvis/conversa.ts` | modelos em `data/modelos` | local; limite de 4 conexões | testes com modelos reais; medição de memória do Auditor-Chefe | PARCIAL: sem microfone real |
| I-10 | Jarvis | Conversar e agir nos projetos | `Assistente.tsx` | `src/jarvis/cerebro.ts` → API DeepSeek | `data/jarvis.json`; chave no cofre (`src/chaves.ts`) | pedido explícito para aprovar ou criar (C-12) | testes com fetch falso | IMPLEMENTADA, NÃO VERIFICADA com DeepSeek real |
| I-11 | Hooks | Avisos do Claude Code de fora | — | `POST /api/hooks` → `src/hooks.ts`; `scripts/*.ps1` | — | sem Origin (por desenho) | R4 rodou os scripts em perfis temporários | VERIFICADA |
| I-12 | App Windows | Instalador, janela, bandeja, migração | `electron/main.ts` | servidor no processo principal | `%APPDATA%\codefuse`; `electron/migracao.ts` | contextIsolation e sandbox ligados (R1) | exe testado; janela bloqueada pelo Smart App Control | PARCIAL |

Não há multi-tenant, pagamentos, banco de dados nem VPS. A aplicação roda localmente, para um único usuário.
