# Plano mestre da auditoria — achados consolidados

Commit auditado: `df89fb5`. Fontes: `BANCA_R1..R5`. Detalhes de reprodução, evidência e teste de aceite de cada achado estão no parecer de origem (coluna Origem).

Estados de comprovação: CONFIRMADO, FORTE INDÍCIO, HIPÓTESE. Situação: **corrigir** (lote desta auditoria), **adiado** (justificado), **aceito** (risco aceito com motivo).

## Lote de correção

| ID | Origem | Problema | Comprovação | Prioridade | Correção | Frente |
|---|---|---|---|---|---|---|
| C-00 | Usuário, Auditor-Chefe | Janela de login aberta invisível: navegador nunca abre | CONFIRMADO | Bloqueador | Start-Process visível (`df89fb5`, antes da auditoria) | já feito |
| C-01 | R5-01 | Cada ligação do microfone vaza 8–12 MB nativos (Vad nunca liberado); +817 MB em 100 vezes | CONFIRMADO | Bloqueador | Reaproveitar/liberar o Vad | F1 |
| C-02 | R2-01, R4-07 | Erro sem login aparece cru em inglês e sem botão Entrar perto | CONFIRMADO | Alta | Filtrar texto cru no motor; botão "Entrar na conta" no erro | F3+F4 |
| C-03 | R3-01 | Após aviso de limite, 2 turnos simultâneos no mesmo agente; o antigo não para | CONFIRMADO | Média | Um turno por agente | F2 |
| C-04 | R3-02, R3-13 | estado.json inválido lido como vazio e sobrescrito sem backup | CONFIRMADO | Média | Preservar arquivo corrompido; fsync antes do rename | F2 |
| C-05 | R3-03 | Pausa por limite sem horário: sem retomar, Parar apaga a fila, não persiste | CONFIRMADO | Média | Retomar na mesma conta; persistir | F2 |
| C-06 | R1-02, R3-05 | Voz: "sim" aprova pedido de qualquer projeto; frase com projeto inexistente vai ao único projeto | CONFIRMADO | Média | Só aprovar com um único pedido pendente | F1 |
| C-07 | R1-03 | Aprovação automática de edição aceita `.git/hooks`, `.claude/`, `.codex/`; não resolve links | FORTE INDÍCIO | Média | Pedir aprovação nesses diretórios; realpath | F3 |
| C-08 | R4-03, R1-08 | Sessões herdam CLAUDECODE/CLAUDE_CODE_* de quem iniciou o codefuse | FORTE INDÍCIO | Média | Remover variáveis herdadas | F3 |
| C-09 | R5-02 | /ws-voz sem limite; 100 conexões travam a API 11 s | CONFIRMADO | Média | Limite de conexões | F1 |
| C-10 | R5-03 | Modelos de voz (+770 MB) carregam mesmo sem uso de voz | CONFIRMADO | Média | Carregar sob demanda | F1 |
| C-11 | R5-05, R3-08 | Codex encerrado sem a árvore de processos, sem prazo na partida | FORTE INDÍCIO | Média | taskkill /T, timeout, stdin error | F3 |
| C-12 | R1-01, R3-10 | Jarvis executa ferramentas sensíveis sem confirmação; log de agente no contexto | FORTE INDÍCIO | Média | Exigir pedido explícito do usuário; marcar log como não confiável | F1 |
| C-13 | R1 (interrompido) | Aspas tipográficas no nome da conta quebram o script de login | a verificar | Baixa | Escapar ‘ ’ ‚ ‛ | F3 |
| C-14 | R5-11 | BOM UTF-8 no JSON impede a subida | CONFIRMADO | Baixa | Remover BOM na leitura | F2 |
| C-15 | R2-04 | Nomes de conta repetidos confundem a troca manual | CONFIRMADO | Média | Recusar duplicado | F2 |
| C-16 | R2-05 | Remover conta em um clique | CONFIRMADO | Média | Confirmação | F4 |
| C-17 | R2-02 | Erro do formulário escondido durante login | CONFIRMADO | Média | Mostrar erro | F4 |
| C-18 | R2-03 | Topo quebra com 4 contas | CONFIRMADO | Média | Compactar pílulas | F4 |
| C-19 | R2-06 | Campos do assistente recusam valores sem aviso | CONFIRMADO | Média | Corrigir campo e mensagem | F4 |
| C-20 | R2-07 | Recado sem chave aponta para o lugar errado | CONFIRMADO | Baixa | Ajustar caminho | F4 |
| C-21 | R2-09 | Projeto criado com conta sem login sem aviso | CONFIRMADO | Baixa | Aviso com Entrar | F4 |
| C-22 | R3-04 | Branch da cópia isolada por IA colide entre projetos do mesmo repo | CONFIRMADO | Baixa | Incluir id do projeto | F2 |
| C-23 | R4-08 | Fila parada depois de erro | CONFIRMADO | Baixa | Definir comportamento | F2 |
| C-24 | R4-11 | Notificação com título "Painel" | CONFIRMADO | Baixa | "codefuse" | F4 |
| C-25 | R4-04 | `Start-Process -Wait` espera o navegador aberto pelo login | CONFIRMADO | Baixa | Esperar só a janela | F3 |
| C-26 | R4-06 | Chave de API do projeto removido fica no cofre e é herdada | CONFIRMADO | Baixa | Esquecer ao remover | F2 |

## Adiados ou aceitos (com motivo)

| ID | Origem | Problema | Situação e motivo |
|---|---|---|---|
| C-27 | R3-09, R5-07 | estado.json regravado inteiro a cada linha de log (5–8 ms) | Adiado: custo medido baixo para o uso real. |
| C-28 | R1-04 | `settingSources` inclui `project`: repositório traz hooks/permissões próprias | Aceito: é o comportamento do Claude Code; o usuário escolhe as pastas. Registrar no README. |
| C-29 | R1-05 | Modelos de voz sem verificação de hash | Adiado: URLs fixas em HTTPS do GitHub; hash exige publicar valores de referência. |
| C-30 | R1-07 | Antigravity provavelmente não isola login por conta | Aceito como limite conhecido do `agy` (login no cofre do Windows). |
| C-31 | R4-10, R3-11 | Conta/agente removido deixa pasta e cópia isolada no disco | Adiado: apagar pastas do usuário é destrutivo; exige confirmação explícita na tela. |
| C-32 | R5-10 | Sem assinatura, com Controle Inteligente de Aplicativos a janela não abre | Bloqueado: certificado de assinatura tem custo; decisão do usuário. App abre o navegador como alternativa. |
| C-33 | R5-06, R4-11 | Limite de 6 sessões ativas do PRD não existe | Adiado: regra de produto; implementar exige definir o comportamento da fila. NÃO LOCALIZADA. |
| C-34 | R4-01, R4-02, R4-05, R4-09 | Lacunas de teste: servidor.ts, canUseTool, painel web, login real | Parcial: novos testes acompanham as correções; painel web segue sem suíte. |
| C-35 | R1-06, R1-10 | Dados enviados ao DeepSeek e históricos em texto puro sem retenção | Aceito e documentado: escolha do usuário; histórico limitado (60 falas, 30 linhas). |
| C-36 | R1-09 | Electron sem CSP | Adiado: risco baixo (conteúdo local, contextIsolation e sandbox ligados). |
| C-37 | R2-08, R2-10, R3-06, R3-07, R3-12, R3-14, R5-04, R5-08, R5-09, R5-12 | Itens menores de UX, scripts antigos, custo de CPU da escuta, log em arquivo | Adiados: baixa severidade; listados nos pareceres. |
