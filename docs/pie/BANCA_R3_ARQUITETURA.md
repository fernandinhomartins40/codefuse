# Banca adversarial: parecer R3 (Arquitetura, engenharia e dados)

Revisor: R3. Alvo: `C:\FuseDev\codefuse`, branch `fase-1`, commit `df89fb5`. Data: 2026-11-06.
Escopo: integridade de dados, ciclo de vida das sessões, contrato de motor, worktree, protocolos, Jarvis, voz, código morto e respeito às regras inegociáveis.

Estados: **CONFIRMADO** (demonstrado por script), **FORTE INDÍCIO** (leitura do código, sem execução), **HIPÓTESE**, **NÃO REPRODUZIDO**.

---

## Resumo

| ID | Severidade | Estado | Local | Uma linha |
|---|---|---|---|---|
| R3-01 | Média | CONFIRMADO | src/sessoes.ts:122, 176-179, 197, 320-336 | Depois do evento de limite o agente fica "não ocupado" com o turno ainda rodando: Parar ou trocar a conta e mandar nova mensagem abre um 2º turno simultâneo |
| R3-02 | Média | CONFIRMADO | src/config.ts:130-137; src/servidor.ts:36, 45-48 | estado.json inválido vira `{}` em silêncio e é sobrescrito na primeira gravação (conversas, pausas e cópias isoladas perdidas) |
| R3-03 | Média | CONFIRMADO | src/sessoes.ts:110, 155, 170-179, 328-331; web/src/components/ProjetoAberto.tsx:376 | Pausa por limite sem horário (sempre no Antigravity) não tem saída sem apagar a fila e não sobrevive a reinício |
| R3-04 | Baixa-Média | CONFIRMADO | src/worktree.ts:39, 66-69 | Branch da cópia isolada é por provedor (`codefuse/claude`), não por projeto: dois projetos no mesmo repositório colidem |
| R3-05 | Baixa | CONFIRMADO | src/voz/roteador.ts:108 | Com um projeto só, uma fala que cita outro projeto vai inteira para o único projeto |
| R3-06 | Baixa-Média | FORTE INDÍCIO | src/config.ts:10; config/*.json versionados | No modo dev os dados reais do usuário são gravados em arquivos versionados no git |
| R3-07 | Baixa | FORTE INDÍCIO | scripts/login-perfis.ps1:41-63; scripts/instalar-hooks.ps1:21-60 | Scripts ainda documentados ignoram `provedor` e tratam contas Codex e Antigravity como contas Claude |
| R3-08 | Baixa | FORTE INDÍCIO | src/motores/codex.ts:104-106, 233, 259 | Motor Codex sem handler de erro no stdin, sem timeout no `initialize` e `kill()` sem a árvore, ao contrário do ACP |
| R3-09 | Baixa | CONFIRMADO | src/sessoes.ts:384; src/servidor.ts:45-48 | Cada linha de log regrava o estado.json inteiro de forma síncrona (7,7 ms / 1,8 MB no cenário 10 projetos × 3 agentes) |
| R3-10 | Baixa | HIPÓTESE | src/jarvis/cerebro.ts:175-235; src/jarvis/ferramentas.ts:63-64 | A conta de projeto ou agente novo criado pelo Jarvis é escolhida pelo LLM. Só o prompt impede a escolha pelo uso |
| R3-11 | Baixa | FORTE INDÍCIO | src/gestao.ts:208-242 | Remover agente ou projeto deixa a worktree e o branch no disco (já conhecido) |
| R3-12 | Baixa | FORTE INDÍCIO | src/gestao.ts:259-271 | Juntar não confere se outro agente está trabalhando na pasta principal |
| R3-13 | Baixa | HIPÓTESE | src/config.ts:81-91 | `gravarAtomico` faz rename sem fsync. Numa queda de energia o arquivo pode sair vazio e cai no R3-02 |
| R3-14 | Informativo | HIPÓTESE | electron/migracao.ts:11-14 | A migração sobrescreve um `data/` já existente quando o destino não tem `config/` |

Bloqueadores: **não**. R3-01, R3-02 e R3-03 devem ser corrigidos antes do lançamento.

---

## Achados

### R3-01: Turnos simultâneos no mesmo agente depois do evento de limite
- **Categoria:** ciclo de vida de sessão / concorrência
- **Severidade:** Média. A janela é curta: dura do evento de limite até o motor devolver o turno. No Claude é o intervalo entre o `rate_limit_event` rejeitado e o `result`. Nos outros motores a janela é quase nula. O efeito, porém, é grave: dois processos na mesma conversa (`resume` do mesmo sessionId), um turno órfão que o Parar não alcança e o status errado na tela.
- **Estado:** CONFIRMADO (script, cenários 3 e 4)
- **Local:** `src/sessoes.ts:122-124` (`ocupado` depende só do status), `:320-336` (`pausarPorLimite`/`agendarRetomada` mudam o status para `pausado_limite` no meio do turno), `:176-179` (`parar` põe "parado" na hora), `:197`/`:210` (`trocarPerfil` aceita porque `ocupado` é falso), `:237` (`this.abort` é substituído pelo turno novo), `:292-294` (o turno antigo, ao terminar, põe "parado" por cima do novo).
- **Cenário:**
  1. O motor emite o limite recusado com horário. O status vira `pausado_limite` e `ocupado` fica falso, mas `executarTurno` ainda não voltou.
  2. O usuário clica em Parar. O status vira `parado`.
  3. O usuário manda nova mensagem. `processarFila` abre um 2º turno. O script registrou `turnos simultâneos máx = 2`.
  4. O turno 1 termina com o turno 2 rodando, e o status passa a `parado` (esperado: `trabalhando`).

  Variante: no passo 2, a troca de conta é aceita com o turno da conta P ainda rodando. O turno 1 continua na conta antiga, e o Parar seguinte só aborta o turno 2, porque `this.abort` já aponta para ele.
- **Impacto:** dois processos escrevendo no mesmo `.jsonl` de conversa e na mesma pasta. Um turno não pode mais ser interrompido pela tela. A troca de conta parece concluída, mas um turno ainda consome a conta anterior. Isso não viola a regra 1, porque a troca é manual, mas é incoerente.
- **Correção mínima:** um campo `private emTurno = false`, ligado em `processarFila` antes do primeiro `await` e desligado no fim. `ocupado` passa a ser `emTurno || status ∈ {trabalhando, aguardando_permissao}`. Assim `enviar`, `trocarPerfil`, `novaConversa` e as rotas que conferem `ocupado` passam a esperar o fim do turno. No fim do turno, só alterar o status se `this.abort === abort`.
- **Teste de aceite:** motor falso que emite `limite({recusado:true, renovaEm})` e segura a promessa. `parar()` seguido de `enviar("b")` não pode chamar `executarTurno` de novo antes de o 1º turno resolver. `trocarPerfil` deve lançar "Pare o projeto antes" enquanto a promessa estiver pendente.

### R3-02: estado.json inválido é descartado e sobrescrito em silêncio
- **Categoria:** integridade de dados
- **Severidade:** Média. Perde os sessionIds de todos os agentes (conversas que não retomam pelo painel), as pausas agendadas e os caminhos das cópias isoladas. Sem o caminho da cópia, o agente volta a trabalhar na pasta principal e a worktree fica esquecida no disco.
- **Estado:** CONFIRMADO (script, cenário 1). Um `estado.json` truncado é lido como `{}`. Depois de `salvarEstado`, `S-IMPORTANTE` some do arquivo e não fica backup.
- **Local:** `src/config.ts:130-137` (`catch { return {} }`), `src/servidor.ts:36` e `:45-48` (o objeto em memória é regravado inteiro a cada evento `persistir`).
- **Cenário:** edição manual, antivírus ou queda de energia (ver R3-13) deixam o arquivo inválido. O servidor sobe "limpo" e, na primeira linha de log de qualquer agente, grava por cima.
- **Contraste:** `projetos.json` e `perfis.json` inválidos fazem `lerConfig` lançar e o servidor não sobe (cenário 2 confirmado). O Electron mostra "Confira os arquivos". Esse caminho não perde dados e está correto.
- **Correção mínima:** no `catch` de `lerEstadoSalvo`, renomear o arquivo para `estado.json.invalido-<data>` (sem apagar) e registrar no console antes de devolver `{}`. O mesmo vale para `lerHistoricoJarvis`.
- **Teste de aceite:** com um estado.json truncado, `lerEstadoSalvo()` devolve `{}` e o conteúdo original continua em `estado.json.invalido-*`.

### R3-03: Pausa por limite sem horário fica sem saída e não é salva
- **Categoria:** ciclo de vida / regra 1 (UX)
- **Severidade:** Média. O Antigravity sempre pausa sem horário (`antigravity.ts:175`, `limite({recusado:true})`). O Codex também, quando o `rateLimits/read` estoura os 3 s. O Claude, quando o resultado vem com `limiteAtingido` sem evento (`sessoes.ts:295-296`).
- **Estado:** CONFIRMADO (script, cenário 5): `status = pausado_limite`, `fila = ["Continue de onde parou.", "mensagem nova"]`, `pausa salva = undefined`. Depois do Parar, `fila = []`.
- **Local:**
  - `src/sessoes.ts:110`: a pausa só é salva com `pausadoAte`.
  - `:155`: `enviar` em pausa só enfileira.
  - `:171`: `parar` zera a fila.
  - `:328-331`: o log diz "Retome manualmente".
  - `web/src/components/ProjetoAberto.tsx:376`: a dica só aparece com `pausadoAte`.
- **Cenário:** o Antigravity bate no limite. O log manda retomar manualmente, mas não há botão de retomar. As mensagens enviadas ficam presas na fila, e a única saída (Parar) apaga a fila e o "Continue de onde parou". Num reinício a pausa também some: o agente aparece parado e as mensagens enfileiradas se perdem.
- **Correção mínima:** uma ação "Retomar" (rota `POST .../retomar`) que, em `pausado_limite`, chama `cancelarRetomada` sem tirar a mensagem de retomada, põe o status "parado" e roda `processarFila`, sempre na mesma conta. Salvar também a pausa sem horário: `{ ate: 0, fila }`, restaurada sem agendar.
- **Teste de aceite:** um motor que devolve `limiteAtingido` sem evento deixa a sessão em `pausado_limite`. `retomar()` processa "Continue de onde parou." e depois a mensagem enfileirada, com `perfil.id` igual ao de antes. `estadoSalvo().pausa` fica definido.

### R3-04: Branch da cópia isolada colide entre projetos do mesmo repositório
- **Categoria:** worktree
- **Severidade:** Baixa-Média. `pastaLivre` impede só a mesma pasta, então `repo\web` e `repo\api` podem ser projetos diferentes.
- **Estado:** CONFIRMADO (script `wt.mts` num repositório temporário): a cópia de "web" usou `codefuse/claude`. A de "api" falhou com `fatal: 'codefuse/claude' is already used by worktree at ...\web-claude`.
- **Local:** `src/worktree.ts:39` (`branchDa` = `codefuse/<provedor>`), `:66-69` (reaproveita o branch se já existe).
- **Impacto:**
  1. O segundo projeto não isola e segue trabalhando na mesma pasta que o outro agente.
  2. Se a worktree do 1º projeto sumir mas o branch ficar (ver R3-11), o 2º projeto parte do trabalho não juntado do 1º, não do HEAD.
  3. "Descartar" no 1º projeto apaga o branch que o 2º usaria.
- **Correção mínima:** `branchDa(projetoId, provedor)` = `codefuse/<projetoId>-<provedor>`. Fica a decisão de migrar quem já tem `codefuse/<provedor>`: manter o nome antigo quando o branch existe e a worktree salva aponta para ele.
- **Teste de aceite:** com dois projetos em subpastas do mesmo repositório, os dois `criarCopia` dão certo, em branches diferentes.

### R3-05: Roteador com um projeto só manda qualquer fala para ele
- **Categoria:** voz
- **Severidade:** Baixa. A fala vira mensagem para um agente que pode rodar comandos, mas o agente ainda pede permissão para ações de risco. Já era conhecido.
- **Estado:** CONFIRMADO: `regraLocal("financeiro, apaga a pasta dist", {projetos:[loja]})` resulta em `{"tipo":"mensagem","projetoId":"loja","texto":"financeiro, apaga a pasta dist"}`.
- **Local:** `src/voz/roteador.ts:108`.
- **Correção mínima:** antes da linha 108, se o texto começa com `<palavra>[,:]` ou com preposição + palavra que não é apelido do projeto, devolver `null` e deixar o Haiku ou a pergunta decidir. Alternativa mais simples: com um projeto só, aplicar o atalho apenas quando o Haiku não está disponível.
- **Teste de aceite:** um projeto ("Loja") e a fala "financeiro, roda os testes" não podem resultar em `mensagem` para `loja` pela regra local.

### R3-06: Dados do usuário em arquivos versionados no modo dev
- **Categoria:** integridade de dados
- **Severidade:** Baixa-Média. Afeta quem usa `npm start` ou `npm run dev` sem `PAINEL_DADOS`.
- **Estado:** FORTE INDÍCIO. `git ls-files` mostra `config/perfis.json` e `config/projetos.json`. Sem `PAINEL_DADOS`, `DADOS = RAIZ` (`src/config.ts:10`) e `gravarConfig` grava nesses arquivos. `data/` está no `.gitignore` e `config/` não.
- **Impacto:** `git checkout`, `git stash`, `git checkout .` ou um pull que mexa nos exemplos sobrescreve ou entra em conflito com contas e projetos reais. Também há risco de commitar caminhos pessoais.
- **Correção mínima:** versionar `config/perfis.exemplo.json` e `config/projetos.exemplo.json`, pôr `config/*.json` no `.gitignore` e fazer `copiarExemplos` (`electron/main.ts:88-94`) e o primeiro uso do servidor lerem os exemplos.
- **Teste de aceite:** criar um projeto pelo painel em modo dev não altera `git status`.

### R3-07: Scripts PowerShell ignoram o provedor da conta
- **Categoria:** código legado / multi-provedor
- **Severidade:** Baixa
- **Estado:** FORTE INDÍCIO (leitura)
- **Local:** `scripts/login-perfis.ps1:41-63` roda `claude auth login` com `CLAUDE_CONFIG_DIR` = pasta de toda conta do `perfis.json`, inclusive `.codex-*` e `.antigravity-*`. `scripts/instalar-hooks.ps1` grava `settings.json` com hooks nessas pastas. `vscode-com-perfil.ps1` aceita conta não Claude.
- **Uso:** os scripts não são código morto. O README (linhas 53, 61, 94-97) e o PRD ainda os citam. Já `docs/referencia/prototipo/` não é referenciado pelo código, só pela documentação, como referência.
- **Correção mínima:** em cada script, filtrar `$perfis | Where-Object { -not $_.provedor -or $_.provedor -eq "claude" }`.
- **Teste de aceite:** com uma conta Codex no `perfis.json`, `login-perfis.ps1 -Status` não a lista.

### R3-08: Motor Codex menos robusto que o cliente ACP
- **Categoria:** protocolo / processos filhos
- **Severidade:** Baixa
- **Estado:** FORTE INDÍCIO / HIPÓTESE
- **Local:** `src/motores/codex.ts`:
  - `:104-106`: não há `proc.stdin.on("error")`. `writable` não cobre o EPIPE quando o app-server morre entre a checagem e a escrita. O `acp.ts:48` trata isso. O erro vira `uncaughtException`, que `servidor.ts:33` só registra.
  - `:233`: `initialize`/`account/read`/`thread/start` não têm timeout, enquanto o Antigravity usa 60-120 s. Um codex.exe travado na partida deixa o agente em "Pensando" até o Parar.
  - `:259`: `proc.kill()` mata só o codex.exe. O ACP usa `taskkill /T /F` (HIPÓTESE: comandos longos iniciados pelo Codex podem ficar órfãos quando o app-server não sai sozinho).
- **Contrato "nunca lança":** está respeitado nos três motores (`executarTurno` do Codex tem `.catch`, Claude e Antigravity têm try/catch/finally), e a `Sessao` ainda tem um catch de segurança (`sessoes.ts:288-290`).
- **Correção mínima:** `proc.stdin.on("error", () => {})`, timeout de 60 s nos pedidos de partida (como no ACP) e `taskkill /pid <pid> /T /F` no lugar de `kill()` no Windows.
- **Teste de aceite:** um app-server falso (`.mjs`) que sai logo depois de ler `initialize` não gera `uncaughtException`. Um falso que nunca responde termina o turno com erro em até 60 s.

### R3-09: Persistência síncrona do estado inteiro a cada linha de log
- **Categoria:** desempenho / acoplamento
- **Severidade:** Baixa. É perceptível só com muitos agentes ativos e logs longos.
- **Estado:** CONFIRMADO (medido): 10 projetos × 3 agentes × 30 entradas de 2000 caracteres somam 1.853 KB e 7,7 ms por `salvarEstado`. `registrar` (`sessoes.ts:381-386`) emite `persistir` a cada texto ou ferramenta, e `servidor.ts:45-48` regrava tudo com `writeFileSync`, bloqueando o loop.
- **Correção mínima:** agrupar as gravações com `setImmediate` (ou uma janela de 500 ms) como já é feito no `mudou` (`servidor.ts:61-69`), gravando na saída (`encerrar`) o que estiver pendente. Remover a indentação do JSON reduz cerca de 15%.
- **Teste de aceite:** 100 `registrar` seguidos resultam em 1 gravação.

### R3-10: Conta escolhida pelo LLM nas ferramentas do Jarvis
- **Categoria:** regra inegociável 1 (arquitetura)
- **Severidade:** Baixa. O prompt proíbe explicitamente (`persona.ts`), mas nada no código impede.
- **Estado:** HIPÓTESE. Depende do comportamento do modelo DeepSeek.
- **Local:** `criar_projeto` e `adicionar_agente` recebem `conta` do LLM (`cerebro.ts:197-235`). `uso_das_contas` entrega o uso em % de cada conta ao mesmo modelo (`cerebro.ts:175-185`). O código só valida se a conta existe e se é do provedor (`gestao.ts:137-143`).
- **Cenário:** "Jarvis, põe o Codex no projeto loja". O modelo consulta `uso_das_contas` e escolhe a conta com menor uso, sem o usuário ter dito a conta. É exatamente o que a regra 1 proíbe, embora só na criação.
- **Correção mínima:** em `executarFerramenta` para essas duas ferramentas, exigir que o id ou o nome da conta apareça na fala do usuário do turno atual (o `turno` tem `fala`). Se não aparecer, devolver "Pergunte ao Luiz qual conta usar."
- **Teste de aceite:** um cérebro com fetch falso que chama `adicionar_agente` com `conta="b"` para a fala "põe o codex na loja" não chama `gestao.adicionarAgente`.

### R3-11: Remover agente ou projeto deixa a cópia isolada no disco
- **Categoria:** worktree / ciclo de vida
- **Severidade:** Baixa. Já era conhecido.
- **Estado:** FORTE INDÍCIO. `removerAgente` e `removerProjeto` (`gestao.ts:208-242`) não chamam `descartarCopia`. O `estado.json` mantém `copia`, e a worktree `..\.codefuse-worktrees\<projeto>-<provedor>` e o branch `codefuse/<provedor>` continuam.
- **Avaliação:** não perde trabalho, e recriar o agente reaproveita a cópia. Com o R3-04, porém, o branch esquecido contamina outro projeto do mesmo repositório. Também não há na tela nenhum sinal de que existe trabalho não juntado.
- **Correção mínima:** recusar a remoção (409) quando `a.copia` existe, com "Junte ou descarte a cópia isolada antes", ou oferecer o descarte na mesma ação.
- **Teste de aceite:** `removerAgente` em um agente com `copia` devolve 409.

### R3-12: Juntar não confere os outros agentes da pasta principal
- **Categoria:** worktree
- **Severidade:** Baixa. `git status --porcelain` na principal (`worktree.ts:92-93`) costuma barrar, porque o outro agente deixa a pasta suja. Sobra uma corrida: o outro agente começa a editar entre a checagem e o `merge`.
- **Estado:** FORTE INDÍCIO. `copiaDe` (`gestao.ts:259-263`) exige só que este agente esteja parado.
- **Correção mínima:** em `juntar`, recusar com 409 se algum agente do projeto com `pastaEfetiva` na pasta principal está ocupado.
- **Teste de aceite:** com o agente principal `trabalhando`, `juntar` do agente isolado devolve 409.

### R3-13: Escrita atômica sem fsync
- **Categoria:** integridade de dados
- **Severidade:** Baixa
- **Estado:** HIPÓTESE (não dá para reproduzir sem cortar a energia). `gravarAtomico` (`config.ts:81-91`) faz `writeFileSync` e `renameSync` sem `fsyncSync`. No NTFS o rename vai para o journal antes dos dados, então uma queda logo depois pode deixar o arquivo vazio. Para `estado.json` isso leva ao R3-02. Para `projetos.json` e `perfis.json`, o servidor não sobe.
- **Cobertura:** todas as gravações de `config/` e `data/` usam `gravarAtomico` (perfis, projetos, voz, estado, jarvis). As exceções são irrelevantes: `electron/main.ts:143` (`janela.json`) e `:92` (exemplos, só se o arquivo não existe).
- **Correção mínima:** `openSync` + `writeSync` + `fsyncSync` + `closeSync` antes do `renameSync`.
- **Teste de aceite:** revisão de código. O teste unitário existente de `gravarAtomico` continua passando.

### R3-14: Migração do Electron sobrescreve um `data/` já existente
- **Categoria:** migração de dados
- **Severidade:** Informativo
- **Estado:** HIPÓTESE. `migrarDados` só olha `config/` no destino. Se o usuário apagar `config/` em `%APPDATA%\codefuse` para "zerar" e a pasta antiga `Painel Claude` ainda existir, o `cp` (com `force` padrão) sobrescreve `data/estado.json` e `data/jarvis.json` mais novos com os antigos. No uso normal o destino ainda não tem `data/`, e a cópia de `config/` por pasta temporária mais rename está correta.
- **Correção mínima:** `cp(..., { force: false, errorOnExist: false })` em `modelos/` e `data/`.
- **Teste de aceite:** com um `data/estado.json` existente no destino sem `config/`, a migração não altera o arquivo.

---

## Pontos verificados sem achado

- **Regras 1 e 2 no código:** nenhum caminho troca a conta sozinho. A pausa retoma na mesma conta (`agendarRetomada` não toca no perfil). O `reavaliarEspera` só liga e desliga a espera. O `perfilDoRoteador` usa um perfil fixo ou o primeiro logado, nunca pelo uso. `ambienteDoPerfil` remove as três variáveis e define `CLAUDE_CONFIG_DIR`.
- **Gravações concorrentes:** todo read-modify-write de config é síncrono num único processo, então não há atualização perdida entre rotas. O nome temporário inclui o pid, e a trava de instância única mais o teste de porta impedem dois servidores sobre os mesmos dados.
- **`projetos.json` ou `perfis.json` inválidos:** a subida cai sem sobrescrever (cenário 2 confirmado). Em execução, as rotas devolvem 500 sem gravar.
- **Jarvis:** o histórico é limitado (`MAX_TURNOS` = 30 e 60 mensagens salvas). A interrupção cancela o `fetch` pelo `AbortController`, e os erros HTTP viram frases faladas. Não há timeout no `fetch` do DeepSeek, mas uma fala nova ou o Parar interrompe.
- **ACP (`acp.ts`):** o buffer de linhas está correto, os timeouts são limpos, os pendentes são rejeitados quando o processo sai, o EPIPE é tratado e a árvore de processos é encerrada.
- **Descartar no worktree:** não encontrei caminho que rode `remove`/`reset` na pasta errada. O `git worktree remove` recusa a árvore principal e pastas que não são worktree, e a junção exige a pasta principal limpa e desfaz o merge em caso de falha.
- **Timers:** a retomada é cancelada em `parar`, `trocarPerfil`, `novaConversa` e `remover`. Os timers de login e de renovação de uso usam `unref` ou `clear`.

## O que inspecionei

`src/config.ts`, `sessoes.ts`, `servidor.ts`, `rotas.ts`, `gestao.ts`, `gestao-login.ts`, `perfis.ts`, `prioridade.ts`, `worktree.ts`, `motores/contrato.ts`, `claude.ts`, `codex.ts`, `antigravity.ts`, `acp.ts`, `jarvis/conversa.ts`, `cerebro.ts` (ferramentas, SSE, turno), `ferramentas.ts`, `persona.ts`, `voz/roteador.ts`, o trecho do perfil do roteador em `voz/rotas.ts`, `electron/main.ts` (subida, exemplos, janela, saída), `electron/migracao.ts`, `scripts/*.ps1`, `.gitignore`, `package.json` e o trecho de pausa e espera de `web/src/components/ProjetoAberto.tsx`.

## O que executei

Scripts temporários em `%TEMP%\pie-r3`, rodados com o `tsx` do projeto, que importam `src/` sem alterá-lo:
- `teste.mts`, com `PAINEL_DADOS` numa pasta temporária: estado corrompido, projetos corrompido, turnos simultâneos (Parar e troca de conta), pausa sem horário e roteador.
- `perf.mts`: custo do `salvarEstado`.
- `wt.mts`: repositório git temporário com dois projetos.

Nenhum dado real, login, chamada paga ou processo de terceiros foi tocado. Não rodei `npm test` nem `npm run check`, porque fogem do escopo de análise e a branch estava limpa. Apaguei as pastas temporárias ao final.

## O que não verifiquei

- O comportamento real do `codex app-server` e do `agy acp`: se saem ao fechar o stdin e se deixam netos órfãos (R3-08). Exigiria os binários e uma conta logada.
- A queda de energia real (R3-13).
- O tempo real entre o `rate_limit_event` rejeitado e o `result` no SDK do Claude, que mede a janela do R3-01. Exigiria uma conta no limite.
- `hooks.ts`, `chaves.ts`, `origem.ts` e o front-end além do trecho citado: segurança e UI ficam com outros revisores.
- O transcritor, a fala e o VAD da voz, fora do roteador.

## Parecer

**Sem bloqueadores.** A arquitetura está coerente: há um contrato de motor único, a `Sessao` é compartilhada, as gravações são atômicas e as regras inegociáveis estão respeitadas no código. Recomendo corrigir antes do lançamento:
- **R3-01:** o estado `ocupado` desacoplado do turno real.
- **R3-02:** a perda silenciosa do estado.json.
- **R3-03:** a pausa sem horário, sem saída e não persistida, que no Antigravity acontece em todo limite.

O restante é de baixa severidade e pode entrar no backlog, com prioridade para R3-04 e R3-11, que se combinam.
