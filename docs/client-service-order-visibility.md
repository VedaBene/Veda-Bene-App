# Visibilidade das ordens de serviço para clientes

## Regra e impacto

Para agências e particulares com papel `cliente`, a autorização por imóvel
continua sendo exigida. Uma O.S. também precisa ter pelo menos um vínculo em
`service_order_cleaning_staff`. O campo legado `service_orders.cleaning_staff_id`
fica preservado. Uma ordem `open` exige ainda `cleaning_date` igual ao dia civil
em `Europe/Rome`. A aplicação aplica os filtros existentes às ordens
`in_progress` e `done` autorizadas, incluindo o histórico de concluídas.

Em 16/12/2026 às 17h06 em Roma, a simulação de leitura encontrou 4.371 ordens
no escopo dos clientes. Havia 326 abertas e 35 concluídas a ocultar, todas as
concluídas com apenas Consegna. Na base completa, 42 concluídas tinham o campo
legado preenchido e todas tinham ao menos um vínculo atual. Em seis delas o
responsável legado divergia dos vínculos atuais. Esses números são referência
do levantamento e devem ser recalculados na janela de implantação.

## Migração e compatibilidade

O SQL da mudança está em
[`20261216161458_restrict_client_service_order_visibility.sql`](../supabase/migrations/20261216161458_restrict_client_service_order_visibility.sql).
Ele cria a função `private.client_visible_service_order_ids()` com permissões
limitadas e acrescenta uma política restritiva de leitura em `public.service_orders`.
A função confirma o usuário, o papel de cliente, o vínculo com o imóvel e a
visibilidade antes de retornar IDs. A política permissiva por imóvel e as
políticas dos perfis internos continuam compondo o controle de acesso.

A migração altera apenas metadados de autorização. Ela é compatível com a
versão da aplicação imediatamente anterior, que já consulta o Supabase com a
sessão do usuário. A versão nova deve ser publicada após a migração. A interface
reconsulta os dados do cliente na virada do dia em Roma, inclusive no detalhe de
uma aberta, e os PDFs e contadores usam os dados autorizados da listagem.

## Pré-condições e invariantes

- Comparar o histórico aplicado e o catálogo com o baseline do repositório.
  Validar as colunas e a RLS das duas tabelas, a política por imóvel, as
  permissões da função e a ausência de `private` entre os schemas expostos.
- A criação da política adquire `ACCESS EXCLUSIVE` em `service_orders` até o
  commit. A transação é de catálogo, com duração esperada de segundos e sem
  processamento de linhas da tabela. São usados `lock_timeout = 5s` e
  `statement_timeout = 60s`. Reagendar se houver contenção acima desses limites.
  [Implementação de `CREATE POLICY` no PostgreSQL 17](https://github.com/postgres/postgres/blob/REL_17_STABLE/src/backend/commands/policy.c#L603-L610).
- Em uma janela sem escritas concorrentes nesses objetos, registrar e comparar
  a contagem de linhas e a contagem de chaves distintas de `service_orders`
  (`id`) e `service_order_cleaning_staff` (`service_order_id, profile_id`).
  Comparar também uma impressão digital ordenada das linhas das duas tabelas,
  incluindo status, datas e vínculos legados. Todas as medidas devem coincidir.
- Repetir a simulação por status para imóveis de clientes e calcular a
  interseção entre as regras de data e de Pulizia. Investigar divergências antes
  de publicar a aplicação.

## Verificação e implantação

1. Revisar o SQL e executar a cadeia de migrações no Supabase descartável com
   `npm run test:supabase`. Exercitar agência, particular, imóveis de outro
   cliente, perfis internos, os três estados, datas anterior/atual/futura/nula
   e vínculos atuais, ausentes e legados.
2. Fazer o ensaio com dados sintéticos ou uma cópia recente e isolada que
   represente produção conforme a [política de dados](production-data-safety.md).
   Conferir a Data API, o link direto, os PDFs, as fotos da O.S. e a virada de
   Roma, incluindo os casos de adicionar e remover o último responsável.
3. Antes da produção, revisar o `supabase db push --dry-run`, confirmar backup
   recente, restauração ensaiada, invariantes prévias e janela de observação.
   A execução exige autorização explícita e específica do responsável.
4. Aplicar a migração em transação, conferir as invariantes e o acesso com
   sessões de teste, publicar a aplicação compatível e monitorar erros de
   autorização e divergências na contagem.

## Reversão não destrutiva

Reimplantar a versão compatível da aplicação se a falha estiver na interface.
Uma falha na política exige uma migração progressiva e autorizada para corrigir
sua expressão. Se for necessário restaurar temporariamente o comportamento
anterior, essa migração pode neutralizar a política restritiva com `USING (true)`
após avaliação do impacto de acesso. Os registros, vínculos, tabelas, políticas
e a função são preservados. Revalidar as invariantes e a matriz antes de retomar.

## Janela conjunta com o índice de check-in

Os três arquivos de migração já aplicados adotam os números de versão do
registro de produção, conforme a tabela abaixo. O conteúdo SQL e a ordem das
migrações são preservados. O procedimento ajusta o repositório e dispensa
alterações no registro remoto das três versões históricas.

Além da RLS, a janela inclui
[`20260821100000_add_service_orders_checkin_idx.sql`](../supabase/migrations/20260821100000_add_service_orders_checkin_idx.sql).
O SQL confere o tipo `timestamptz` de `service_orders.checkin_at` e cria um
índice B-tree parcial em `checkin_at` para datas preenchidas. O índice atende
ao filtro existente e é compatível com as mesmas versões da aplicação que a
RLS. Ambas as migrações preservam os registros e os vínculos existentes.

A criação do índice usa `SHARE` na tabela e pode fazer escritas aguardarem
até o commit. A duração esperada é de segundos com a base medida na prévia.
Cada migração usa `lock_timeout = 5s` e `statement_timeout = 60s`. Se uma
falhar, confirmar quais versões foram registradas e repetir a prévia antes
de tentar novamente. Um índice já validado é preservado em caso de falha
posterior da política. [Locks de `CREATE INDEX`](https://www.postgresql.org/docs/17/sql-createindex.html).

A prévia `supabase db push --dry-run --skip-vault --project-ref <ref>` deve
listar exatamente o índice seguido da RLS. Usar o mesmo diretório e opções
no `db push` autorizado, sem a opção `--dry-run`. Antes disso, obter a
revisão humana do SQL e da prévia, registrar a janela e o responsável,
confirmar um backup recente e validar sua restauração em um destino isolado.
Ensaiar as duas migrações nessa cópia e executar a matriz completa no banco
descartável. A validação ao final da janela inclui as duas versões no registro,
índice válido e parcial, política restritiva, acesso de agência e particular,
escopo por imóvel e internos, impacto por status e invariantes das duas
tabelas. Observar os erros de aplicação e do banco sob responsabilidade de
quem executar a janela e do responsável pelo projeto. A migração progressiva
descrita acima cobre a correção de autorização e mantém o índice.

## Pré-validação de produção de 16/12/2026

O Supabase confirmou um backup físico diário concluído às 00h17 em Roma. O
ensaio isolado de restauração desse backup ainda está pendente.

O `db push --dry-run --skip-vault` do repositório parou em três versões remotas
ausentes localmente. A impressão digital do SQL normalizado confirmou o mesmo
conteúdo dos arquivos locais correspondentes.

| Versão local | Versão aplicada em produção |
| --- | --- |
| `20260820035000` | `20260820041055` |
| `20260820220000` | `20260821010446` |
| `20260820230000` | `20260821020922` |

Uma segunda prévia em cópia temporária com as versões alinhadas mostrou duas
pendências, `20260821100000_add_service_orders_checkin_idx.sql` e
`20261216161458_restrict_client_service_order_visibility.sql`. O catálogo
confirmou a ausência do índice. A autorização desta janela abrangeu apenas a
migração de visibilidade, que segue pendente pelo roteiro de dados.

Às 17h33 e às 17h35 em Roma, as duas consultas registraram 4.470 ordens e 4.446
vínculos, com todas as chaves distintas. As impressões digitais do conteúdo
coincidiram. A nova função, a política e a versão da migração estavam ausentes
após as prévias. A simulação apontou 326 abertas e 35 concluídas a ocultar,
sem impacto nas duas ordens em andamento.

## Ensaio da janela conjunta de 16/12/2026

O responsável aprovou o SQL dos dois arquivos e a prévia limpa na ordem
índice, RLS. A conferência do Supabase confirmou o backup físico diário das
00h17 em Roma e o PITR desativado. Para evitar um projeto adicional faturado,
o ensaio usou um novo backup lógico da produção, restaurado localmente. O
backup físico confirmado permaneceu como opção de recuperação do provedor.

O backup lógico dos schemas da aplicação foi transferido em memória para um
PostgreSQL 17.6 descartável, sem rede, portas publicadas ou logs do contêiner,
com armazenamento de dados temporário em memória. O ensaio preservou a função
`auth.uid()` usada no serviço gerenciado. A cópia usa contas de teste para os
IDs referenciados pelos perfis. Ela abrange os dados operacionais e metadados
de fotos. Senhas, sessões, tentativas de login e arquivos do Storage estão
fora do escopo desse ensaio de restauração da aplicação.

A restauração reproduziu uma medição da origem nas sete tabelas verificadas,
incluindo 4.472 ordens, 4.448 vínculos de limpeza e 30.833 metadados de fotos.
As chaves permaneceram únicas e as relações verificadas ficaram sem órfãos.
O índice parcial ficou válido. A aplicação das duas migrações na cópia
preservou as impressões digitais dos dados e o resultado do filtro de check-in.
Foram comparados os IDs visíveis para os 16 perfis de cliente, com agência e
particulares, e os quatro papéis internos. Também passaram os 270 testes
pgTAP do banco descartável, que incluem os cenários de O.S. em andamento.

## Resultado em produção de 16/12/2026

A janela observada em Roma foi das 18h10min15s às 18h10min32s. O Supabase
registrou as versões `20260821100000` e `20261216161458`, elevando o histórico
de 35 para 37 versões. A prévia posterior confirmou que o banco e o
repositório estavam alinhados. O projeto permaneceu em `ACTIVE_HEALTHY`.

Contagens, unicidade e impressões digitais foram idênticas antes e depois
nas sete tabelas verificadas. As tabelas críticas continham 4.472 ordens e
4.448 vínculos de limpeza com todas as chaves únicas. O índice parcial ficou
válido e foi usado no plano de consulta do filtro diário de check-in. Os
resultados do filtro e os conjuntos de ordens dos quatro perfis internos
coincidiram nas verificações pré e pós-implantação.

A validação da política comparou os IDs efetivamente visíveis com os
esperados para os 16 perfis de cliente. Na janela, 328 ordens abertas e
35 concluídas ficaram ocultas. As 35 concluídas tinham somente Consegna e
nenhum vínculo atual de Pulizia. Havia uma ordem aberta elegível e 4.009
concluídas elegíveis no conjunto de imóveis de clientes. O escopo dos clientes
estava sem ordens em andamento nessa leitura. Os testes no Docker cobriram
ordens em andamento com e sem Pulizia.
