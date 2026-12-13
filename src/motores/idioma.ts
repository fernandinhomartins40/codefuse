// O dono só lê português: vai em toda mensagem às IAs, e no Claude também no prompt do sistema e na configuração de idioma.
// "Entre uma ferramenta e outra" é o ponto: só com "responda em português" o Claude ainda narrava os passos em inglês.
export const IDIOMA =
  "\n\n(Escreva tudo em português do Brasil: a resposta final, os resumos e também cada frase curta que você solta entre uma ferramenta e outra, como \"Vou rodar os testes\". Nunca em inglês, mesmo que a conversa ou o código estejam em inglês. Nomes no código seguem o padrão do projeto.)";
