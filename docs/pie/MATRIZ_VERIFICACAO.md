# Matriz de verificação

O R4 montou a matriz por requisito (RF-01 a RF-20 do `docs/PRD.md`) em `BANCA_R4_QUALIDADE.md`, sobre o commit `df89fb5`. Os requisitos ficaram assim:

| Estado | Requisitos |
|---|---|
| VERIFICADA | 7 |
| PARCIAL | 9 |
| IMPLEMENTADA, NÃO VERIFICADA | RF-09 (motor Claude), RF-13, RF-20, mais a parte web de RF-14 e RF-19 |
| FALHA REPRODUZIDA | 0 |

Dos 10 critérios de aceite da fase 1, 3 estavam comprovados.

Estes itens mudaram de estado depois do lote de correção. As provas abaixo foram feitas nesta auditoria:

| Item | Antes | Depois | Prova |
|---|---|---|---|
| Login pela tela (RF-04) | FALHA REPRODUZIDA (usuário e Auditor-Chefe, antes de `df89fb5`) | PARCIAL | No `codefuse.exe` a janela aparece, o navegador abre e cancelar fecha a janela. O login não foi feito até o fim. |
| Erro de conta sem login | FALHA (texto cru em inglês, sem saída) | VERIFICADA | `codefuse.exe` e cliques do Playwright (F4) |
| Pausa por limite sem horário | FALHA (sem retomar) | VERIFICADA por teste | `sessoes.test.ts` (R3-03) |
| Ligar e desligar o microfone | FALHA (vazamento) | VERIFICADA | 200 alternâncias, +2 MB |

Os demais itens da matriz do R4 continuam valendo para o commit atual.
