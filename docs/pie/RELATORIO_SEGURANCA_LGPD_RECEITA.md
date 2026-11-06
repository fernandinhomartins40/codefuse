# Relatório de segurança, LGPD e receita

O parecer completo está em `BANCA_R1_SEGURANCA.md`. A revisão foi defensiva: leitura de código e configuração, mais testes funcionais contra um servidor local. O revisor original foi interrompido pelo filtro de segurança do provedor do modelo, então **não houve teste ofensivo de injeção de comandos**.

**O que R1 e R4 comprovaram:**
- As 4 regras do CLAUDE.md são cumpridas.
- O servidor escuta só em 127.0.0.1.
- Pedidos com Origin ou Host estranho recebem 403, e conexões WebSocket nessas condições são destruídas.
- `npm audit --omit=dev` acusa 0 vulnerabilidades.
- No Electron, `contextIsolation` e `sandbox` estão ligados, e o preload expõe só `escolherPasta`.

**Corrigidos neste lote:**
- C-06: "sim" dito por voz aprovava o pedido de qualquer projeto.
- C-07: edições em `.git/hooks`, `.claude/` e `.codex/` eram aprovadas sem pedir.
- C-08: o ambiente das sessões herdava as variáveis do Claude Code e as URLs base.
- C-12: o Jarvis agia sem pedido explícito do usuário.
- C-26: a chave de API de um projeto removido ficava no cofre.

**Receita e limites:**
- Não há pagamentos. Os recursos com custo são os limites das contas de IA do usuário e a chave do DeepSeek.
- Não existe troca automática de conta (regra 1).
- Ponto aberto: o Jarvis não tem teto de gasto com o DeepSeek (adiado).

**LGPD e privacidade (C-35, risco aceito):**
- Ficam em disco, em texto puro, `data/jarvis.json` (até 60 falas) e `data/estado.json` (até 30 linhas de log por agente).
- O áudio não sai da máquina.
- Vão para o DeepSeek o texto das falas, nomes de pastas e trechos do log dos agentes.
- Esta é uma avaliação técnica, não uma declaração de conformidade jurídica.

**Adiados:**
- C-28: o Claude carrega as configurações do próprio projeto.
- C-29: os modelos de voz não têm verificação de hash.
- C-30: o login do Antigravity.
- C-36: a política de segurança de conteúdo (CSP).
