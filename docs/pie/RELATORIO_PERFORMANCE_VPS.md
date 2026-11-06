# Relatório de desempenho e infraestrutura

Não há VPS, containers nem banco de dados: o app roda localmente no Windows. As medições completas estão em `BANCA_R5_SRE.md`, e a revalidação em `RELATORIO_VALIDACAO_FINAL.md`.

| Métrica | Antes (R5, `df89fb5`) | Depois (Auditor-Chefe e F1) |
|---|---|---|
| Memória após alternar o microfone | +817 MB em 100 alternâncias, sem retorno | +2 MB em 200 alternâncias, estável 30 s depois |
| Conexões ao /ws-voz | sem limite; com 100, `GET /api/estado` levou 11,25 s | máximo de 4, a 5ª é fechada com 1013; `GET /api/estado` em 70 ms com 4 abertas |
| Memória na subida, escuta contínua desligada | ~824 MB (modelos sempre carregados) | 83 MB, com os modelos carregando ao ligar o microfone (medição da F1) |
| Memória na subida, escuta contínua ligada (padrão) | ~824 MB | 811 a 886 MB (mantido de propósito) |
| Latência de `GET /api/estado` com 1 cliente | p50 0,73 ms | não medida de novo |
| Tamanho do instalador | 350 MB | 350,3 MB |

Ficaram sem medição, como hipóteses:
- CPU da escuta contínua com microfone real (R5-04).
- Turnos simultâneos sem limite (C-33).
- Árvore de processos de um codex.exe real (C-11).
- Janela do Electron com o Smart App Control ligado: só os eventos 3077 foram lidos.
