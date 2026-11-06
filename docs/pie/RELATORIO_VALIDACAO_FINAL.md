# Relatório de validação final

Data: 2026-11-06. Commits do lote: `df89fb5` (login visível, antes da banca), `1999fbe` (voz e Jarvis), `32a9b6d` (motores e login), `0616b47` (sessões e dados), `ca0ae26` (painel). Ambiente: Windows 11 Pro 10.0.26200, Node 24.21, Smart App Control ligado.

## Execução das correções

Quatro agentes de correção em paralelo, cada um com arquivos exclusivos (F1 voz/Jarvis, F2 sessões/dados, F3 motores/login, F4 painel), sem commits próprios. O Auditor-Chefe revisou os pontos de risco, ajustou o recado sem chave (C-20, `src/jarvis/montagem.ts:15`) e fez os commits por módulo.

## Comandos executados pelo Auditor-Chefe (saída real)

| Verificação | Resultado |
|---|---|
| `npm run check` (3 tsconfig) | 0 erros |
| `npm test` | 134 testes, 134 passaram, 0 falharam, 0 pulados (eram 116 antes do lote) |
| C-01 no servidor real (porta 4810, modelos reais, `alternar.mjs`: liga microfone, 1 s de ruído, desliga) | Memória privada 886 MB → 888 MB após 100 alternâncias → 888 MB após 200 → 888 MB 30 s depois. Antes (R5-01): +817 MB em 100. |
| C-09 no servidor real (`limite.mjs`, 6 conexões ao /ws-voz) | Conexões 0–3 abertas; 4 e 5 fechadas com código 1013; `GET /api/estado` 200 em 70 ms com 4 abertas (antes: 11,25 s com 100). |
| C-26: apagar chave inexistente no cofre real (id `pie-inexistente-zz9`) | Devolve `false` sem lançar: remover projeto sem chave não falha. |
| `npm run dist` | `release\codefuse Setup 1.0.0.exe`, 350,3 MB |
| `codefuse.exe` empacotado (porta 4799, dados temporários): conta Claude sem login + projeto + mensagem "oi" pela API | Status `erro`, texto "Conta Claude sem login. Clique em Entrar na conta."; sem "Not logged in" no log. |
| `codefuse.exe`: `POST /api/perfis/teste-exe/login` | `claude.exe auth login` rodando; janela nova do Windows Terminal visível; aba "Claude" aberta no Chrome. |
| `codefuse.exe`: cancelar login | `{"ok":true,"cancelado":true}`; processos de login: 1 → 0. |

Verificações feitas pelos agentes de correção (relatadas, com comandos nos relatórios deles): aspas tipográficas antes/depois no PowerShell real (C-13); `Start-Process -PassThru` + `WaitForExit` sai em 7,3 s contra 33,4 s do `-Wait` (C-25); cliques reais em Playwright para C-02, C-16 a C-21 (F4); 60/60 testes de voz e Jarvis com modelos reais (F1); carregamento sob demanda: 83 MB sem escuta contínua, 811 MB com ela (C-10).

## Situação do plano

- **Corrigidos e verificados:** C-00, C-01, C-02, C-03, C-04, C-05, C-06, C-07, C-08, C-09, C-10, C-12, C-13, C-14, C-15, C-16, C-17, C-18, C-19, C-20, C-21, C-22, C-23, C-25, C-26.
- **Corrigido, verificado só em parte:** C-11 (prazo e erro de escrita testados com Codex falso; matar a árvore de um codex.exe real com netos exige login). C-24 (só por grep no build).
- **Adiados ou aceitos:** C-27 a C-37, com motivo em `PLANO_MESTRE_AUDITORIA.md`.

## Riscos residuais

1. **Login real até o fim não comprovado.** A janela abre e o navegador vai para a página da Claude, mas ninguém completou o login, então não está provado que a conta passa a "Conectada". Codex e Antigravity usam a mesma janela; suas janelas reais não foram abertas nesta validação.
2. **Nenhum turno real com conta logada** nas três IAs (exige login e consome limite).
3. **Smart App Control:** com ele ligado, a janela do app não abre (ffmpeg.dll sem assinatura); o app abre o painel no navegador. Só certificado de assinatura resolve (custo, decisão do usuário).
4. **Jarvis (C-12):** a checagem de pedido é por lista de verbos; não entende negação ("não aprova" passa). Marcado com `shortcut:` no código. Sem teste com o DeepSeek real.
5. **Escuta contínua ligada por padrão** mantém os modelos (~800 MB) carregados desde a subida.
6. **Sem teste ofensivo de injeção de comandos** (o revisor original foi interrompido pelo filtro do provedor do modelo).
7. **Painel web sem suíte automática**; verificado só por cliques de Playwright feitos nesta auditoria.
8. **Instalado na máquina continua o "Painel Claude" antigo**, com o defeito de login. É preciso instalar o novo `codefuse Setup 1.0.0.exe`.

## Veredito final

**NÃO COMPROVADO.**

- Os bloqueadores confirmados foram corrigidos e verificados no servidor e no app empacotados: vazamento de memória (C-01), login invisível (C-00) e erro de conta sem login sem saída (C-02).
- Não resta bloqueador conhecido no escopo testado.
- A aprovação exige provas que esta auditoria não pôde produzir sem as contas reais do usuário: login completo e um turno real em cada IA. Pelo critério do protocolo, faltam evidências obrigatórias. O veredito não é REPROVADO, porque nenhuma falha essencial segue reproduzida.

**Para virar APROVADO:** instalar o novo instalador, entrar numa conta de cada IA, mandar uma mensagem real em cada uma e confirmar o pedido de permissão (Permitir/Negar). Se esses quatro passos funcionarem, os riscos 1 e 2 caem.
