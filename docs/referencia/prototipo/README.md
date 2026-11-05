> Protótipo de referência criado durante a conversa e testado com uma sessão real. A versão definitiva segue o `docs/PRD.md` do repositório, com o painel em React. Use este código como referência de lógica.

# Painel Claude

Um painel único para acompanhar e conversar com vários projetos do Claude Code ao mesmo tempo, no Windows. Cada projeto roda como uma sessão do Claude Agent SDK (o mesmo motor do Claude Code) usando o seu login OAuth da assinatura. Várias contas ficam logadas ao mesmo tempo, cada uma num perfil, e você escolhe manualmente qual conta cada projeto usa.

## O que esta versão (fase 1) faz

- Um card por projeto: status, conversa, ferramentas usadas e uso da conta.
- Enviar mensagens para qualquer projeto sem abrir o VS Code.
- Aprovar ou negar comandos (Bash etc.) direto no card. Edições de arquivo são aceitas automaticamente.
- A conversa de cada projeto é salva e retomada mesmo se você fechar o painel.
- Perfis de conta: todas logadas ao mesmo tempo, troca manual pelo seletor "Conta" do card (o histórico da conversa é levado junto).
- Quando a conta de um projeto atinge o limite, o projeto fica "Pausado (limite)" e retoma sozinho, na mesma conta, quando o limite renova.
- Avisos falados e notificação do Windows quando um projeto termina, dá erro ou pede permissão.

## Requisitos

- Windows 10/11
- Node.js 20 ou mais novo
- Claude Code instalado (`claude` funcionando no terminal) e Git for Windows

## Instalação

```powershell
cd painel-claude
npm install
```

### 1. Configure as contas

Edite `config\perfis.json`. Cada perfil é uma pasta separada onde fica o login daquela conta:

```json
[
  { "id": "pessoal", "nome": "Pessoal", "pasta": "%USERPROFILE%\\.claude-pessoal" },
  { "id": "empresa", "nome": "Empresa", "pasta": "%USERPROFILE%\\.claude-empresa" }
]
```

Faça o login em todas de uma vez (abre o navegador uma vez por conta):

```powershell
.\scripts\login-perfis.ps1
```

Se o PowerShell bloquear o script, rode antes: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

Para conferir: `.\scripts\login-perfis.ps1 -Status`. Para refazer o login de uma conta: `.\scripts\login-perfis.ps1 -Perfil empresa`.

> Dica: se o navegador já estiver logado no claude.ai com outra conta, faça cada login numa janela anônima para não misturar.

### 2. Configure os projetos

Edite `config\projetos.json`:

```json
[
  { "id": "loja", "nome": "Loja virtual", "pasta": "C:\\dev\\loja", "perfil": "pessoal", "prioridade": 1 }
]
```

`prioridade` define a ordem dos cards (1 aparece primeiro).

### 3. Rode

Clique duas vezes em `iniciar.cmd`, ou:

```powershell
npm start
```

e abra http://localhost:4777.

## Usando o plugin do VS Code com um perfil

O plugin usa a pasta padrão de configuração. Para abrir o VS Code com outra conta:

```powershell
.\scripts\vscode-com-perfil.ps1 -Perfil empresa -Pasta C:\dev\financeiro
```

Evite usar o mesmo projeto ao mesmo tempo no painel e no VS Code; são duas conversas diferentes mexendo nos mesmos arquivos.

## Como funciona

```
config\perfis.json   -> contas (uma pasta CLAUDE_CONFIG_DIR por conta)
config\projetos.json -> projetos, pasta e conta de cada um
src\servidor.ts      -> servidor local (HTTP + WebSocket) na porta 4777
src\sessoes.ts       -> uma sessão do Agent SDK por projeto: fila, permissões, pausa por limite
src\perfis.ts        -> ambiente de cada conta, status de login, cópia do histórico na troca
public\index.html    -> o painel
data\estado.json     -> ID da conversa de cada projeto (criado automaticamente)
```

Pontos importantes:

- Ao iniciar cada sessão, o painel remove `ANTHROPIC_API_KEY` do ambiente. Se essa variável existisse, ela teria prioridade sobre o login da assinatura e a cobrança iria para pagamento por token.
- O teste "logado / sem login" procura `.credentials.json` na pasta do perfil, que é onde o Claude Code guarda o login no Windows.
- O servidor só escuta em `127.0.0.1`, então não fica acessível por outras máquinas da rede.

## Sobre as contas

A troca de conta é sempre manual, pelo seletor do card. Ter contas separadas por finalidade (pessoal, empresa, cliente) é o uso pensado aqui. Usar contas em rodízio para continuar trabalhando depois que o limite de uma acaba pode violar os termos da Anthropic e levar ao bloqueio das contas. Quando o limite acaba, o caminho seguro é esperar a retomada automática, ativar créditos de uso extra na própria conta ou usar uma chave de API no projeto.

## Próximas fases

- Fase 2: hooks do Claude Code para projetos abertos fora do painel, modo de cobrança por chave de API por projeto, priorização quando o uso da conta estiver alto.
- Fase 3: comandos por voz (atalho global, transcrição, roteamento para o projeto certo) e fila de atenção falada.
- Fase 4: app de bandeja com Electron.
