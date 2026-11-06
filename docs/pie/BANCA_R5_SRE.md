# Banca adversarial: R5, SRE (infraestrutura e desempenho)

- Alvo: codefuse em `C:\FuseDev\codefuse`, branch `fase-1`, commit `df89fb5`
- Data: 2026-11-06
- Máquina: Windows 11 Pro 10.0.26200, 8 processadores lógicos, 19,7 GB de RAM. Durante as medições a CPU total já estava em 39–51% por outros programas (VS Code, Chrome, sessões do Claude Code). Os números de voz têm esse ruído.
- Servidor de teste: `node node_modules\tsx\dist\cli.mjs src\servidor.ts` com `PORTA=4805`, `PAINEL_DADOS=%TEMP%\pie-r5\dados`. Os modelos vieram de `PAINEL_MODELOS=C:\FuseDev\codefuse\data\modelos` (já existiam no repo) ou de uma pasta vazia, nas medições sem voz. Todos os processos que iniciei foram parados com `taskkill /T` e a pasta `%TEMP%\pie-r5` foi apagada. O app instalado ("Painel Claude", PID 48132, porta 4777) só foi medido, sem parar nem alterar nada.
- Nenhum login, nenhuma chamada paga. O teste de turno usou contas vazias (sem credencial), e o motor respondeu "sem login".

## Resumo das medições

| Medição | Resultado |
|---|---|
| API pronta, sem modelos de voz | 1,29 s após o `Start-Process` |
| API pronta, com os modelos | 1,68 s (os modelos carregam em segundo plano) |
| Memória sem modelos (ocioso) | WS 77 MB, privada 52 MB, 12 threads |
| Memória com modelos, 5 s após subir | WS 846 MB, privada 824 MB, 24 threads |
| CPU do carregamento dos modelos | ~8,2 s de CPU nos primeiros 4 s |
| CPU ociosa | 0,063 s em 10 s sem modelos; 0,000 s em 30 s com modelos |
| Uma transcrição de 0,7 s de áudio | 0,79–0,85 s de parede, ~4 s de CPU (por volta de 4 núcleos) |
| Uma transcrição de 2,9 s de áudio | 1,7–2,6 s de parede |
| Privada depois de 1 síntese e 3 transcrições | 1026 MB |
| `GET /api/estado` com 1 cliente | p50 0,73 ms, p99 3,67 ms |
| `GET /api/estado` com 50 em paralelo | p50 13 ms, p99 70 ms, 2808 req/s |
| `GET /api/jarvis/estado` com 50 em paralelo | p50 63 ms, p99 175 ms, 716 req/s |
| Bind | `127.0.0.1:4805` (teste) e `127.0.0.1:4777` (app instalado) |
| App instalado (PID 48132), no ar desde 05/11 08:58 | privada 779 MB, WS 15 MB (aparada), 57 threads, 308 s de CPU em cerca de 24 h |
| Instalador / win-unpacked | 350 MB / 1,2 GB (claude.exe 342 MB, codex.exe 372 MB, codex-code-mode-host.exe 79 MB) |
| Modelos | Parakeet 641 MB; 6 vozes Piper de 36–37 MB cada (218 MB); Silero 0,6 MB. Total 855 MB no repo, mais 641 MB em `%APPDATA%\Painel Claude\modelos` |

Comandos e saídas estão nos achados abaixo.

---

## Achados

### R5-01: memória nativa do detector de fala (VAD) vaza a cada vez que o microfone liga

- **Severidade: ALTA.** Pausar e retomar o microfone (Ctrl+Shift+Espaço, botão, reconexão do `/ws-voz` com a escuta ligada) é uso normal. Cada vez fica de 8 a 12 MB de memória nativa presa. O app fica na bandeja por dias, então isso vira gigabytes.
- **Estado: CONFIRMADO.**
- **Onde:** `src/voz/vad.ts:113-136` (`novoDetector` cria `new sherpa.Vad` a cada chamada), `src/voz/vad.ts:138-140` (`carregar()` cria e descarta um detector), `src/voz/vad.ts:142-144` (`criarSegmentador` cria outro Vad e um `CircularBuffer` de 40 s). Os chamadores estão em `src/jarvis/conversa.ts:228-245`: `ligar(true)` chama `vad.carregar()` e depois `criarSegmentador`, e `ligar(false)` só faz `seg.reiniciar()` e solta a referência. O `sherpa-onnx-node` 1.13 não tem `free()` em `Vad` nem em `CircularBuffer` (`node_modules/sherpa-onnx-node/vad.js`). A memória nativa só volta quando o GC roda o finalizador, e com o heap JS pequeno o V8 quase não roda o GC.
- **Medição:** um cliente `/ws-voz` mandando `{"tipo":"conversa","ligada":true}` e depois `false`, com 30 ms de intervalo (script `alternar.mjs`):
  ```
  alternou 100 vezes
  Priv antes=2009MB depois=2826MB (delta 817MB)
  após 60s: Priv=2826MB
  alternou 20 vezes
  20 alternâncias: delta 247,9MB => 12,4 MB/alternância
  ```
  A memória não voltou em 60 s de ociosidade.
- **Impacto:** o processo principal do Electron cresce sem limite. Com 2–3 GB de privada a máquina passa a paginar, e os turnos dos agentes (cada claude.exe tem 0,5–0,7 GB) disputam essa RAM.
- **Correção proposta:** um único `Vad` e um único `CircularBuffer` por conexão, ou um único por servidor, porque só um microfone é transcrito de cada vez. `ligar(true)` reaproveita o segmentador com `reiniciar()` em vez de criar outro. `carregar()` passa a só validar o arquivo e carregar o addon (`require`), sem instanciar um Vad. Se precisar recriar, guardar e reaproveitar a instância antiga.
- **Teste de aceite:** com o mesmo `alternar.mjs`, 100 alternâncias devem dar delta de privada < 20 MB, medido 5 s depois. Um teste unitário com um sherpa falso deve contar construções de `Vad`: no máximo 1 por conexão.

### R5-02: cada conexão `/ws-voz` com microfone custa ~9 MB e CPU no laço principal, sem limite de conexões

- **Severidade: MÉDIA.** Na prática há 1 ou 2 clientes (janela do Electron, mais o navegador aberto pela contingência do Smart App Control). O limite não existe, e o VAD roda na thread principal.
- **Estado: CONFIRMADO.** A conta de 100 clientes é um teste de estresse, não o uso real.
- **Onde:** `src/servidor.ts:199-207` (sem teto em `wssVoz`). O VAD roda no laço de eventos (`src/voz/vad.ts:146-166`).
- **Medição:** `ws.mjs`, com N clientes `/ws-voz` mandando quadros de 20 ms de ruído baixo durante 10 s, enquanto `GET /api/estado` é chamado a cada 50 ms:
  ```
  0 /ws, 1 /ws-voz:   /api/estado p50=2.16 p95=3.51 max=72.53 ms; CPU 0,53 s;  Priv 1027->1036MB
  200 /ws, 0 /ws-voz: /api/estado p50=1.78 p95=3.15 max=46.31 ms; CPU 0,47 s;  Priv 1036->1042MB
  0 /ws, 20 /ws-voz:  /api/estado p50=2.10 p95=15.14 max=58.43 ms; CPU 3,50 s; Priv 1042->1228MB
  0 /ws, 100 /ws-voz: /api/estado n=1 p50=11250.72 ms;          CPU 11,92 s; Priv 1228->2009MB
  ```
  Com 100 clientes o laço de eventos ficou travado: uma única leitura de estado levou 11,25 s. Os 200 clientes `/ws` (só estado) não pesam.
- **Impacto:** um processo local (sem Origin, o `pedidoLocal` aceita) ou uma página do painel que reconecta em laço consegue travar o servidor e todos os projetos. Somado ao R5-01, a memória não volta.
- **Correção proposta:** limitar o `/ws-voz` a 2 conexões, fechando a mais antiga com o código 4000, e rejeitar `alimentar` acima de um orçamento por segundo. A longo prazo, levar o VAD para o worker da transcrição.
- **Teste de aceite:** `ws.mjs 0 20 10` deve dar `/api/estado` com p95 < 10 ms, e a 3ª conexão deve ser recusada. Privada depois de 20 conexões fechadas: delta < 30 MB.

### R5-03: todos os modelos de voz carregam na subida, mesmo sem usar voz (≈ +770 MB e ~8 s de CPU)

- **Severidade: MÉDIA.** Explica a observação de 842–976 MB logo ao abrir. Não trava a subida (workers), mas o custo é permanente e é pago por quem nunca usa voz.
- **Estado: CONFIRMADO.**
- **Onde:** `src/voz/rotas.ts:19-23` (pré-aquece o Parakeet se o arquivo existe) e `src/jarvis/montagem.ts:68-70` (pré-aquece o Piper e o VAD). A decisão é tomada só pela existência dos arquivos, não pela preferência `sempreOuvindo` nem por um uso recente.
- **Medição:** o mesmo servidor, só com o `PAINEL_MODELOS` diferente:
  ```
  sem modelos:  WS=76MB Priv=52MB threads=12; CPU ociosa 10s: 0,063 s
  com modelos:  t+1s WS=843MB Priv=824MB CPU+=1,94s thr=18
                t+3s WS=863MB Priv=844MB CPU+=2,53s thr=24
                t+5s WS=865MB Priv=846MB CPU+=0,02s
                t+12s WS=846MB Priv=824MB CPU+=0,00s
  ```
  App instalado (só leitura): `Painel Claude CPU s=308 start=05/11/2026 08:58:04 threads=57 PM=779MB WS=15MB`.
- **Impacto:** cerca de 0,8 GB de RAM presos por um recurso opcional. A 1ª fala fica rápida, mas todas as sessões pagam.
- **Correção proposta:** pré-aquecer só se `sempreOuvindo` estiver ligado e a escuta estiver ativa, ou carregar no 1º `ligar`/push-to-talk. Descarregar o worker do Parakeet (`transcritor.descarregar()`) depois de N minutos sem transcrever. O Piper pode ficar, porque é pequeno (36 MB em disco). Mostrar "carregando voz…" na 1ª fala.
- **Teste de aceite:** subir com modelos e `sempreOuvindo:false` deve dar privada < 120 MB depois de 10 s. Depois de 1 transcrição e 10 min ociosos (ou com o prazo reduzido no teste), a privada deve voltar a < 200 MB.

### R5-04: transcrição pesada para escuta contínua: cada trecho de fala no ambiente custa ~4 s de CPU

- **Severidade: MÉDIA.** Com "sempre ouvindo", qualquer fala no ambiente (TV, chamada, conversa) dispara uma transcrição só para procurar a palavra "Jarvis". Bate com a observação de "8 núcleos ~1 s por frase".
- **Estado: CONFIRMADO** para o custo por transcrição. O efeito com microfone real é **FORTE INDÍCIO** (não usei microfone).
- **Onde:** `src/jarvis/conversa.ts:189-200`. Em espera, todo trecho maior que 3 s é transcrito nos 2 s iniciais, e todo trecho menor é transcrito inteiro, antes de checar a palavra de ativação. `numThreads = min(8, max(2, floor(8/2))) = 4` em `src/voz/transcricao.ts:153`.
- **Medição:** áudio sintetizado pela própria `/api/jarvis/falar`, reamostrado para 16 kHz e enviado a `/api/voz/transcrever` (script `voz.mjs`):
  ```
  falar: 0.71 s de áudio
  transcrever #0: HTTP 200 804 ms, ms motor=792, texto="Status."
  CPU servidor total (1 TTS + 3 STT): 13,03 s em 4,98 s
  falar: 2.94 s de áudio
  transcrever #0: 1711 ms; #1: 2659 ms; #2: 2641 ms (texto correto)
  CPU servidor: 23,67 s em 9,48 s de parede
  ```
  São cerca de 4 s de CPU por trecho de 0,7 s. Com a máquina já em 40–50%, o fator de tempo real ficou entre 0,6 e 1,1.
- **Impacto:** ruído contínuo no ambiente mantém 4 núcleos ocupados, com efeito em bateria, temperatura e nos turnos dos agentes. Trechos que chegam durante uma transcrição são descartados (`proximo` sobrescreve, `conversa.ts:166`), o que é bom para limitar a CPU, mas pode perder a palavra de ativação.
- **Correção proposta:** um detector de palavra-chave leve antes do Parakeet (o `KeywordSpotter` do sherpa-onnx já está no pacote, `keyword-spotter.js`), ou um modelo streaming pequeno só para a espera. Em espera, usar `numThreads` 2. Prefixo de 1,2 s em vez de 2 s.
- **Teste de aceite:** com 60 s de áudio de fala sem "Jarvis" injetado pelo `/ws-voz`, a CPU do servidor deve ficar < 15 s (hoje ≈ 4 s por trecho). Taxa de detecção de "Jarvis" ≥ a atual num conjunto de 20 gravações.

### R5-05: processos netos (comandos dos agentes, MCPs) sobrevivem ao abortar o Codex e ao fechar o app

- **Severidade: MÉDIA.** Servidores de dev, builds e MCPs iniciados pelos agentes podem ficar órfãos, prendendo portas, arquivos e RAM. Não consegui reproduzir com um turno real (precisa de login).
- **Estado: FORTE INDÍCIO.** O mecanismo foi CONFIRMADO e o cenário no app não foi reproduzido.
- **Onde:**
  - `src/motores/codex.ts:257-259`: no fim do turno, `proc.stdin.end()` e, depois de 2 s, `proc.kill()`, que no Windows mata só o `codex.exe`, não a árvore. Já o `src/motores/acp.ts:92` usa `taskkill /T /F`. É inconsistente.
  - `src/servidor.ts:224-233` (`encerrar`): `s.parar()` só aborta, não espera o turno terminar nem mata a árvore. `electron/main.ts:250-262` corta em 5 s, e o abort do Codex espera até 5 s pelo `turn/interrupt` (`codex.ts:228`).
  - Claude: o SDK encerra o `claude.exe` no abort. O que fica com os filhos dele (shell, MCP) depende do SDK, e não verifiquei.
- **Medição do mecanismo** (libuv põe os filhos num job com kill-on-close, mas os netos saem do job). Script `arvore.mjs`: node, que abre cmd, que abre ping. Depois mato só o node:
  ```
  antes: node=52220 cmd=50760 ping=56252
  depois de matar só o node: cmd vivo=False ping vivo=True
  ```
  O ping de teste foi encerrado por mim em seguida.
- **Medição do turno sem login** (processos filhos do servidor amostrados a cada 300 ms):
  ```
  6,4s +39696 codex.exe pai=38256 WS=2MB
  fim codex: filhos vivos agora =            (status=erro "Conta ChatGPT sem login")
  0,8s +7148 claude.exe pai=38256 WS=81MB
  0,8s +35376 conhost.exe pai=7148
  fim claude: filhos vivos agora =           (status=erro "Conta Claude sem login")
  ```
  Num turno curto não sobrou nada. No app instalado (PID 48132) também não havia `codex`/`claude`/`agy` pendurados no momento da medição.
- **Correção proposta:** um helper único `matarArvore(pid)` (o mesmo `spawn("taskkill",["/pid",pid,"/T","/F"])` assíncrono do `acp.ts`) usado no Codex no lugar de `proc.kill()`. Em `encerrar()`, depois do `parar()`, aguardar até 3 s o fim dos turnos e matar a árvore dos motores que ainda estiverem vivos. Opcional: criar um Job Object próprio sem `SILENT_BREAKAWAY` (exige addon nativo, avaliar).
- **Teste de aceite:** um turno Codex com um app-server falso (`.mjs`, já suportado em `codex.ts:98`) que inicia um neto `ping -n 60`. Depois do abort e de 3 s, nenhum processo neto deve estar vivo. O mesmo vale para `encerrar()`.

### R5-06: sem limite de turnos simultâneos: cada agente ativo é um claude.exe/codex.exe de 0,3–0,7 GB

- **Severidade: MÉDIA.** O painel existe para rodar vários projetos de uma vez. N projetos com 3 provedores cada geram N×3 processos pesados, sem fila global.
- **Estado: FORTE INDÍCIO.** Os tamanhos são de processos claude.exe/codex.exe já rodando na máquina (de outras ferramentas), não de turnos do codefuse.
- **Onde:** `src/sessoes.ts:228-306` (`processarFila` por agente, sem semáforo global). `codex.ts:89` cria um app-server por turno (o `shortcut:` já documentado: ~1 s de partida por turno).
- **Medição (só leitura, processos existentes):** `claude.exe` com privada de 507, 548, 554, 579, 581, 583 e 709 MB; `codex.exe` com 37–178 MB.
- **Impacto:** 10 agentes ativos chegam a cerca de 5–7 GB, mais o servidor (0,8–1 GB com voz). Numa máquina de 16 GB, com navegador e IDE, isso pagina.
- **Correção proposta:** um teto configurável de turnos simultâneos (por exemplo 4 por padrão), com status "na fila". Isso não mexe na conta nem na prioridade de conta (regra 1 intacta). Mostrar no painel a RAM somada dos motores.
- **Teste de aceite:** com um motor falso que dorme 10 s e 8 agentes enviando ao mesmo tempo, no máximo 4 devem estar em "trabalhando", e os outros devem ficar na fila e completar.

### R5-07: `estado.json` regravado inteiro e de forma síncrona a cada linha de log

- **Severidade: BAIXA.** Com poucos projetos são < 1 ms. O custo cresce de forma linear com o número de agentes e com o ritmo dos eventos (cada ferramenta usada gera uma linha).
- **Estado: CONFIRMADO** (micro-benchmark com a função real).
- **Onde:** `src/sessoes.ts:382-384` (`registrar` emite `persistir`), `src/servidor.ts:45-48`, `src/config.ts:80-90` (`writeFileSync` + `renameSync`) e `config.ts:142` (`JSON.stringify(…, null, 2)`).
- **Medição:** `grava.ts` chamando `salvarEstado` 50 vezes, com 30 entradas de 2000 caracteres por agente:
  ```
  agentes=1  tamanho≈62 KB   p50=0.79 ms p95=1.28 ms
  agentes=5  tamanho≈309 KB  p50=2.08 ms p95=3.04 ms
  agentes=20 tamanho≈1236 KB p50=5.49 ms p95=7.87 ms
  ```
- **Impacto:** 20 agentes com 10 eventos/s somam cerca de 55 ms/s de laço de eventos bloqueado e 12 MB/s escritos em disco (com o Defender escaneando cada `rename`).
- **Correção proposta:** gravação agrupada (debounce de 500 ms com flush no `encerrar()`) e JSON sem indentação. Persistir na hora só as mudanças críticas (pausa, sessionId), que já têm `emit("persistir")` próprio.
- **Teste de aceite:** com 20 agentes e 100 `registrar` em 1 s, no máximo 3 gravações de `estado.json`. Depois de `encerrar()`, o arquivo deve conter a última entrada.

### R5-08: `/api/jarvis/estado` 2,6 vezes mais lento: cofre do Windows e disco consultados a cada chamada

- **Severidade: BAIXA.**
- **Estado: CONFIRMADO.**
- **Onde:** `src/jarvis/montagem.ts:54-61`. `estado()` chama `lerChaveDeepSeek()` (`@napi-rs/keyring`, síncrono, Gerenciador de Credenciais), mais `existsSync` dos arquivos dos modelos e `readFileSync` do `voz.json` (`preferencias()`). `avisar()` chama `estado()` a cada evento de progresso de download, e `impedimento()` lê o cofre a cada fala (`montagem.ts:166`).
- **Medição:**
  ```
  api/estado        n=2000 c=50 p50=13.23ms p95=34.24ms p99=70.47ms  rps=2808
  api/jarvis/estado n=2000 c=50 p50=63.50ms p95=91.20ms p99=175.36ms rps=716
  ```
- **Correção proposta:** guardar em memória `temChaveDeepSeek` (atualizar no POST `/api/jarvis/chave`) e as preferências (atualizar no POST de preferências). Os modelos só mudam ao baixar.
- **Teste de aceite:** `lat.mjs 4805 api/jarvis/estado 2000 50` deve dar p50 ≤ 1,5× o p50 de `/api/estado`.

### R5-09: pacote de 1,2 GB, quase todo de binários dos motores; vozes não usadas ficam no disco

- **Severidade: BAIXA.** A escolha de embutir os motores é deliberada (funciona sem instalar nada). Ainda assim, merece registro.
- **Estado: CONFIRMADO.**
- **Medição:**
  ```
  release/win-unpacked 1.2G; app.asar 2.5M; app.asar.unpacked 836M
  @openai/codex-win32-x64 480M  (codex.exe 371.7 MB, codex-code-mode-host.exe 79.1 MB, codex-windows-sandbox-setup.exe 19.4 MB)
  @anthropic-ai/claude-agent-sdk-win32-x64 327M (claude.exe 342.4 MB)
  sherpa-onnx-win-x64 23M; uiohook-napi 1.3M (inclui prebuilds darwin/linux)
  codefuse.exe 249.8 MB; locales 1.3M (electronLanguages já filtra)
  instalador: codefuse Setup 1.0.0.exe 350.3M
  ```
  As exclusões do `electron-builder.yml` (React, Radix etc.) funcionam: o `app.asar` tem 2,5 MB. Modelos: `data/modelos` 855 MB no repo (6 vozes = 218 MB); `%APPDATA%\Painel Claude\modelos` 641 MB.
- **Correção proposta:** verificar se `codex-code-mode-host.exe` e `codex-windows-sandbox-setup.exe` são necessários no modo `app-server` usado (são 98 MB). Excluir `uiohook-napi/prebuilds/{darwin,linux}*` (cerca de 1 MB, só por limpeza). Na troca de voz (`fala.trocarVoz`), oferecer apagar a voz anterior. Disco de `data/`: limitado (log em 30 por agente em `estado.json`, histórico do Jarvis em 60 mensagens em `cerebro.ts:304-312`, sem arquivo de log). Isso está ok.
- **Teste de aceite:** o instalador deve cair pelo menos 30 MB se os dois executáveis forem dispensáveis, e um turno Codex continuar funcionando no app empacotado.

### R5-10: binários sem assinatura e Smart App Control ligado: a janela não abre

- **Severidade: MÉDIA** (operacional). A contingência de 20 s abre o navegador e o produto segue funcionando. Mesmo assim, toda instalação numa máquina com Smart App Control (SAC) ligado nasce degradada, e o `uiohook` e o `keyring` também não têm assinatura.
- **Estado: CONFIRMADO** (só leitura de eventos e assinaturas).
- **Medição:**
  ```
  Get-MpComputerStatus SmartAppControlState: On ; CI\Policy VerifiedAndReputablePolicyState: 1
  CodeIntegrity 3077 (05/11 21:58 e 22:56): codefuse.exe attempted to load ...\win-unpacked\ffmpeg.dll that did not meet the Enterprise signing level requirements
  Get-AuthenticodeSignature: codefuse.exe NotSigned; ffmpeg.dll NotSigned; onnxruntime.dll, sherpa-onnx*.dll/.node NotSigned;
    uiohook-napi.node NotSigned; keyring.win32-x64-msvc.node NotSigned; claude.exe Valid (Anthropic); codex.exe Valid (OpenAI)
  ```
  Não abri o Electron (ele mostra janela, bandeja e diálogos e instala o gancho global de teclado na sessão do usuário). O tempo de subida do app não foi medido. O do servidor equivalente foi 1,3–1,7 s.
- **Impacto:** com o SAC ligado, além do `ffmpeg.dll`, as DLLs nativas da voz (onnxruntime) e do cofre podem ser bloqueadas no processo principal. Isso não está confirmado: não houve evento 3077 para elas no log lido.
- **Correção proposta:** assinatura Authenticode de todo o pacote (`win.signtoolOptions`/`azureSignOptions` no electron-builder, assinando também `asarUnpack`). Enquanto isso não existir, documentar no README e manter o aviso.
- **Teste de aceite:** com o SAC ligado, um app recém-instalado abre a janela em < 5 s, sem eventos 3077 novos no `Microsoft-Windows-CodeIntegrity/Operational`.

### R5-11: BOM UTF-8 em `perfis.json`/`projetos.json` impede a subida

- **Severidade: BAIXA.** A edição manual não é o caminho previsto (a UI grava), mas o Bloco de Notas e o PowerShell 5.1 (`Set-Content -Encoding utf8`) gravam com BOM.
- **Estado: CONFIRMADO** (aconteceu por acidente na montagem do meu teste).
- **Onde:** `src/config.ts:99` (`JSON.parse(readFileSync(arquivo,"utf8"))`, sem tirar o BOM).
- **Medição:**
  ```
  Exceção não tratada: SyntaxError: Unexpected token '﻿', "﻿[{"id":"c"... is not valid JSON
      at lerConfig (src/config.ts:99:22) ... at servidor.ts:35:16
  escutando 4805: False   (o processo saiu)
  ```
- **Correção proposta:** `readFileSync(...).replace(/^\uFEFF/, "")` em `lerConfig`, `lerConfigVoz` e `lerEstadoSalvo` (uma linha em cada).
- **Teste de aceite:** `config.test.ts` com um arquivo que começa por `\uFEFF` deve devolver a lista normal.

### R5-12: o app instalado não grava log em arquivo

- **Severidade: BAIXA** (operabilidade). Os `console.error` do servidor no processo do Electron empacotado não ficam em nenhum lugar. Medições como as deste relatório só são possíveis rodando o servidor à parte.
- **Estado: CONFIRMADO** por leitura: não há `createWriteStream` de log em `electron/main.ts`, e `%APPDATA%\Painel Claude\` não tem `.log`.
- **Correção proposta:** redirecionar `console.*` para `<userData>\logs\codefuse.log`, com rotação simples (por exemplo 2 arquivos de 5 MB) e sem conteúdo de credenciais (regra 3). Ou seja, os mesmos textos de hoje, que já evitam a chave.
- **Teste de aceite:** depois de abrir e fechar o app, o arquivo existe e tem a linha "Painel em http://localhost:4777". Depois de 20 MB de mensagens forçadas, a pasta tem ≤ 10 MB.

---

## Itens verificados sem achado

- **Bind:** `Get-NetTCPConnection -State Listen -LocalPort 4805` retornou `127.0.0.1 4805 54752`, e na porta 4777 `127.0.0.1 4777 48132`. Não há escuta em 0.0.0.0 nem em ::.
- **Polling:** o único `setInterval` do servidor é o do login (`gestao-login.ts:105`, 2 s, `existsSync` de um arquivo, `unref`, para em 10 min ou no fim da janela). O custo é desprezível. O painel tem um `setInterval` de 30 s só para o relógio. A CPU ociosa medida foi 0,000–0,063 s em 10–30 s.
- **Chamadas síncronas pesadas no caminho de requisição:** não há `spawnSync`/`execSync` (o `taskkill` virou assíncrono em `fe5fa62`). Os `readFileSync` ficam em leituras pontuais de config. `readdirSync` recursivo em `acharConversa` (`codex.ts:78`) só roda na troca de conta.
- **WebSocket de estado:** 200 clientes `/ws` abertos em 138 ms, +6 MB, sem efeito na latência (p95 3,15 ms). O `transmitir` agrupa as mudanças de um mesmo ciclo (`setImmediate`, `servidor.ts:62-70`).
- **Disco de `data/`:** limitado (ver R5-09). Os downloads usam `.part` e pasta temporária. Não encontrei arquivo de log nem histórico crescendo sem fim.
- **Fechamento dos workers de voz:** `encerrar()` descarrega a fala. O transcritor não é descarregado em `encerrar()` (`montagem.ts:176-178` não o inclui), mas, como é worker, morre com o processo.

## Observação fora do escopo do app

- Encontrei um `tsx --test src/sessoes.test.ts` (bash 26672, node 36152 e 17656) rodando desde 05/11 10:48, com o processo pai já morto. Parece uma execução de teste que travou e ficou órfã (privada de 99 MB). Não é meu e não mexi nele. Vale conferir se algum teste de `sessoes` não encerra (timer sem `unref` ou processo filho).

## O que medi

Memória e CPU do servidor sem voz, com voz, ociosa e sob transcrição e síntese reais. Latência de `GET /api/estado`, `/api/jarvis/estado` e da página, com 1 e 50 clientes em paralelo. Carga de 200 clientes `/ws` e de 1/20/100 clientes `/ws-voz`. Vazamento por alternância do microfone. Processos filhos de um turno Codex e de um turno Claude (sem login). Sobrevivência de netos ao matar o pai Node. Custo de `salvarEstado`. Bind. Tamanho do pacote, dos modelos e de `data/`. Assinaturas dos binários. Eventos do Code Integrity. Processo do app instalado (somente leitura).

## O que não medi, e por quê

- **Subida do app Electron e comportamento real com SAC:** não abri o Electron. Ele mostra janela, bandeja e diálogo, pode abrir o navegador e instala o gancho global de teclado na sessão do usuário. Medi só o servidor equivalente e li os eventos.
- **Turnos reais, aborto no meio de um turno e órfãos de claude.exe/codex.exe com ferramentas rodando:** exigem login, o que é proibido. O mecanismo foi comprovado à parte (R5-05).
- **`agy acp` (Antigravity):** não há conta nem binário configurado. Só li o código (`acp.ts:88-95` mata a árvore).
- **Microfone real e escuta contínua por horas:** sem áudio de microfone, usei áudio sintetizado. O efeito da TV ou de uma conversa no ambiente é extrapolação do custo por trecho.
- **Cérebro DeepSeek:** chamada paga, fora de escopo.
- **Tamanhos de memória dos motores do codefuse:** usei claude.exe/codex.exe de outras ferramentas já em execução como referência (R5-06).

## Parecer

**Bloqueadores: sim, um.** O **R5-01** (vazamento de 8–12 MB de memória nativa a cada vez que o microfone liga, sem devolução) precisa ser corrigido antes de distribuir. É acionado por um gesto comum (atalho de pausar e retomar, reconexão do `/ws-voz`) num processo feito para ficar dias na bandeja. A correção é pequena: reaproveitar o `Vad` em vez de recriá-lo.

Recomendado antes de distribuir, sem bloquear: R5-03 (adiar o carregamento dos 0,8 GB de modelos), R5-02 (teto de conexões `/ws-voz`), R5-05 (matar a árvore do Codex e no `encerrar()`) e R5-10 (assinatura do pacote). Os demais são melhorias.

Scripts de medição usados (fora do repo, na pasta temporária da sessão): `lat.mjs`, `voz.mjs`, `ws.mjs`, `alternar.mjs`, `arvore.mjs`, `grava.ts`.
