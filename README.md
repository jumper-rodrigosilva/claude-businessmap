# claude-businessmap

Plugin do Claude Code que reduz o gasto de tokens do MCP do Business Map. Sem ele, qualquer alteração, até mover um card, devolve o card inteiro para a conversa. Com ele, a descrição fica num arquivo do seu computador e só o necessário entra na conversa.

Funciona em Windows, Mac e Linux. Não precisa de Python nem de Node.

## Requisitos
- Claude Code atualizado (testado a partir da 2.1.333).
- O MCP do Business Map conectado com o **seu** login. O nome da conexão não importa. Se ainda não tiver:
  1. No terminal: `claude mcp add --transport http businessmap https://<empresa>.businessmap.io/baiApi/v1/mcp`
  2. No Business Map: **My Account > AI > Connect an AI app**.
  3. Logo em seguida, no Claude Code: `/mcp` e faça o login.

## Instalar
Num terminal, com o Claude Code aberto:
```
/plugin marketplace add jumper-rodrigosilva/claude-businessmap
/plugin install businessmap@claude-businessmap
```
Depois, rode `/businessmap`: ele diz se a conexão foi encontrada, onde os cards ficam e quanto você já economizou.

## O que muda no uso
Nada: peça para ler, editar ou mover cards como sempre.
- **Ler:** a descrição vai para `.businessmap/`, na pasta do projeto, e o Claude abre o arquivo só se precisar.
- **Editar:** o Claude altera o arquivo e envia. A resposta traz só o que mudou.
- **Mover e outras alterações:** a resposta traz só os campos principais.

## Os arquivos
A pasta `.businessmap/` é criada no primeiro uso e já nasce fora do git. A cada leitura, o plugin apaga as cópias dos cards parados há mais de 7 dias. O prazo é a opção `keepDays` do plugin.

## Proteções
- O card precisa ter sido lido há menos de 1 hora para ser editado pelo arquivo. Isso evita passar por cima da alteração de outra pessoa.
- Ler um card de novo não perde um rascunho que não foi enviado: ele é guardado em `<id>.anterior.html`.
- Se o plugin falhar numa leitura, a resposta original do Business Map passa inteira.

## Desenvolver
```
claude plugin validate plugins/businessmap
claude plugin test plugins/businessmap
claude --plugin-dir plugins/businessmap
```
A cada versão nova, suba a `version` em `plugins/businessmap/.claude-plugin/plugin.json`.
