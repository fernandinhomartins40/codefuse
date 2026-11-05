# Painel Claude

Painel local para Windows que controla vários projetos do Claude Code numa tela só. Cada projeto roda como uma sessão do Claude Agent SDK, com a conta (perfil) que você escolher.

Especificação em `PRD.md`, decisões em `CONTEXTO-CONVERSA.md`, referência visual em `design/proposta-visual.html`. O protótipo antigo está em `prototipo-referencia/` só como referência.

## Requisitos

- Windows 10/11, Node.js 20+, Git for Windows
- Claude Code instalado e o comando `claude` disponível no PowerShell (para o login dos perfis)

## Configurar

1. `config/perfis.json`: uma entrada por conta. Cada `pasta` vira o `CLAUDE_CONFIG_DIR` daquela conta.
2. `config/projetos.json`: um projeto por entrada, com `pasta`, `perfil` e `prioridade` (1 aparece primeiro).
3. Faça o login de cada conta:

```powershell
.\scripts\login-perfis.ps1           # loga os perfis sem login
.\scripts\login-perfis.ps1 -Status   # mostra quem está logado
.\scripts\login-perfis.ps1 -Perfil empresa   # refaz o login de um perfil
```

Use uma janela anônima do navegador ao logar a segunda conta, para não reaproveitar a sessão da primeira.

## Rodar

- Dois cliques em `iniciar.cmd`: instala, compila o painel se faltar e abre http://localhost:4777.
- Ou: `npm install`, `npm run build`, `npm start`.
- Desenvolvimento: `npm run dev` (servidor e painel com recarga). Checagem: `npm run check`. Testes: `npm test`.

Para abrir o VS Code com uma conta específica: `.\scripts\vscode-com-perfil.ps1 -Perfil empresa -Pasta C:\dev\financeiro`.

## Como funciona

- **Contas.** Todas ficam logadas ao mesmo tempo, cada uma na sua pasta. A troca de conta de um projeto é sempre manual, no cabeçalho do projeto aberto, só com o projeto parado. A conversa é copiada para a conta nova.
- **Limite.** Quando a conta de um projeto atinge o limite, o projeto fica "Pausado" e retoma sozinho na mesma conta 1 minuto após a renovação. O painel nunca troca de conta sozinho. Para seguir antes, ative créditos extras na própria conta.
- **Cobrança.** Cada sessão roda sem `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` e `CLAUDE_CODE_OAUTH_TOKEN`, então usa a assinatura mesmo que essas variáveis existam no sistema.
- **Permissões.** Edições de arquivo são aceitas sozinhas. Comandos e outras ferramentas pedem Permitir ou Negar no painel.
- **Segurança.** O servidor escuta só em `127.0.0.1`. O painel nunca lê as credenciais; só verifica se `.credentials.json` existe.

## Atalhos

| Tecla | Ação |
| --- | --- |
| Ctrl 1–9 | Abre o projeto da posição |
| Ctrl K | Busca projeto |
| Enter | Aprova o primeiro pedido pendente |
| Esc | Nega o pedido em foco |
| Ctrl . | Para o projeto aberto |

## Cuidados

- Não abra o mesmo projeto no painel e no VS Code ao mesmo tempo: são duas conversas editando os mesmos arquivos.
- Uso pessoal, na sua máquina, com as suas contas.
