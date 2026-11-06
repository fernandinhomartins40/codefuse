# Contestações e conflitos — Auditor-Chefe

Data: 2026-11-06. Commit auditado: `df89fb5` (branch `fase-1`). Ambiente: Windows 11 Pro 10.0.26200, Node 24.21, máquina do desenvolvedor.

## Independência das revisões

Os cinco revisores rodaram como subagentes separados, com o mesmo contexto inicial, portas e pastas de dados próprias (4801, 4802, 4804, 4805; R3 só estático) e proibição de ler os pareceres uns dos outros. Usam o mesmo modelo: **não há independência de modelo**, só de contexto.

O R1 original foi interrompido pelo filtro de segurança do provedor do modelo enquanto testava a montagem do script de login com aspas tipográficas. Foi reconvocado com escopo defensivo (leitura de código, configuração e testes funcionais simples, sem cargas de ataque). **Limite:** não houve teste ofensivo de injeção de comandos nesta auditoria.

## Conflitos e como foram resolvidos

| # | Conflito | Verificação direcionada | Conclusão |
|---|---|---|---|
| K1 | R4 diz que a mensagem sem login "voltou com o erro claro"; R2 viu `Not logged in · Please run /login` cru, em inglês. | Leitura de `src/motores/claude.ts:61-77`: o texto do assistente é repassado como está (linha 65) e o resultado final é traduzido para `MSG_SEM_LOGIN` (linha 76). | Os dois estão certos: a conversa mostra as duas linhas. Achado consolidado C-02, CONFIRMADO. |
| K2 | R4 diz "o login real funciona" (janela visível); o usuário relatou que o login não abria o navegador. | Reprodução do Auditor-Chefe antes da auditoria: `cmd /c start` com `windowsHide` abria a janela invisível (3 processos de login órfãos achados). Corrigido em `df89fb5`, validado no `codefuse.exe` empacotado. | Defeito real até `df89fb5`; o R4 testou depois da correção. O app instalado que o usuário usou (Painel Claude antigo) continua com o defeito. |
| K3 | R3-09 mede 7,7 ms por gravação do `estado.json`; R5-07 mede 5,5 ms. | Cargas diferentes (10×3 contra 20 agentes, máquinas com carga variável). | Mesmo achado, ordem de grandeza coerente. Consolidado em C-27, baixa. |
| K4 | R3-08 (HIPÓTESE) e R5-05 (FORTE INDÍCIO) sobre o Codex sem `taskkill /T`. | R5 demonstrou à parte que um neto sobrevive à morte do pai no Windows; código de `codex.ts` usa `proc.kill()`. | Consolidado em C-11 como FORTE INDÍCIO; corrigido por precaução (mudança igual à já usada em `acp.ts`). |
| K5 | R1-01 e R3-10 sobre o Jarvis escolher conta e aprovar permissões. | Leitura de `src/jarvis/ferramentas.ts` e `cerebro.ts`: só o prompt impede. | Consolidado em C-12, FORTE INDÍCIO (sem chamada real ao DeepSeek). |
| K6 | R4 viu `.claude-x` criado por acidente no seu teste (R4-10); R2 isolou `USERPROFILE`. | — | Não é conflito: o R4 não isolou `USERPROFILE`. Achado mantido (C-31, baixa). |

Nenhum conflito foi resolvido por votação.
