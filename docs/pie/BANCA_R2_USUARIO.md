# Banca adversarial — R2 Usuário (Produto e UX)

Revisor R2 · branch `fase-1` · commit `df89fb5` · 2026-11-06

## Como testei

- Servidor de teste: `PORTA=4802 PAINEL_DADOS=%TEMP%\pie-r2\dados USERPROFILE=%TEMP%\pie-r2\home npx tsx src/servidor.ts`, depois de `npm run build`. Troquei `USERPROFILE` para as pastas de conta (`.claude-<id>`) serem criadas no temporário e não na pasta do usuário.
- Cliques reais com Playwright 1.64.1 (cache do npx) e Chromium headless, em 1400x900 e 900x700. Scripts no scratchpad da sessão. As capturas estão em `docs/pie/evidencias/r2/`.
- **Nenhuma janela de login abriu.** O Playwright interceptou `POST /api/perfis/*/login` e respondeu `{"exe":"fake"}`. O comando real só foi conferido com `?simular=1`.
- Uma mensagem real foi enviada a um projeto com conta sem login (`claude.exe`, `CLAUDE_CONFIG_DIR` vazio, sem chave de API no env). O SDK recusou por falta de login, então não houve chamada paga.
- O assistente foi testado sem chave do DeepSeek (`temChaveDeepSeek:false` no `/api/jarvis/estado`). O servidor recusou antes de chamar a API.
- Validações do servidor testadas também por `fetch` direto na API, do mesmo jeito que o painel chama.
- Ao final: matei a árvore do servidor que iniciei (PIDs 28992/51328/24268) e apaguei `%TEMP%\pie-r2`. Não mexi no 4777 (app instalado) nem no 4804 (de outro revisor).

## Achados

### R2-01 — Erro de login aparece cru em inglês e o botão sugerido é "Pedir para corrigir"
- **Severidade: Alta.** Este é o primeiro erro que todo usuário novo encontra. O botão sólido da tela manda "Corrija o erro e continue." para um agente que não consegue rodar, e não existe um botão "Entrar" ali.
- **Estado: CONFIRMADO** (clique real, `09-mensagem-sem-login.png`).
- **Local:** `src/motores/claude.ts:65` (o texto do SDK vira mensagem do assistente) e `web/src/components/ProjetoAberto.tsx:391-398` (botões do estado `erro`).
- **Passos:** crie uma conta Claude e cancele o login. Crie um projeto com essa conta, escreva "oi" e tecle Enter.
- **Observado:** a conversa mostra `Not logged in · Please run /login` e, abaixo, `Conta Claude sem login. Clique em Entrar na conta.` Em seguida aparecem os botões **Pedir para corrigir** (sólido) e **Ver log completo**. Perto do erro não há nenhum "Entrar". No seletor de conta a opção já marcada é "Pessoal (sem login — Entrar)", e escolher de novo a opção marcada não dispara `onChange`, então o login não abre (FORTE INDÍCIO pelo comportamento padrão do `<select>`). Sobram os botões "Entrar" do topo, um por conta e às vezes com nomes iguais (ver R2-04).
- **Esperado:** nada em inglês. No lugar de "Pedir para corrigir", um botão sólido **Entrar na conta Pessoal** que chama `onEntrar(a.perfil)`. O ideal é nem enviar o turno quando `logado === false` e responder na hora com esse aviso.
- **Correção:** (a) em `claude.ts`, não emitir `eventos.texto` quando o resultado for `is_error` e `semLogin(detalhe)`; (b) em `ProjetoAberto`, quando a conta do agente tiver `logado === false`, trocar "Pedir para corrigir" por "Entrar"; (c) na rota `mensagem`, recusar com 409 e a mensagem curta se a conta estiver sem login.
- **Aceite:** com conta sem login, enviar "oi" mostra só texto em pt-BR e um botão "Entrar". Esse botão chama `POST /perfis/<id>/login` e não aparece "Pedir para corrigir".

### R2-02 — Erro do formulário de nova conta some enquanto outro login está em andamento
- **Severidade: Média.** O usuário clica "Criar e entrar", nada acontece e nenhuma mensagem aparece.
- **Estado: CONFIRMADO** (clique real, `06-erro-escondido-por-aguardando.png`).
- **Local:** `web/src/components/Gestao.tsx:94-127` (`EstadoLogin` só mostra `login.erro` quando não há `aguardando`) e `:166-169`.
- **Passos:** em Contas, crie a conta "Ok" (fica "Aguardando o login de Ok…"). Abra "Nova conta" de novo, digite 61 letras e clique em Criar e entrar.
- **Observado:** o formulário continua aberto, a página tem `role=alert` vazio e a única mensagem visível é "Aguardando o login de Ok…". Sem login pendente, o mesmo caso mostra "Nome longo demais. Use até 60 letras.", como deveria.
- **Esperado:** o erro aparece junto do formulário em qualquer situação.
- **Correção:** dar ao `FormNovaConta` um erro próprio vindo de `criarEEntrar`, ou renderizar `<Erro texto={login.erro}/>` fora do `if (login.aguardando)`.
- **Aceite:** com um login pendente, um nome de 61 letras mostra "Nome longo demais…" logo abaixo do formulário.

### R2-03 — Topo com uma pílula por conta: com 4 contas o cabeçalho quebra em duas linhas
- **Severidade: Média.** O usuário com várias contas (o público-alvo) perde a busca e a linha de controles.
- **Estado: CONFIRMADO** (`09-mensagem-sem-login.png` em 1400px, `13/14` em 900px).
- **Local:** `web/src/components/BarraSuperior.tsx:61-95`.
- **Observado:** em 1400px, com 4 contas sem login, a busca encolhe para "Bus…" e o botão de tema desce para uma segunda linha. Em 900px o cabeçalho ocupa duas linhas inteiras com 4 botões "Entrar" iguais.
- **Esperado:** um resumo compacto, por exemplo "Contas: 1 logada · 3 sem login" com um menu, ou só as contas em uso por projetos.
- **Correção:** a partir de 2 contas, agrupar num botão "Contas (N)" com dropdown.
- **Aceite:** em 900px, com 4 contas, o cabeçalho cabe em uma linha.

### R2-04 — Nomes de conta repetidos são aceitos e ficam indistinguíveis
- **Severidade: Média.** O seletor de conta do projeto é o único lugar da troca manual (regra 1). Duas opções "Pessoal (sem login)" iguais levam a escolher a conta errada.
- **Estado: CONFIRMADO** (clique real: criei "Pessoal" duas vezes e o servidor gerou ids `pessoal` e `pessoal-2`).
- **Local:** `src/gestao.ts:53-64` e `:291-313` (`criarPerfil` não confere nome repetido); seletores em `ProjetoAberto.tsx:157-162` e `Gestao.tsx:409-414`.
- **Observado:** o form de projeto e o seletor do projeto listam "Pessoal (sem login)" duas vezes, e o topo mostra "Pessoal — Entrar" duas vezes.
- **Esperado:** 409 "Já existe a conta Pessoal do Claude." ou, no mínimo, sufixo com o id/pasta.
- **Correção:** em `criarPerfil` e `editarPerfil`, recusar um nome igual (sem diferenciar maiúsculas) dentro do mesmo provedor.
- **Aceite:** criar "pessoal" quando "Pessoal" já existe retorna erro visível no formulário.

### R2-05 — "Remover" conta age num clique, sem confirmação
- **Severidade: Média.** O botão fica ao lado de "Renomear", então um clique errado remove a conta. Para voltar a usar uma conta já logada, o usuário precisa recriar a conta com a mesma pasta em "Avançado", e ele não sabe disso.
- **Estado: CONFIRMADO** (clique real: 5 contas antes, 4 depois, sem nenhum passo intermediário).
- **Local:** `web/src/components/Gestao.tsx:223-229`.
- **Esperado:** confirmação no mesmo padrão de "Remover do painel" (`ProjetoAberto.tsx:223-238`): "Remover a conta X do codefuse? O login continua na pasta Y."
- **Aceite:** clicar em Remover abre a confirmação e Cancelar mantém a conta.

### R2-06 — Preferências de voz: campos que descartam o que foi digitado sem avisar
- **Severidade: Média.** O usuário tenta configurar e a tela ignora em silêncio.
- **Estado: CONFIRMADO** (clique real).
- **Local:** `web/src/components/Assistente.tsx:257-283`.
- **Observado:**
  - "Conversa sem a palavra por": selecionar o valor e digitar `30` deixa o campo em **20**, e o servidor também fica em 20. O "3" é inválido (<5), o campo controlado volta ao valor anterior e o "0" vira "200". Cada tecla válida também dispara um POST.
  - "Palavra de ativação": digitar `J` e sair do campo deixa "J" na tela, mas o servidor continua com "Jarvis" e nenhuma mensagem aparece.
- **Esperado:** estado local enquanto o usuário digita, salvar no blur/Enter e mostrar o erro do servidor ("A palavra de ativação deve ter de 2 a 30 letras.").
- **Aceite:** digitar 30 salva 30. Digitar "J" mostra o erro e restaura "Jarvis".

### R2-07 — Assistente sem chave: recado aponta para "Preferências", mas o campo está fora delas; status fica "Falando"
- **Severidade: Baixa.**
- **Estado: CONFIRMADO** para o texto (`13-assistente-sem-chave.png`). **HIPÓTESE** para o "Falando" preso, que pode vir da falta de áudio no headless.
- **Local:** `src/jarvis/montagem.ts:15` e `web/src/components/Assistente.tsx:186-214`.
- **Observado:** a resposta é "Falta a chave do DeepSeek. Cadastre a chave nas preferências do assistente.", mas o campo "Chave do DeepSeek" já está visível acima, fora do botão "Preferências". O rótulo da faixa ficou em "Falando" depois da resposta.
- **Correção:** trocar por "Falta a chave do DeepSeek. Cole a chave no campo acima." e focar o campo. Sem chave, não tentar falar o erro.
- **Aceite:** sem chave, enviar texto põe o foco no campo da chave e a faixa volta a "Microfone desligado".

### R2-08 — Três controles de voz no topo; o ícone de microfone liga e desliga os "avisos falados", não o microfone
- **Severidade: Baixa** (confusão de modelo mental).
- **Estado: CONFIRMADO** (código + `01-primeira-execucao-1400.png`).
- **Local:** `web/src/components/BarraSuperior.tsx:107-116` (`IconeMic` com `aria-label="Avisos falados"`), mais "Permitir microfone" e "Modo conversa".
- **Observado:** na primeira execução, antes de qualquer configuração, o topo já mostra "Permitir microfone", um balão e um microfone pressionado. O microfone do topo é alto-falante de avisos, e o do campo é microfone de verdade.
- **Correção:** ícone de alto-falante para "Avisos falados". Esconder "Permitir microfone" até o passo 3 do primeiro uso estar feito.
- **Aceite:** no primeiro uso o topo não pede microfone, e o botão de avisos usa um ícone de som.

### R2-09 — Projeto pode ser criado com conta sem login sem aviso no formulário
- **Severidade: Baixa** (leva direto ao R2-01).
- **Estado: CONFIRMADO** (clique real, `07-novo-projeto.png`).
- **Local:** `web/src/components/Gestao.tsx:317-322` e `:407-415`.
- **Observado:** sem nenhuma conta logada, o formulário pré-seleciona "Pessoal (sem login)" e "Adicionar" fica habilitado.
- **Correção:** com a conta escolhida em `logado === false`, mostrar uma dica com um link "Entrar agora" ao lado do seletor.
- **Aceite:** escolher uma conta sem login mostra a dica com o link.

### R2-10 — F5 perde o projeto aberto e o rascunho; o navegador de pastas começa em "Unidades"
- **Severidade: Baixa.**
- **Estado: CONFIRMADO** (clique real).
- **Observado:** com o formulário "Novo projeto" preenchido, F5 volta para "Bem-vindo" e o nome digitado se perde. Fora de boas-vindas, F5 também esquece qual projeto estava aberto, porque `selecionado` não é persistido (`App.tsx:25`). O botão "Escolher pasta" no navegador (sem Electron) abre em "Unidades" e não na pasta do usuário.
- **Correção:** guardar `selecionado` em `localStorage` ou no hash. O navegador de pastas pode começar em `%USERPROFILE%` ou na pasta do último projeto.
- **Aceite:** F5 com o projeto X aberto reabre o X.

### Itens verificados sem problema (NÃO REPRODUZIDO)
- **Reconexão:** com o servidor morto, o topo mostra "Desconectado. Tentando de novo." e criar um projeto mostra "Sem conexão com o servidor.". Quando o servidor volta, o painel reconecta sozinho em menos de 9 s e mantém o formulário aberto (`15-servidor-caiu.png`).
- **Validação de projeto:** pasta vazia, relativa, inexistente, um arquivo no lugar da pasta, prioridade 0 e a mesma pasta duas vezes recebem mensagens curtas em pt-BR ("A pasta não existe: C:\nao\existe.", "Essa pasta já é o projeto Teste."). Duplo clique em Adicionar criou um projeto só. Pasta sem git é aceita, e isso está correto: a cópia isolada só aparece com dois agentes.
- **Validação de conta:** nome vazio ou só espaços deixa o botão desabilitado. Pasta relativa recebe "Use o caminho completo da pasta da conta.", e uma pasta de outra conta recebe 409 "Essa pasta já é da conta Pessoal.". Nome com `<b>`/emoji/`../` aparece como texto (React escapa) e vira id seguro.
- **Login:** "Entrar com Claude" cria a conta "Pessoal" e mostra "Aguardando o login de Pessoal…" com Abrir de novo e Cancelar. Cancelar volta ao passo 1. O comando simulado abre o PowerShell com textos em pt-BR, sem exclamação.
- **Troca de conta:** nenhum texto ou fluxo sugere troca automática. "Rodar mesmo assim" e a pausa por limite mantêm a mesma conta. A troca pede confirmação ("Trocar Teste para a conta X? A conversa continua de onde parou.").
- **Textos:** não há "por favor" no código, e nenhuma string de UI tem exclamação (grep em web/src, src e electron).
- **Acessibilidade:** nenhum botão, select ou input sem nome acessível na primeira tela (varredura no DOM). Tab percorre o topo, a lista e o projeto, e todos os itens têm anel de foco. Ctrl K abre a busca e Ctrl 1 abre o primeiro projeto (testado). O contraste de `--fg-3` já foi ajustado para AA (`index.css:11,20`).
- **Juntar/Descartar** (só leitura de código): os dois pedem confirmação. Descartar tem aviso em vermelho e foco em Cancelar. Conflito mostra a lista de arquivos.

## Oportunidades (ELIMINAR → JUNTAR → AUTOMATIZAR → ANTECIPAR → CRIAR)
- **ELIMINAR:** o eco cru do SDK no log quando o turno é erro (R2-01). Os três controles de voz no topo antes do passo 3 (R2-08).
- **JUNTAR:** as pílulas de conta do topo num único menu "Contas (N)" (R2-03). O campo da chave do DeepSeek e as "Preferências" num só bloco (R2-07).
- **AUTOMATIZAR:** recusar na hora a mensagem para conta sem login, sem abrir o SDK, e oferecer "Entrar". É só um atalho para o login da MESMA conta escolhida, nunca outra conta.
- **ANTECIPAR:** avisar no formulário de projeto que a conta escolhida está sem login (R2-09). Pré-abrir o navegador de pastas na pasta do usuário (R2-10).
- **CRIAR:** lembrar o projeto aberto entre recarregamentos (R2-10).

## O que não testei e por quê
- Login real, conta logada, turnos reais e permissões: exigiriam login real ou chamada paga.
- Juntar/Descartar com cópia isolada real: exige dois agentes rodando ao mesmo tempo, então só li o código.
- App Electron (`npm run app`): seletor nativo de pasta e atalho global. Só testei o painel no navegador.
- Microfone, wake word e TTS reais: o Chromium headless não tem áudio.
- Chave do DeepSeek: não salvei nenhuma. A chave fica no Gerenciador de Credenciais com nome fixo (`src/chaves.ts:42`), fora do `PAINEL_DADOS`, então salvar uma chave falsa sobrescreveria a do usuário. Isso também significa que pastas de dados diferentes não isolam a chave. Cabe a outro revisor avaliar.
- Tema claro e contraste medido com ferramenta: só li os tokens.

## Parecer
**Sem bloqueadores de segurança.** Para o objetivo do usuário ("tudo funcional pela tela"), **R2-01 é bloqueador de experiência na primeira execução**. O primeiro erro que todo usuário novo vê está em inglês, e o único botão de ação não resolve o problema. Recomendo corrigir R2-01 e R2-02 antes de entregar. R2-03 a R2-06 cabem no mesmo ciclo, e o restante é polimento.
