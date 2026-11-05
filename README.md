# Painel Claude

Painel local para Windows que controla vários projetos do Claude Code numa tela só. Cada projeto roda como uma sessão do Claude Agent SDK, com a conta (perfil) que você escolher.

Especificação em `docs/PRD.md`, decisões em `docs/CONTEXTO-CONVERSA.md`, referência visual em `docs/design/proposta-visual.html`. O protótipo antigo está em `docs/referencia/prototipo/` só como referência.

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
- **Limite.** Quando a conta de um projeto atinge o limite, o projeto fica "Pausado" e retoma sozinho na mesma conta 1 minuto após a renovação. O painel nunca troca de conta sozinho. Para seguir antes, ative créditos extras na própria conta ou use uma chave de API no projeto.
- **Cobrança.** Cada sessão roda sem `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` e `CLAUDE_CODE_OAUTH_TOKEN`, então usa a assinatura mesmo que essas variáveis existam no sistema. A exceção é o modo API de um projeto (abaixo).
- **Prioridade.** Com o uso de uma conta em 80% ou mais, os projetos dessa conta com prioridade menor ficam "Em espera": o turno em andamento termina, mas a próxima mensagem só começa quando o uso cair abaixo de 80% ou a conta renovar. O botão "Rodar mesmo assim" libera o projeto até o uso cair e subir de novo. A conta nunca muda. Projetos em modo API não entram nessa conta nem no indicador de uso.
- **Permissões.** Edições de arquivo são aceitas sozinhas. Comandos e outras ferramentas pedem Permitir ou Negar no painel.
- **Segurança.** O servidor escuta só em `127.0.0.1`. O painel nunca lê as credenciais; só verifica se `.credentials.json` existe.

## Sessões abertas no VS Code (hooks)

O painel recebe os hooks `Stop` e `Notification` do Claude Code em `POST /api/hooks`. Quando a pasta da sessão é a pasta de um projeto, o projeto mostra "Sessão aberta no VS Code" com a última mensagem e o painel avisa. Sessões em pastas que não são projetos são ignoradas, assim como as sessões do próprio painel.

```powershell
.\scripts\instalar-hooks.ps1                  # instala em todos os perfis
.\scripts\instalar-hooks.ps1 -Perfil empresa  # só num perfil
.\scripts\instalar-hooks.ps1 -Padrao          # também em %USERPROFILE%\.claude
.\scripts\instalar-hooks.ps1 -Remover         # desfaz
```

O script faz backup do `settings.json` (`settings.json.bak-<data>`), não duplica e preserva os hooks que já existem. Com o painel fechado, o hook sai em silêncio. Reabra as sessões do VS Code depois de instalar.

## Cobrança por projeto (chave de API)

No menu "⋯" do projeto, "Cobrança" alterna entre a assinatura da conta e uma chave de API. A chave fica no Gerenciador de Credenciais do Windows (`Painel Claude`, `api:<projeto>`), nunca em arquivo, log ou na tela. O modo fica em `cobranca` no `config/projetos.json`. Só em modo API a sessão recebe `ANTHROPIC_API_KEY`, lida na hora de cada turno. Mude a cobrança com o projeto parado.

## Voz

Segure Ctrl Espaço (ou o microfone ao lado do campo de mensagem) e fale: "no financeiro, roda os testes". A transcrição é local, com o modelo Parakeet em `data/modelos`; na primeira vez o painel oferece "Baixar modelo de voz (~490 MB)". Com o nome do projeto no início, o envio é imediato. Sem o nome, o Haiku decide pelo perfil fixo de `config/voz.json` (`{ "perfilRoteador": "<id>" }`; padrão: o primeiro perfil logado). Na dúvida, o painel pergunta "Para qual projeto?" e a próxima fala responde. Também entende "permitir", "negar", "parar", "status" e "próximo".

Os projetos que precisam de você são falados um por vez, por prioridade; "próximo" (falado ou clicado) passa para o seguinte. Depois de 20 minutos sem uso, ao voltar aparece um resumo do que mudou. O microfone do topo só liga e desliga os avisos falados.

## Atalhos

| Tecla | Ação |
| --- | --- |
| Ctrl 1–9 | Abre o projeto da posição |
| Ctrl K | Busca projeto |
| Enter | Aprova o primeiro pedido pendente |
| Esc | Nega o pedido em foco |
| Ctrl . | Para o projeto aberto |
| Ctrl Espaço | Segura para falar |

## Cuidados

- Não abra o mesmo projeto no painel e no VS Code ao mesmo tempo: são duas conversas editando os mesmos arquivos.
- Uso pessoal, na sua máquina, com as suas contas.
