# Banca adversarial — R4 Qualidade (funcionalidades e regressões)

Revisor R4 · 6 de novembro de 2026 · branch `fase-1`, commit `df89fb5` · árvore limpa no início.

Legenda de evidência: **[EXEC]** teste executado por mim, com a saída real · **[PROP]** teste proposto, não criado · **[BLOQ]** bloqueado pelas regras (login real, chamada paga, dados reais) · **[EST]** só análise estática.

---

## 1. Resultado real de check e test

| Comando | Execução | Resultado |
| --- | --- | --- |
| `npm run check` | 1x | **ok**, 0 erros (tsc em servidor, web e electron), 2,3 s |
| `npm test` | 3x seguidas | **116/116 passaram nas 3**, 0 falhas, 0 pulados, 0 cancelados. `duration_ms` 18 968 / 21 329 / 22 943 (real 20,0 / 22,4 / 24,3 s) |

- Nenhum teste instável nas 3 execuções. O clique intermitente "Esquecer chave e usar assinatura" **não tem teste automático** (não existe nenhum teste do painel web), então `npm test` não tem como pegá-lo. O backend desse botão foi exercitado 3x de verdade (ver R4-09): 3/3 ok.
- Os testes de voz (`fala`, `vad`, `transcricao`) rodaram de verdade porque os modelos existem em `data/modelos` (síntese 17,4 s, transcrição 14,9 s). Em máquina sem modelos eles viram `skip`, e a suíte continua "verde" sem testar voz (R4-12).

---

## 2. Matriz RF → código → teste → estado

Estados: VERIFICADA / PARCIAL / FALHA REPRODUZIDA / IMPLEMENTADA NÃO VERIFICADA / NÃO LOCALIZADA / BLOQUEADA. Teste que injeta uma função falsa no ponto crítico **não** conta como verificação do fluxo real.

| RF | Código | Teste existente (o que é falso nele) | O que eu executei | Estado |
| --- | --- | --- | --- | --- |
| RF-01 Config | `src/config.ts` (`carregar*`, `expandirCaminho` l.75-77, `gravarAtomico`) | `config.test.ts` (gravação atômica, migração), `gestao.test.ts` (formato antigo). `expandirCaminho` sem teste direto | [EXEC] E2E: `perfis.json`/`projetos.json` gravados e relidos depois de reiniciar; `%USERPROFILE%\.claude-x` expandido para `C:\Users\fusea\.claude-x`. `~` não exercitado | PARCIAL |
| RF-02 Perfil = CLAUDE_CONFIG_DIR | `src/perfis.ts:13` `ambienteDoPerfil` | `sessoes.test.ts` confere `options.env.CLAUDE_CONFIG_DIR` (query do SDK falsa) | [EXEC] SDK real com pasta vazia respondeu "Not logged in" embora o Claude padrão da máquina esteja logado: a pasta da conta foi respeitada. "Todas logadas ao mesmo tempo": [BLOQ] | PARCIAL |
| RF-03 `login-perfis.ps1` | `scripts/login-perfis.ps1` | nenhum | [EXEC] `-Status` com `PAINEL_DADOS` temporário e 2 perfis: `claude auth status` isolado por perfil (`loggedIn:false`, `configDirectory` certo). Login: [BLOQ] | PARCIAL |
| RF-04 Status de login + login pela tela | `motores/index.ts:19` `contaLogada`; `src/gestao-login.ts` | `gestao.test.ts` só confere a **string** do comando; `abrirLogin` é trocado por uma função falsa (`gestao.test.ts:51`) | [EXEC] `logado:false` no `/api/estado`. [EXEC] `abrirLogin` real com `cmd.exe /c exit N` no lugar do `claude auth login`: janela visível, fim e cancelar ok (R4-05). `claude auth login` real e o caso `true`: [BLOQ] | PARCIAL |
| RF-05 Sessão por projeto, cwd, resume | `motores/claude.ts:38-60` | `sessoes.test.ts` (query falsa confere as opções) | [EXEC] o turno real chamou o claude.exe do SDK. Resume real: [BLOQ] (sem login não existe `session_id`) | PARCIAL |
| RF-06 Env sem chaves | `perfis.ts:13-24` | `sessoes.test.ts:100` (unitário, real) | [EXEC] modo api com chave falsa no cofre: o SDK real recebeu a chave ("Invalid API key"); em assinatura a chave não vai. Herda outras variáveis (R4-03) | VERIFICADA (com ressalva R4-03) |
| RF-07 Fila | `sessoes.ts` | `sessoes.test.ts` (motor falso) | [EXEC] a 2ª mensagem durante o turno entrou na fila (`filaPendente:1`). Depois do erro ela fica retida (R4-08) | VERIFICADA |
| RF-08 Salvar ID e retomar | `servidor.ts:45` `persistir`, `config.ts` | `sessoes.test.ts:159` (pausa sobrevive ao reinício, com motor falso) | [EXEC] log e conta escolhida sobrevivem ao reinício (`data/estado.json`). Conversa real retomada: [BLOQ] | PARCIAL |
| RF-09 acceptEdits + canUseTool | `motores/claude.ts:45-58` | `permissionMode` conferido. **`canUseTool` nunca é chamado por nenhum teste**: a `queryFalsa` não invoca a função | Pedido Bash real: [BLOQ]. Codex e Antigravity: aprovações testadas com processo falso de protocolo | IMPLEMENTADA NÃO VERIFICADA (Claude) — R4-02 |
| RF-10 Troca manual de conta | `gestao.ts` `trocarConta`; `perfis.ts:36` `copiarHistoricoDaSessao` | `gestao.test.ts:27` troca `copiarConversa` por `() => true`; `sessoes.test.ts:369` | [EXEC] troca com o projeto parado gravou `perfil:"b"` em `projetos.json`; conta inexistente dá 400; remover conta em uso dá 409. [EXEC] `copiarHistoricoDaSessao` real com arquivos temporários: copia e mantém o conteúdo; sessão ausente e pasta sem `projects` dão `false`. Conversa continuando na outra conta: [BLOQ]. Seletor travado na UI: sem teste | PARCIAL |
| RF-11 Uso e "Pausado até" | `claude.ts:19` `infoDoLimite`; `sessoes.ts` | `sessoes.test.ts:43,79,273` com evento falso (o critério do PRD aceita isso) | o formato real do `rate_limit_event`: [BLOQ] | VERIFICADA (pelo critério do PRD) |
| RF-12 Retomada na mesma conta | `sessoes.ts` (agendar) | `sessoes.test.ts:43,159,273` | — | VERIFICADA (pelo critério do PRD) |
| RF-13 Layout | `web/src/App.tsx`, `components/*` | **nenhum teste de componente** | [EXEC] o build do painel em pasta temporária passou (488 ms; hash `index-Dn5NK0VT.js` igual ao `web/dist` atual). Visual não inspecionado | IMPLEMENTADA NÃO VERIFICADA — R4-09 |
| RF-14 Avisos voz e notificação | `web/src/lib/avisos.ts`, `voz/fala.ts` | `fala.test.ts` (síntese real) | [EXEC] eventos `atencao` (`erro`, `externa`) chegaram pelo WS. [EXEC] `verificar-fala.ts`: 6 vozes pt-BR sintetizam e a transcrição de volta sai em português. Voz no navegador, notificação do Windows e o checkbox: sem teste | PARCIAL |
| RF-15 Hooks | `servidor.ts:150`, `hooks.ts`, `scripts/*hook*.ps1` | `hooks.test.ts` | [EXEC] `enviar-hook.ps1 -Porta 4804` real com `cwd` em minúsculas e barras normais: o projeto ficou `externa` com a mensagem acentuada intacta (651 ms). Painel fechado: sai com 0 em 2,6 s. [EXEC] `instalar-hooks.ps1` em perfis temporários: mescla com hook existente, repetir não duplica, `-Remover` devolve o original. Sessão real no VS Code: não feita | VERIFICADA (exceto VS Code real) |
| RF-16 Cobrança e cofre | `chaves.ts`, `rotas.ts:113` | `rotas.test.ts` troca o cofre por um falso (`rotas.ts:16`); `sessoes.test.ts:118-150` | [EXEC] cofre **real** com o id exclusivo `pie-r4-cofre`: grava, `temChave` volta `true` após reiniciar (`lerChave` real), o SDK usa a chave, "esquecer" 3x ok, a entrada some do `cmdkey /list` | VERIFICADA (backend) — R4-06, R4-07 |
| RF-17 Prioridade acima de 80% | `prioridade.ts`, `servidor.ts:75-91` | `prioridade.test.ts` (unitário). A ligação no `servidor.ts` (uso → espera) sem teste | — | PARCIAL |
| RF-18 Voz | `voz/*`, `electron/main.ts:273` (uiohook) | `transcricao`/`vad` reais; `roteador.test.ts` com Haiku falso | [EXEC] `verificar.ts`: en.wav de 3,8 s transcrito em 1 854 ms. [EXEC] `verificar-vad.ts`: 2/2 trechos, início +260 ms, fim +800 ms, `alimentar()` mediana 0,12 ms. Atalho global, Haiku real e os "3 s" ponta a ponta: não medidos/[BLOQ] | PARCIAL |
| RF-19 Fila de atenção | `voz/atencao.ts`, `web/src/lib/atencao.ts` | `atencao.test.ts` (lógica, real) | — | VERIFICADA (lógica do servidor; parte web sem teste) |
| RF-20 Electron | `electron/main.ts` | `migracao.test.ts` | bandeja, iniciar com o Windows e instalador não executados (o build escreve em `dist/` e `release/` do repo) | IMPLEMENTADA NÃO VERIFICADA |

Motores fora do PRD, exercitados de verdade:
- [EXEC] `verificar-codex.ts`: codex.exe real sem login dá `SEM_LOGIN`; chave falsa dá "Chave de API recusada pela OpenAI." (401, sem custo); a conversa copiada para a conta B retoma pelo mesmo id; nenhum codex.exe sobrou (7 antes, 7 depois, todos do usuário). OK, 30,7 s.
- [EXEC] `verificar-antigravity.ts`: agy.exe real sem login dá "Conta Google do Antigravity sem login."; 0 agy.exe sobrando. OK, 3,2 s.

**Placar (20 RF):** VERIFICADA 7 (RF-06, 07, 11, 12, 15, 16, 19) · PARCIAL 9 · IMPLEMENTADA NÃO VERIFICADA 4 (RF-09 no Claude, 13, 20 e a parte web de 14/19) · FALHA REPRODUZIDA 0 · NÃO LOCALIZADA 0 entre os RF (dois itens secundários do PRD não foram localizados, ver R4-11).

Critérios de aceite da fase 1 (PRD l.232-241): só 3 dos 10 estão comprovados (limite simulado, `ANTHROPIC_API_KEY` ignorada, pasta inexistente na criação). Os outros dependem de login real (resposta, contexto após reiniciar, Permitir/Negar Bash, troca mantendo a conversa) ou de checagem visual/UI.

---

## 3. Pontos em que um teste troca a parte real por uma falsa

| # | Onde fica o falso | Caminho real nunca exercitado por teste | Exercitei de forma segura? |
| --- | --- | --- | --- |
| 1 | `gestao.test.ts:51` `abrirLogin` falso | `gestao-login.ts:81` `abrirLogin` (spawn, janela, observar, `taskkill`) | **Sim** — R4-05: funciona |
| 2 | `rotas.test.ts` cofre falso | `chaves.ts` com `@napi-rs/keyring` | **Sim** — RF-16: funciona |
| 3 | `sessoes.test.ts` `queryFalsa` | `query` real do SDK, `canUseTool`, mensagens reais | Parcial: o SDK real roda até "Not logged in" e "Invalid API key"; `canUseTool` não (R4-02) |
| 4 | `rotas.test.ts` monta um Express próprio, sem o middleware de Origin/Host, com `persistir` e `logado` falsos | **todo o `servidor.ts`** (proteções, WS, persistência, hooks, uso → prioridade) | **Sim**, à mão (seção 4). Sem teste automático — R4-01 |
| 5 | `gestao.test.ts:27` `copiarConversa: () => true` | `perfis.ts:36` `copiarHistoricoDaSessao` | **Sim**: funciona |
| 6 | `roteador.test.ts` Haiku falso; `jarvis/cerebro.test.ts` `fetch` falso (DeepSeek) | Haiku e DeepSeek reais | Não: chamadas pagas [BLOQ] |
| 7 | `codex.test.ts` / `antigravity.test.ts` processo falso de protocolo | binários reais | **Sim**, pelos `verificar-*`: funciona |
| 8 | electron | bandeja, autostart, atalho global (uiohook), notificação nativa | Não (escreve em `dist/` do repo e abre o app) |

---

## 4. Ponta a ponta pela API (servidor de teste) [EXEC]

Servidor `node --import tsx src/servidor.ts` com `PORTA=4804` e `PAINEL_DADOS=%TEMP%\pie-r4`, **sem as variáveis `CLAUDE*` da minha sessão** (ver R4-03). Escuta só em `127.0.0.1:4804` (netstat). Resultados reais:

- `GET /api/estado` vazio: `{"perfis":[],"projetos":[]}`.
- Proteções: POST com `Origin: http://evil.com` dá 403; `Host: evil.com:4804` dá 403; WS `/ws` com Origin estranho é recusado; POST sem Origin (curl, hooks) é aceito, como documentado.
- Contas: criar A e B com pasta temporária dá 200 e `logado:false`; pasta relativa dá 400; pasta repetida dá 409 "Essa pasta já é da conta Conta A.".
- Projetos: conta desconhecida dá 400 com a lista; pasta inexistente dá 400 "A pasta não existe: …"; ok dá 200; a mesma pasta de novo dá 409.
- `login?simular=1` devolve `exe` = claude.exe do SDK e a linha `powershell.exe -NoProfile -NonInteractive -EncodedCommand …`.
- Mensagem vazia dá 400; projeto inexistente dá 404.
- **Mensagem sem login**: o claude.exe real respondeu em ~1,4 s; status `erro`, atividade "Conta Claude sem login. Clique em Entrar na conta.", evento WS `atencao/erro` "Loja R4 encontrou um erro". Erro claro, como esperado.
- Troca de conta com o projeto parado dá 200 e `projetos.json` fica com `perfil:"b"`; nova conversa 200; parar ocioso 200; permissão inexistente 404; JSON malformado 400 "Corpo inválido."; remover conta em uso 409.
- WS recebeu `estado:2, perfis:2, projeto:10, atencao:2`.
- **Reinício**: perfis, projeto, conta trocada e log voltaram; o projeto removido não voltou. Remoção final: estado vazio.

---

## 5. Achados

### R4-01 — `servidor.ts` não tem nenhum teste automático
- **Severidade:** Média. É a composição real do produto (proteção CSRF/DNS rebinding, WS, persistência, hooks, uso → espera) e nenhum teste sobe esse módulo. É a mesma classe de lacuna que deixou passar o login invisível.
- **Estado:** IMPLEMENTADA NÃO VERIFICADA por teste automático. À mão [EXEC] funcionou (seção 4).
- **Onde:** `src/servidor.ts:28-228`; `src/rotas.test.ts:41-73` monta um Express próprio, sem o middleware das linhas 116-120, com `persistir: () => {}` e `logado: () => null`.
- **Esperado:** pelo menos um teste que suba o servidor real. **Observado:** nenhum. `origem.test.ts` testa só a função pura.
- **Impacto:** uma regressão no middleware (ex.: aceitar Origin estranho), na persistência ou na ligação RF-17 passa com 116/116.
- **Correção / teste [PROP]:** um teste de integração que rode `servidor.ts` num processo filho com `PORTA` livre e `PAINEL_DADOS` temporário e repita o roteiro da seção 4 (403 com Origin estranho, persistência após reiniciar, evento WS). Para não depender de login, aceitar `CODEFUSE_MOTOR_FALSO=1` ou extrair `criarServidor(deps)`.
- **Aceite:** o teste falha se a linha 118 for removida e se `persistir` não gravar `estado.json`.

### R4-02 — `canUseTool` do motor Claude (núcleo do RF-09) nunca é executado
- **Severidade:** Média. É o caminho do Permitir/Negar/Sempre (`updatedPermissions`, `interrupt`) do Claude, o motor principal. Um erro aqui libera ou bloqueia ferramentas em silêncio.
- **Estado:** IMPLEMENTADA NÃO VERIFICADA [EST].
- **Onde:** `src/motores/claude.ts:49-58`. A `queryFalsa` (`sessoes.test.ts:26-37`) ignora `options.canUseTool`; os testes de permissão usam um Motor falso que chama `pedirPermissao` direto, pulando o adaptador.
- **Teste [PROP]:** uma `queryFalsa` que chame `await options.canUseTool("Bash", {command:"npm test"}, {signal, suggestions:[{…}]})` e confira: negar → `{behavior:"deny"}`; permitir+sempre → `updatedPermissions === suggestions`; parar durante o pedido → `interrupt:true`; sem `suggestions` → `podeSempre:false`.
- **Aceite:** os 4 casos passam, e mudar qualquer ramo das linhas 54-57 quebra o teste.

### R4-03 — O env da sessão herda todas as outras variáveis do processo (CLAUDE_CODE_*, ANTHROPIC_BASE_URL, …)
- **Severidade:** Média. Cumpre a letra da regra 2 (remove as 3 chaves), mas não o objetivo do RF-06 ("cobrança na assinatura"). Variáveis como `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_USE_BEDROCK`/`VERTEX` ou `ANTHROPIC_MODEL`, se existirem no sistema, desviam a sessão. E quando o codefuse é iniciado de dentro de uma sessão do Claude Code (o jeito como este projeto é desenvolvido: `npm run dev` no terminal do Claude), as sessões filhas herdam a identidade da sessão mãe.
- **Estado:** [EST] + observação. Na minha shell havia 16 variáveis `CLAUDE*` (`CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_CODE_ENTRYPOINT`…), que `ambienteDoPerfil` repassaria. Não reproduzi o efeito: tirei essas variáveis antes de subir o servidor de teste, justamente para não contaminar minha própria sessão.
- **Onde:** `src/perfis.ts:14-21`; o mesmo vale para `comandoLogin` (`claude.ts:97`).
- **Correção:** remover também `CLAUDECODE`, `CLAUDE_CODE_*` (menos as que o próprio SDK define), `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, ou avisar no log quando existirem.
- **Teste [PROP]:** com essas variáveis no `process.env`, `ambienteDoPerfil` não as devolve.

### R4-04 — `Start-Process -Wait` espera também os processos netos
- **Severidade:** Baixa. Para uma conta nova, a checagem de `.credentials.json` a cada 2 s conclui o login antes (`gestao-login.ts:96-101`). O efeito aparece no relogin de uma conta já logada (`jaLogado`, l.89): aí o fim só chega quando a janela **e tudo o que ela abriu** fecham, ou em 10 min. O PowerShell oculto continua vivo nesse meio tempo.
- **Estado:** comportamento do PowerShell reproduzido [EXEC]; efeito no login real [BLOQ].
- **Evidência:** `Start-Process powershell -Wait` de um processo que abre `ping -n 12` e sai: "Start-Process -Wait voltou em 12,5 s (neto ping dura ~11 s)".
- **Onde:** `src/gestao-login.ts:65`.
- **Correção:** usar `-PassThru` e `$p.WaitForExit()` (espera só o processo da janela) no lugar de `-Wait`.
- **Aceite:** o mesmo experimento volta em menos de 1 s depois da saída do filho.

### R4-05 — Login real (df89fb5): funciona, mas continua sem teste do caminho real
- **Severidade:** Média, como lacuna de teste. O teste do commit ainda só confere a string do comando (`gestao.test.ts:154-176`) e troca `abrirLogin` por uma função falsa. É a mesma lacuna que deixou o bug original passar.
- **Estado do código:** VERIFICADO por mim [EXEC] com um executável inofensivo no lugar do `claude auth login`:
  - sucesso (`cmd /c exit 0`): `30916 vis=True codefuse: entrar na conta PIE R4 teste` (janela no Windows Terminal, título certo); `aoTerminar` em 7 877 ms (os 5 s de espera do script); nenhuma janela sobrando;
  - falha (`exit 1`): a janela fica aberta (`-NoExit`, como planejado); cancelar fecha a janela e `aoTerminar` dispara (3 409 ms);
  - réplica com marcador: o comando roda dentro da janela e o PowerShell externo sai com 0 em 8 178 ms.
- **Transparência:** minha primeira tentativa ficou inválida. O heredoc comeu as barras do caminho do exe (`C:WindowsSystem32cmd.exe`), a janela caiu no ramo de erro e ficou aberta. Fechei com `taskkill` e repeti com o caminho certo; os números acima são da repetição.
- **Teste [PROP]:** um teste opcional (`CODEFUSE_TESTE_JANELA=1`, só no Windows) que chame `abrirLogin` com `{exe:"C:/Windows/System32/cmd.exe", args:["/c","exit","0"]}` e confira: existe uma janela com o título `codefuse: entrar na conta …` (`Get-Process | ? MainWindowTitle`), `aoTerminar` chega em menos de 15 s e, no caso `exit 1` + cancelar, não sobra janela.
- **Regressão do df89fb5 [EST]:** os únicos chamadores são `gestao.ts:6,351` (`abrirLogin`, `comandoLogin`) e `motores/claude.ts:12` (`acharClaude`). O painel (`Gestao.tsx:63,85`) só chama `/login` e `/login/cancelar` e não lê `linha`. Nada mais depende de `cmd.exe /c start`; o `start` do `iniciar.cmd` abre o navegador e não tem relação. `login-perfis.ps1` segue a mesma ordem de busca do exe e os mesmos argumentos (`auth login --claudeai`). Electron não toca no login. **Nenhuma regressão encontrada.** Codex e Antigravity usam o mesmo `comandoLogin` e por isso recebem a correção, mas a janela deles não foi exercitada.

### R4-06 — Remover um projeto deixa a chave de API órfã no cofre
- **Severidade:** Baixa. A chave fica no Gerenciador de Credenciais e um projeto novo com o mesmo id a herda sem aviso (`temChave:true` depois de `lerChave`, `servidor.ts:58`).
- **Estado:** [EST]. `removerProjeto` (`gestao.ts`) não chama `apagarChave`. No meu teste eu esqueci a chave antes de remover, então a herança não foi reproduzida.
- **Correção:** em `removerProjeto`, apagar `api:<id>` de cada agente. **Teste [PROP]:** com um cofre falso, remover o projeto chama `apagar` para cada provedor.

### R4-07 — Erros do motor Claude aparecem em inglês na conversa
- **Severidade:** Baixa. A convenção do projeto pede a interface em pt-BR.
- **Estado:** reproduzido [EXEC]. Com chave inválida, a atividade ficou `"Erro: Claude Code returned an error result: Invalid API key · Fix external API key"`. Sem login, a conversa mostra a linha `"Not logged in · Please run /login"` (tipo `claude`) junto da mensagem em português.
- **Onde:** `claude.ts:65,76,82`. Só `semLogin` é traduzido; o Codex já traduz a chave recusada (`CHAVE_RECUSADA`).
- **Correção:** mapear `Invalid API key` para "Chave de API recusada pela Anthropic." e não registrar o texto do SDK quando ele for um erro conhecido.

### R4-08 — Depois de um erro, a mensagem que estava na fila fica parada
- **Severidade:** Baixa (observação). O PRD não define esse caso.
- **Estado:** observado [EXEC]: depois do erro sem login, `status:"erro"` e `filaPendente:1` ("segunda"). Não confirmei se ela vai antes da próxima mensagem ou se fica presa até alguém clicar em Parar.
- **Teste [PROP]:** com um motor falso que erra no 1º turno, documentar e testar o que acontece com a fila (sugestão: manter e mostrar "1 na fila" com "Tentar de novo").

### R4-09 — O painel web não tem nenhum teste
- **Severidade:** Média. RF-13 e parte de RF-10/14/19 vivem só na UI. `find web -name "*.test.*"` (fora de `node_modules`) não acha nada, e `npm test` não roda nada em `web/`.
- **Fluxos sem nenhum teste:** atalhos Enter (aprova o primeiro), Esc, Ctrl 1-9, Ctrl K, Ctrl . (`App.tsx:140-175`); seletor de conta travado com o projeto trabalhando e a confirmação "Trocar X para a conta Y?"; `FormCobranca` (`ProjetoAberto.tsx:624-699`), incluindo "Esquecer chave e usar assinatura"; login aguardando/cancelar em `Gestao.tsx`; reconexão do `socket.ts`; avisos falados, notificação e o checkbox de voz (`avisos.ts`); tema claro/escuro; janela estreita; resumo após 20 min (`lib/atencao.ts:8`).
- **Clique intermitente "Esquecer chave":** **não reproduzido**. O backend respondeu 3/3 ok, e `temChave` caiu para `false` já no primeiro pedido. [EST] O `Button` usa `type="button"` por padrão (`ui/button.tsx`), então não há envio duplo do form. Hipótese mais provável: o botão só existe enquanto `a.temChave` é verdadeiro (l.673) e fica em `ml-auto`; um evento `projeto` do WS chegando no meio do clique muda o layout ou desmonta o botão. Fica como hipótese, sem prova.
- **Teste [PROP]:** Vitest + Testing Library (ou Playwright contra o servidor de teste) para `FormCobranca` (esquecer → um único POST `{modo:"assinatura",esquecer:true}`), para os atalhos e para o seletor travado.

### R4-10 — Criar uma conta sem pasta cria a pasta em %USERPROFILE% na hora, e remover a conta não apaga
- **Severidade:** Baixa.
- **Estado:** reproduzido [EXEC] por acidente. Um `POST /api/perfis {"nome":"x"}` criou `C:\Users\fusea\.claude-x` (`gestao.ts:297-307`, `mkdirSync`). `DELETE /api/perfis/x` devolveu 200 e a pasta ficou. Removi à mão (vazia, criada naquele segundo).
- **Impacto:** pastas `.claude-*` órfãs se acumulam no perfil do usuário. **Sugestão:** criar a pasta só no primeiro login, ou oferecer apagar a pasta vazia ao remover a conta.

### R4-11 — Divergências menores do PRD [EST]
- Atalho de falar: `Ctrl+Shift+Espaço` (`App.tsx:73`); o PRD diz `Ctrl Espaço`.
- "Limite configurável de sessões ativas (padrão 6)" (PRD, Riscos): **NÃO LOCALIZADO** no código.
- A notificação usa o título "Painel" (`avisos.ts:34`); o produto se chama codefuse.
- `iniciar.cmd` só compila quando `web\dist\index.html` não existe: depois de atualizar o código, ele serve um build velho. Hoje o `web/dist` bate com o fonte (mesmo hash).
- `login-perfis.ps1` expande `%VAR%`, mas não `~` (o RF-01 pede os dois).

### R4-12 — A suíte é "verde" sem testar voz quando os modelos não existem
- **Severidade:** Info. `fala.test.ts:26`, `vad.test.ts:47-60` e `transcricao.test.ts:23` usam `skip` quando o modelo não foi baixado. Nesta máquina rodaram (0 skipped). Em outra máquina ou numa instalação limpa, 116 vira menos e continua passando.
- **Sugestão:** imprimir o motivo do skip e conferir `skipped` no relatório antes de declarar a fase.

---

## 6. O que inspecionei, executei e não executei

**Inspecionei:** `docs/PRD.md`, `CLAUDE.md`, `src/gestao-login.ts` (+ diff do df89fb5), `servidor.ts`, `rotas.ts`, `gestao.ts` (contas/login/projetos), `perfis.ts`, `chaves.ts`, `motores/claude.ts`, `motores/index.ts`, a configuração de todos os testes que usam falsos, `scripts/*.ps1`, `iniciar.cmd`, trechos de `web/src` (`ProjetoAberto.tsx`, `socket.ts`, `button.tsx`, `App.tsx`, `avisos.ts`).

**Executei:** `npm run check` (1x); `npm test` (3x); `abrirLogin`/`comandoLogin` reais com `cmd.exe` inofensivo; o teste de `Start-Process -Wait` com neto; o servidor de teste (porta 4804, `%TEMP%\pie-r4`, 6 subidas) com o E2E completo pela API e WS, reinício e persistência; o cofre real com id exclusivo e chave falsa; `copiarHistoricoDaSessao` real; `login-perfis.ps1 -Status` e `instalar-hooks.ps1` (instalar/reinstalar/remover) em perfis temporários; `enviar-hook.ps1` real; o build do painel em pasta temporária; `verificar.ts`, `verificar-vad.ts`, `verificar-fala.ts` (modelos já locais, nada baixado), `verificar-codex.ts` (chave falsa → 401, sem custo), `verificar-antigravity.ts`.

**Não executei, e por quê:**
- `claude auth login`, o login do Codex e do Antigravity, e qualquer conversa com conta logada (resposta real, resume, permissão Bash, troca mantendo a conversa, `rate_limit_event` real): proibido (login real, chamada paga).
- Haiku e DeepSeek reais: chamada paga.
- `npm run app` / `npm run dist` / `build:electron`: escrevem em `dist/` e `release/` do repo e abrem o app.
- `instalar-hooks.ps1 -Padrao`: mexeria no `%USERPROFILE%\.claude` real.
- Inspeção visual do painel no navegador: fora do tempo; RF-13 fica como não verificado.

**Limpeza:** todos os servidores que subi foram encerrados (4804 só com TIME_WAIT); as janelas de login que abri foram fechadas; não sobrou entrada `pie-r4` no cofre (`cmdkey /list` = 0); `%TEMP%\pie-r4*` e `C:\Users\fusea\.claude-x` foram apagados. Não toquei no app instalado (4777) nem em processos alheios. Nada no repo foi alterado além deste arquivo.

---

## 7. Parecer

**Bloqueadores: não.** Nenhuma falha foi reproduzida em fluxo central. O que foi exercitado de verdade funciona: SDK real até o erro de login e de chave, cofre real, persistência, proteções de Origin/Host, hooks, login em janela visível depois do df89fb5, motores Codex e Antigravity reais, transcrição/VAD/síntese pt-BR.

**Ressalva forte:** a acusação de "casca" não se sustenta para o servidor, mas também não está refutada para a fase 1 inteira. 7 de 20 RF estão comprovados; dos 10 critérios de aceite da fase 1, só 3 estão comprovados, e o resto depende de uma sessão manual com duas contas reais. Antes de marcar a fase 1 como concluída, recomendo:
1. Uma sessão de aceite manual roteirizada (os 10 itens do PRD, com duas contas).
2. Os testes propostos em R4-01, R4-02, R4-05 e R4-09, que cobrem exatamente as trocas de real por falso que hoje escondem o caminho real.
3. Corrigir o R4-03 (env herdado), que é barato e evita cobrança ou identidade erradas.
