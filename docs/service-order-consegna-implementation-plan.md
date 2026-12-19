# Plano de implementação da CONSEGNA

**Implementado e homologado localmente.** A entrega tem um registro próprio de conclusão dentro da mesma ordem de serviço. Os resultados constam no fim do documento. A liberação para produção segue a política do projeto.

## Fluxo a validar

| Tipo de ordem | Como conclui | Efeito financeiro |
| --- | --- | --- |
| Só limpeza | A finalização da limpeza encerra a O.S. | Aplica a precificação atual. |
| Limpeza e CONSEGNA | Cada atividade é registrada separadamente. A segunda a terminar encerra a O.S. | A limpeza fica disponível para o A Pagar assim que termina. A receita da O.S. entra no A Receber após o encerramento. |
| **Solo CONSEGNA** | Admin ou secretária seleciona a opção no cadastro e salva. O responsável registra a entrega e a O.S. sai das pendências. | Limpeza e extras de € 0,00, CONSEGNA de **€ 10,00** e total de **€ 10,00**. Horas e custo de limpeza ficam fora dos indicadores e do A Pagar. |

O botão **Completa consegna** estará disponível ao responsável de entrega antes, durante ou depois da limpeza, dentro da janela de visibilidade vigente. Se a mesma pessoa estiver nas duas atribuições, ela confirma cada atividade separadamente. Se a limpeza terminar primeiro, a ordem permanece pendente com o destaque amarelo **Consegna da completare**. Se a entrega terminar primeiro, a limpeza segue disponível até a conclusão.

Administrador e secretária acompanham o estado das duas atividades. O horário exato da entrega fica visível apenas para esses dois perfis, o responsável pela entrega e os responsáveis pela limpeza **daquela O.S.** O funcionário encarregado da entrega continua sujeito às permissões existentes para ações de limpeza.

O novo fluxo abrange ordens abertas ou em andamento na ativação e ordens criadas a partir dela. A ativação preserva registros, horários, fotos e valores das ordens já encerradas. Ordens antigas ativas com entrega atribuída e equipe de limpeza vazia são candidatas à revisão. A classificação **Solo CONSEGNA** é uma decisão no cadastro ou na edição, confirmada pelo próprio ato de salvar.

## 1. Modelo de dados e compatibilidade

- Adicionar uma modalidade operacional explícita para **Solo CONSEGNA**, independente da modalidade de preço existente (`standard`, `ripasso`, `out_long_stay`). A configuração da O.S. determina se uma ordem que prevê limpeza também exige entrega. Registrar a adesão ao novo fluxo de modo a distinguir uma O.S. histórica em uma reabertura posterior. Resolver essa distinção no fluxo de escrita, preservando as linhas concluídas durante a implantação. [Gravação atômica da O.S.](../lib/server/service-orders/save-service-order.ts)
- Usar `consegna_completed_at` do tipo `TIMESTAMPTZ`, inicialmente vazio, e `consegna_completed_by` para a conta autenticada que confirmou. O banco registra o instante da confirmação. Exibir data e hora em `Europe/Rome`. Usar `closed_at` para o encerramento da O.S. e, em consultas históricas, usar `completed_at` como referência de encerramento quando esse for o único registro disponível. [Fuso horário do projeto](decisions/013-padronizacao-fuso-horario-rome-timestamps.md)
- Manter `started_at`, `completed_at` e o cálculo de `worked_minutes` vinculados à limpeza. Em **Solo CONSEGNA**, os horários e a duração de limpeza ficam vazios. Guardar os nomes dos responsáveis no momento da conclusão de cada atividade no novo fluxo para preservar a referência do CSV em caso de renomeação ou desativação de cadastro. [Rastreamento de limpeza](../supabase/migrations/20260411024030_time_tracking.sql)
- Aplicar uma migração aditiva compatível com a versão atual da aplicação. Proteger os novos campos na leitura e na escrita com a mesma arquitetura de autorização usada hoje. O horário exato do encerramento também é restrito, pois pode coincidir com o horário da entrega. [Confidencialidade de colunas](decisions/018-confidencialidade-de-colunas-via-grants-e-adapters.md)

## 2. Cadastro, conclusão e permissões

- No cadastro e na edição por administrador ou secretária, mostrar **Solo CONSEGNA** como opção e exigir responsável pela entrega e data programada. O formulário esconde os controles de limpeza e extras nesse modo, e o servidor valida essas regras. Em ordens antigas candidatas a essa modalidade, a equipe revisa a intenção original antes de reclassificar. Uma limpeza já iniciada ou com execução registrada permanece vinculada ao serviço. A data programada também permite localizar a entrega na fila do funcionário e no período do extrato. [Formulário da O.S.](../components/service-orders/ServiceOrderFormSections.tsx)
- Criar a ação de conclusão da entrega pelo servidor e validar o ID da conta autenticada, a atribuição atual, a data permitida em Roma e o estado da O.S. A mesma conta pode receber ambas as atribuições, com os controles permitidos para cada atividade. A lista do funcionário usa o vínculo de entrega para incluir suas tarefas mesmo quando o perfil principal é de limpeza. Preservar o limite operacional de hoje em Roma e a política de visibilidade do cliente. [Visibilidade operacional](operational-service-order-visibility.md) · [Visibilidade do cliente](client-service-order-visibility.md)
- Fazer as duas conclusões passarem pela mesma regra transacional de encerramento. Sob bloqueio da O.S., reler o estado e as atribuições, registrar a atividade e atualizar o estado geral. Duplo clique, concorrência entre funcionários e repetição após falha de rede preservam o primeiro registro aceito e produzem um único encerramento por ciclo. Após o início da execução, a exigência de entrega continua válida se o responsável for removido ou substituído. [Ações atuais de O.S.](../app/(app)/service-orders/actions.ts) · [Proteção de atualizações](decisions/017-guard-de-integridade-para-updates-de-service-orders.md)
- Autorizar a leitura do horário exato em uma consulta específica do servidor, com os vínculos vigentes naquela O.S. A listagem e os PDFs podem usar o estado da atividade sem carregar o horário reservado. Validar o detalhe, a resposta da ação e os dados enviados ao navegador. Bloquear a leitura direta dos novos horários pela API de dados para o papel compartilhado `authenticated`, inclusive quando a conta é de administrador e recebe o horário pela aplicação. [Acesso a dados restritos](../lib/server/data-access/sensitive-data.ts)
- Parar o cronômetro ao terminar a limpeza e manter as validações de fotos por etapa. A proposta para reabertura de uma ordem mista é reabrir a limpeza e preservar a confirmação da entrega. A reabertura de limpeza se aplica às ordens com essa atividade. Ordens encerradas antes da ativação continuam no regime legado nas reaberturas feitas pelos controles atuais. [Rastreamento, reabertura e fotos](service-orders.md#rastreamento-do-tempo-de-limpeza)

## 3. Listagem e layout

- Reutilizar **Ordini di Lavoro** para o funcionário consultar suas entregas pendentes. Mostrar a ação também no detalhe. Para administrador e secretária, indicar na listagem e no detalhe se a entrega está pendente ou registrada.
- Em desktop e notebook, usar um botão secundário pequeno ao lado de **Avvia** ou da ação de limpeza disponível, dentro da célula de ações da tabela. No smartphone, colocar **Completa consegna** acima de **Avvia Pulizia**, no mesmo bloco do cartão, com área de toque confortável. Na ordem **Solo CONSEGNA**, apresentar a ação de entrega nesse bloco.
- Usar o estilo amarelo com texto quando faltar só a entrega. O responsável recebe a ação **Completa consegna** destacada. Administrador e secretária veem **Consegna da completare** como indicador. Ao concluir, atualizar listagem e detalhe. Uma O.S. antiga encerrada fica consultável em **Completati** pelo filtro da data programada. [Tabela e cartões atuais](../components/service-orders/ServiceOrderListTable.tsx)

## 4. Financeiro e CSV

- Calcular **Solo CONSEGNA** em € 10,00 mesmo para imóvel com preço-base ausente ou diferente. A limpeza e os extras entram com € 0,00. Validar o valor no cadastro, na edição e no encerramento. A precificação das demais modalidades segue a regra atual, que já inclui a taxa fixa uma única vez. Conferir **Out Long Stay** quando o preço depende dos minutos recém-registrados. Se o preço ainda estiver pendente, expor essa condição de forma consistente até o recálculo. [Precificação](../lib/server/pricing.ts) · [ADR da taxa fixa](decisions/011-taxa-fixa-consegna-na-receita.md)
- No **A Receber**, na tela, no PDF e no CSV, aplicar o intervalo pela **data programada** e incluir a O.S. depois do encerramento. No painel, agrupar a receita pela data de encerramento e as horas e custos pela data de término da limpeza. O **A Pagar** usa a data de término da limpeza e conserva sua regra atual de remuneração. A consulta de **Ultima pulizia** considera limpezas efetivamente finalizadas, inclusive quando ainda houver uma entrega pendente. [Recebíveis](../lib/server/reporting/receivable.ts) · [Fontes financeiras](../lib/server/data-access/sensitive-data.ts)
- Acrescentar ao CSV administrativo do **A Receber** exatamente as duas colunas combinadas. A sequência fica `Immobile` → `Responsável pela limpeza` → `Responsável pela CONSEGNA` → `Status Preço`. Cada O.S. conserva uma linha com seu número original. Colocar todos os nomes da equipe de limpeza em uma única célula, deixar o campo vazio quando faltar a atribuição e usar a coluna `Sezione` existente para identificar **Solo Consegna**. Para o histórico, usar os vínculos ainda disponíveis. Para as novas conclusões, usar os nomes registrados com a execução. [Gerador do CSV](../lib/utils/export-csv.ts)

## 5. Homologação com Docker

**Linha de base registrada.** A versão atual passou nos **440 testes** do `npm test` e nas **270 verificações pgTAP** do `npm run test:supabase` no Docker Desktop. O segundo comando também reconstruiu o banco descartável a partir das migrações e passou nas verificações locais de schema, visibilidade e fotos. Esses resultados medem a versão atual. As verificações da CONSEGNA serão executadas após a implementação. [Executor Supabase local](../scripts/test-supabase-local.mjs)

Com dados fictícios, aplicar a migração em uma instância descartável e testar a matriz abaixo. Rodar `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:supabase` e a homologação Playwright com `npm run test:e2e`. Completar a revisão visual no desktop e em viewport de smartphone. Usar a aplicação e o Supabase locais para verificar também a geração real do CSV. [Executor de homologação](../scripts/test-sensitive-data-smoke-local.mjs)

| Cenário | Resultado esperado |
| --- | --- |
| Limpeza comum e ordem mista nas duas sequências | O cronômetro mede apenas a limpeza. A ordem mista só entra em **Completati** na segunda conclusão. O amarelo aparece somente quando resta a entrega. |
| Mesma pessoa nas duas funções | As ações são independentes. É possível confirmar a entrega antes, durante ou depois da limpeza. |
| Cadastro e encerramento de **Solo CONSEGNA** | O cadastro exige data programada e encarregado. A confirmação encerra a ordem e gera uma linha de € 10,00 com a célula de limpeza vazia, inclusive para imóvel sem preço-base. A O.S. fica fora dos cálculos de horas, do A Pagar e da última limpeza. |
| Usuários e acessos diretos | Admin, secretária e os funcionários vinculados à O.S. visualizam o horário pela aplicação. Cliente, funcionário de outra O.S. do mesmo imóvel e conta sem vínculo ficam sem o horário. Somente o encarregado pode confirmar a entrega. A leitura direta do horário pela API de dados é bloqueada. |
| Duplo clique, conclusões simultâneas ou reatribuição | Cada atividade guarda uma confirmação. A ordem encerra uma vez. Um pedido antigo não registra a entrega em nome de um responsável substituído. |
| Virada de mês em Roma | Uma O.S. agendada em novembro, com limpeza encerrada em novembro e entrega em dezembro, entra no A Receber de novembro após o encerramento. A receita aparece no painel de dezembro e a limpeza compõe horas e pagamentos de novembro. |
| Histórico, fotos e CSV | Comparar quantidades, IDs, horários, preços e totais históricos antes e depois. Validar galeria e reabertura, ordem das colunas e exportação de múltiplos nomes com acentos. |

## 6. Preparação para produção e reversão

1. Documentar o SQL, pré-condições, limites de tempo e de bloqueio, compatibilidade de versões e invariantes. Medir contagens, unicidade e valores financeiros históricos. Conferir o esquema real e o histórico de migrações, revisar o `dry-run` e repetir o ensaio em ambiente isolado representativo, com proteção dos dados. Confirmar o backup recente e ensaiar a restauração conforme a política do projeto.
2. Após autorização específica para a migração, aplicar primeiro o esquema aditivo. Publicar a aplicação compatível com a funcionalidade desativada, comparar as invariantes e validar acessos e relatórios. Ativar somente depois da homologação. Acompanhar ordens pendentes, erros nas conclusões e totais de recebíveis e horas imediatamente após a ativação.
3. Em caso de regressão, bloquear as novas gravações do fluxo, preservar entregas, fotos e históricos já registrados e usar uma versão da aplicação que leia corretamente ordens mistas e **Solo CONSEGNA**. Após a ativação, a versão de reversão precisa compreender esses registros para que o financeiro continue coerente. Corrigir com evolução incremental e repetir a homologação.

[Política de segurança dos dados em produção](production-data-safety.md)

### Execução local da migração

A migração adiciona colunas à O.S., uma configuração de ativação e proteções
de escrita e leitura. O SQL preserva os campos históricos das ordens e dos
vínculos. O único registro criado pela migração pertence à configuração, que
começa desativada. As alterações de relação e de colunas exigem bloqueios
exclusivos durante a transação. O SQL limita a espera por bloqueio a 5 segundos
e a duração de cada comando a 60 segundos. A duração e o comportamento diante
da carga real serão medidos antes de uma implantação.

A versão anterior da aplicação é compatível com o esquema expandido enquanto a
funcionalidade está desativada. A partir da ativação, a reversão deve manter uma
versão que saiba ler as ordens do novo fluxo. O ensaio local compara contagens,
chaves e o conteúdo dos campos preexistentes antes e depois da migração. O
comando `npm run test:e2e` prepara sua própria instância no Docker, inicia a
aplicação com os endereços locais e habilita a CONSEGNA somente nessa instância.
[SQL da migração](../supabase/migrations/20261217003610_service_order_consegna_workflow.sql)

## Resultados da homologação local

| Verificação | Resultado |
| --- | --- |
| `npm test` | 441 testes aprovados em 50 arquivos. |
| `npm run test:supabase` | 289 verificações pgTAP aprovadas. A migração preservou os dados preexistentes na amostra sintética. As verificações locais de esquema, visibilidade, fotos e segurança passaram. |
| `npm run test:e2e` | 9 cenários Playwright aprovados. A compilação e a autenticação pelos cinco perfis passaram. |
| `npm run lint` e `npm run typecheck` | Aprovados. |

- **Solo Consegna** cadastrada pela secretária para um imóvel sem preço-base. A entrega encerrou a O.S. e acrescentou € 10,00 ao CSV e à receita do painel. As horas no painel e as linhas do A Pagar ficaram preservadas.
- **Ordem mista** com limpeza concluída primeiro. A tela mostrou o aviso amarelo e o A Pagar já incluiu a limpeza. O A Receber passou a incluir a ordem após a entrega, com preço calculado mesmo na modalidade **Out Long Stay**.
- **Mesma pessoa nas duas atividades.** A entrega pôde ser registrada primeiro e a limpeza concluiu a ordem depois. O botão apareceu ao lado de **Avvia** em 1.440 px e acima de **Avvia Pulizia** em 390 px no Chromium.
- **Acesso ao horário.** Os quatro perfis autorizados no cenário receberam o horário pela aplicação. O cliente e a consulta direta autenticada à API de dados ficaram sem acesso ao valor reservado.
- **Concorrência e fotos.** Duas confirmações simultâneas encerraram a O.S. uma vez. Repetir a confirmação preservou os horários, a duração e o preço. A galeria continuou funcionando no fluxo misto e a verificação do armazenamento confirmou as variantes esperadas.

O ensaio usou dados fictícios. A instância do Docker e o servidor da aplicação eram locais, e a simulação de smartphone usou o viewport do navegador.

## Confirmação administrativa da CONSEGNA

A secretária e o administrador também podem usar **Completa consegna** nas
ordens elegíveis a partir da data programada em Roma. O registro técnico da
confirmação identifica a conta autenticada e o instante. A atribuição da O.S.
e o nome exportado no CSV identificam o funcionário designado.

A migração `20261217023010` usa `CREATE OR REPLACE FUNCTION` na função de
transição existente, com a mesma assinatura e acesso pelo serviço interno. O
SQL exige a versão esperada da função e confere suas permissões antes de
atualizá-la. A transação contém somente a atualização da função e suas checagens.
Espera-se um bloqueio curto na atualização do catálogo, com 5 segundos de
limite de espera e 30 segundos por comando. O schema expandido aceita tanto a
versão `883f2d4` quanto a versão com a confirmação administrativa.
[SQL da migração](../supabase/migrations/20261217023010_service_order_consegna_office_completion.sql)

O ensaio local mede contagens, unicidade e impressões digitais das ordens e
atribuições, compara os registros completos e verifica a configuração do fluxo.
Os testes cobrem os perfis autorizados, tentativa fora da data programada,
confirmação repetida, precedência da limpeza, acesso ao horário e exportação do
CSV com o nome do responsável e os valores esperados.

A homologação local passou em 291 verificações pgTAP e nos nove cenários de
navegador. A secretária concluiu uma ordem mista com o destaque amarelo, e o
administrador concluiu uma ordem Solo Consegna de € 10,00. O CSV dos dois
cenários identificou o funcionário designado para a entrega.

Para uma publicação, o responsável pelo projeto revisa a comparação com o
schema real, a simulação, o ensaio representativo e o backup conforme a
política de produção. Com autorização específica, aplicar a migração antes
de publicar a aplicação. Conferir as mesmas invariantes após a execução e
acompanhar erros de conclusão e os recebíveis. Para conter uma regressão,
reimplantar `883f2d4`, cuja ação de confirmação exige o responsável pela
entrega. Se necessário, restaurar a regra anterior da função com uma migração
progressiva que preserve ordens e confirmações já registradas.
[Política de segurança dos dados em produção](production-data-safety.md)

## Tópico 4 em Solo Consegna

A seção **4. Note sulla Pulizia** usa o campo de observações existente também
em ordens Solo Consegna. A visibilidade segue as permissões atuais da ordem.
O texto pode aparecer na coluna de notas já existente no CSV do A Receber.

A migração `20261219124212` valida as definições esperadas da restrição e da
função de salvamento antes de substituir ambas na mesma transação. O SQL
permite observações em `cleaning_notes` e preserva as demais condições de
Solo Consegna. A migração atua somente na validação do banco. A
validação da restrição lê a tabela sob bloqueio exclusivo em uma transação
curta, com limite de espera de 5 segundos e limite de 30 segundos por comando.
A versão `d8fb71e` continua compatível. Ao salvar uma ordem Solo Consegna
existente, o formulário antigo omite a nota e a função preserva seu valor.
[SQL da migração](../supabase/migrations/20261219124212_allow_solo_consegna_notes.sql)

No Docker, a contagem, a unicidade e o conteúdo das ordens e atribuições de
teste coincidiram antes e depois da migração. Passaram 296 verificações pgTAP
e nove cenários de navegador. O teste Solo Consegna confirmou o cadastro e a
edição da nota, a leitura pelo responsável e o fechamento por € 10,00 com a
nota na coluna já existente do CSV. Também passaram os 441 testes
unitários, a análise de lint, a verificação de tipos e a compilação.

Uma publicação requer a revisão, a simulação, o ensaio isolado e as demais
barreiras da política de produção. Após autorização específica, aplicar a
migração antes da aplicação, comparar as invariantes e observar o salvamento
e os recebíveis. Em caso de regressão, reimplantar `d8fb71e` mantendo as notas
gravadas e o schema expandido. Eventuais correções devem ser progressivas.

## Tópico 5 em Solo Consegna

A seção **5. Servizi Extra** mostra apenas **Descrizione dei servizi** em
ordens Solo Consegna. Administrador e secretária usam o salvamento da ordem.
O extrato A Receber já leva o texto à coluna **Descrizione servizio extra**,
na linha da ordem concluída. O valor dos extras é € 0,00 e o total da
entrega é € 10,00.

A migração `20261219135137` exige as definições da restrição e da função de
salvamento instaladas pela migração `20261219124212` e valida as permissões
esperadas. A restrição expandida admite texto no campo existente, com as
mesmas validações de equipe, horários e valores. O SQL atua sobre a
validação do banco e preserva as linhas existentes. A validação da
restrição lê a tabela sob bloqueio exclusivo em uma transação com limite de
5 segundos de espera pelo bloqueio e 30 segundos por comando. Ao editar
uma ordem Solo Consegna, a versão `351abd9` omite a descrição e a função
preserva o valor gravado.
O formulário novo pode limpar o campo ao gravá-lo vazio.
[SQL da migração](../supabase/migrations/20261219135137_allow_solo_consegna_extra_description.sql)

No Docker, a contagem, a unicidade e o conteúdo das ordens e atribuições
de teste coincidiram antes e depois da migração. Passaram 297 verificações
de banco e nove cenários de navegador. O teste Solo Consegna confirmou
que o tópico 5 exibe apenas a descrição, que a secretária pode cadastrar,
limpar e editar o texto e que a ordem concluída sai no CSV com a descrição,
€ 0,00 de extras e total de € 10,00. Também passaram os 441 testes unitários,
o lint, a verificação de tipos e a compilação local.

Uma publicação requer revisão, simulação, ensaio isolado e as demais
barreiras da política de produção. Com autorização específica, aplicar a
migração antes da aplicação, comparar as invariantes e validar o formulário
e o extrato. Em caso de regressão, reimplantar `351abd9` com o schema
expandido para preservar descrições já salvas.
