# CivilOff PWA — acesso, usuários e turnos

PWA móvel para controle de folgas do COPOM Civil, agora com acesso por CPF e senha, administração de usuários e cadastro de turnos.

## Acesso administrativo inicial

O sistema cria automaticamente o administrador inicial na primeira abertura conectada ao Firebase. Na versão 6.1, esse bootstrap usa a árvore compatível com as regras do PWA original, evitando a falha de inicialização causada pelo caminho novo não autorizado:

- Nome: `Sales`
- CPF: `225.097.818-20`
- E-mail: `stqcopomsp@gmail.com`
- Senha: `101010`
- Perfil: `Admin`

O CPF informado é válido e o campo aceita somente números, exibidos com a máscara `000.000.000-00`.

## Recursos adicionados

- Login por CPF e senha numérica de 6 dígitos.
- Botão administrativo com ícone de estrela, visível somente para perfil Admin.
- Perfis `Admin` e `Comum`.
- Cadastro de usuário com nome, CPF válido, e-mail, turno e perfil.
- Bloqueio de CPF e e-mail duplicados.
- Senhas aleatórias de 6 dígitos, com repetição permitida.
- Senhas armazenadas como hash PBKDF2; a senha em texto não é gravada no banco.
- Recuperação por e-mail com a mensagem `E-mail não possui cadastro.` quando não houver vínculo.
- Cadastro e exclusão de turnos.
- Lista dinâmica de turnos no cadastro de usuário.
- Interface responsiva para celular, tablet e desktop.

## Turnos iniciais

- T-01A — 05:30 às 11:30
- T-01B — 06:00 ao meio-dia
- T-02A — 11:30 às 05:30
- T-02B — meio-dia às 18:00
- T-03A — 17:30 às 23:30
- T-03B — 18:00 às 00:00
- T-04A — 23:30 às 05:30
- T-04B — 00:00 às 06:00

Os turnos são inseridos automaticamente caso ainda não existam.

## Configuração obrigatória do envio de e-mail

A aplicação continua estática e não utiliza Firebase Cloud Functions. O envio é realizado diretamente pelo serviço EmailJS, sem colocar a senha do Gmail no navegador.

1. Crie uma conta no EmailJS.
2. Conecte `stqcopomsp@gmail.com` como serviço Gmail.
3. Crie um template de e-mail.
4. Edite `email-config.js` e preencha:
   - `publicKey`
   - `serviceId`
   - `templateId`

Variáveis disponíveis para o template:

```text
{{to_email}}
{{to_name}}
{{password}}
{{cpf}}
{{profile}}
{{shift}}
{{purpose}}
{{app_name}}
{{from_email}}
```

Sugestão de assunto:

```text
{{purpose}} — CivilOff
```

Sugestão de corpo:

```text
Olá, {{to_name}}.

Seu acesso ao {{app_name}} foi atualizado.
CPF: {{cpf}}
Senha: {{password}}
Perfil: {{profile}}
Turno: {{shift}}

Por segurança, não compartilhe esta senha.
```

Enquanto os três identificadores do EmailJS estiverem vazios, o sistema bloqueia novos cadastros e informa que o envio precisa ser configurado.

## Firebase Realtime Database

Esta versão usa a mesma árvore `deviceIds/civiloff` já utilizada pelo PWA original. Se as regras originais desse contador ainda estiverem publicadas, o login inicial pode ser criado sem uma migração prévia. Mesmo assim, recomenda-se publicar o `database.rules.json` incluído nesta versão para manter a configuração conhecida e consistente.

Caminhos usados:

```text
deviceIds/civiloff/civiloff_access_registry/access/v1/users
deviceIds/civiloff/civiloff_access_registry/access/v1/emailIndex
deviceIds/civiloff/civiloff_access_registry/access/v1/shifts
deviceIds/civiloff/{deviceId}
```

## Aviso de segurança importante

Esta implementação respeita o pedido de não usar backend ou Cloud Functions, mas isso impõe uma limitação técnica: as operações de cadastro e redefinição são executadas pelo navegador. As regras incluídas validam o formato dos dados, porém não conseguem comprovar com segurança o perfil Admin em um fluxo de autenticação personalizado apenas com CPF e senha.

Para uso real com CPFs e dados pessoais, a arquitetura recomendada é um backend autenticado ou uma função server-side que valide as permissões e mantenha credenciais de envio fora do cliente. A versão atual é adequada como protótipo controlado, não como proteção definitiva de dados sensíveis.

## Publicação

Publique todos os arquivos desta pasta em hospedagem HTTPS, mantendo a estrutura. O PWA continuará funcionando offline após o primeiro carregamento, exceto para login, cadastro, sincronização e envio de e-mail, que exigem internet.
