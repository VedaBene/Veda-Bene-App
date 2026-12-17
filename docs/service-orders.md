# Ordens de Serviço — Regras de listagem e exportação

Este documento registra os comportamentos operacionais da listagem de Ordens de
Serviço que não justificam um ADR, mas precisam permanecer consistentes entre a
tela e os PDFs.

## Listagem e filtros

- A tela separa ordens `open`, `in_progress` e `done` nas seções **Aperti**,
  **In corso** e **Completati**.
- A busca textual localiza ordens pelo nome do imóvel. O antigo seletor de
  imóvel foi removido da interface por ser redundante com essa busca.
- Existem filtros independentes por responsável de **Pulizia** e de
  **Consegna**, além do período por `cleaning_date`.
- Para os perfis operacionais `limpeza` (Pulizia) e `consegna`, a listagem mostra
  somente ordens atribuídas ao próprio funcionário com `cleaning_date` menor ou
  igual a hoje em `Europe/Rome`. O limite é superior: ordens atrasadas e o
  histórico continuam visíveis; ordens sem data e ordens de amanhã em diante
  são ocultadas. A regra também protege acesso direto por ID e API por meio do
  RLS, conforme o [ADR 016](decisions/016-visibilidade-equipe-operacional-somente-ate-hoje.md).
- Para `cliente`, toda O.S. precisa pertencer a um imóvel vinculado à conta e
  ter ao menos um responsável de Pulizia na relação atual. Em **Aperti**, a
  data agendada precisa ser o dia corrente de Roma. A política vale para a
  listagem, o detalhe e a Data API. Contadores e PDFs usam essa mesma seleção.
  Ver [visibilidade das O.S. para clientes](client-service-order-visibility.md).
- Os filtros por funcionário são ocultados para Pulizia e Consegna. Seus filtros
  de período continuam disponíveis para consultar o histórico, mas não podem
  ampliar a janela autorizada além de hoje.
- Os filtros são validados no servidor e aplicados igualmente às ordens ativas,
  às concluídas e aos dados enviados aos respectivos PDFs.
- O filtro de Pulizia considera a relação de múltiplos responsáveis em
  `service_order_cleaning_staff`; o filtro de Consegna usa
  `service_orders.consegna_staff_id`.
- A implementação do filtro de Pulizia aplica o critério diretamente na relação
  `service_order_cleaning_staff` e mantém separada a relação usada para exibir a
  equipe completa da OS. O diagnóstico, a motivação e a homologação estão no
  [registro de manutenção do filtro por funcionário](maintenance/2026-09-16-service-order-cleaning-staff-filter.md).
- Sem filtros, **Completati** exibe a totalidade das ordens concluídas na data corrente de Roma (Modo Diário), sem limite de paginação física no banco de dados. O indicador de contagem exibe a quantidade total de ordens concluídas encontradas (`doneTotalCount`), mantendo a perfeita simetria com as linhas exibidas e os relatórios. Com filtros ativos, a listagem da tela é paginada em lotes de 20 itens, mas o PDF de concluídas recebe a totalidade dos registros filtrados (`doneForExport`), sem paginação.
- O perfil `cliente` não recebe a lista de funcionários usada nos filtros e
  continua sem visualizar nomes de responsáveis, conforme o contrato de
  visibilidade do sistema.

## Prioridade operacional das ordens ativas

A mesma regra deve ser usada nas seções **Aperti** e **In corso** e no PDF de
ordens ativas. O comparador canônico está em
`components/service-orders/ordering.ts`.

Ordem dos critérios:

1. `cleaning_date` crescente: ordens vencidas e do dia aparecem antes das datas
   futuras.
2. Dentro da mesma data, menor janela de limpeza, calculada por
   `checkin_at - checkout_at`.
3. Dentro de uma data, ordens sem uma janela calculável aparecem depois das que
   possuem check-in e check-out válidos.
4. `order_number` crescente como desempate final.
5. Ordens sem `cleaning_date` aparecem por último.

Consequentemente, uma ordem futura nunca ultrapassa uma ordem de data anterior
apenas por possuir uma janela de limpeza menor.

## Informações exibidas

- `cleaning_notes` é exibido na listagem e no PDF. Sua visibilidade para os
  perfis autorizados a ler a ordem segue o [ADR 007](decisions/007-exposicao-de-notas-de-limpeza-para-todos-os-perfis.md).
- Para ordens concluídas, a tela e o PDF apresentam, em sequência:
  - horário exato de conclusão, vindo de `completed_at`;
  - tempo efetivo de limpeza, vindo de `worked_minutes`.
- Esses valores são apenas formatados para exibição. A conclusão e o cálculo do
  tempo continuam pertencendo ao fluxo de finalização da ordem.

## Rastreamento do tempo de limpeza

- `admin`, `secretaria` e o funcionário de `limpeza` associado à OS usam os
  mesmos pop-ups de início e finalização na listagem e no detalhe da ordem.
- Iniciar registra `started_at` e move a OS para `in_progress`. Finalizar a
  limpeza registra `completed_at` e as notas de conclusão. `worked_minutes` é
  calculado pelo banco a partir desses dois horários. Se faltar a entrega, a
  ordem continua em **In corso** e o cronômetro para.
- Uma OS `in_progress` sem `started_at`, criada pelo fluxo legado de mudança
  direta de status, oferece novamente a ação de início para recuperar o
  rastreamento antes de permitir a conclusão.
- As transições são condicionais no servidor para que operações simultâneas não
  sobrescrevam os horários já registrados.
- Administrador e secretária podem reabrir a limpeza de uma OS. A reabertura limpa
  `started_at`, `completed_at` e as notas de conclusão, incrementa
  `cleaning_cycle` e preserva a confirmação da entrega e as fotos dos ciclos anteriores.

## Consegna

- Administrador e secretária podem cadastrar **Solo Consegna** com data
  programada e um responsável pela entrega. Na conclusão, essa ordem entra
  no **A Receber** pelo valor fixo de € 10,00.
- Em ordens mistas, as duas atividades são confirmadas separadamente, inclusive
  se forem atribuídas à mesma pessoa. O responsável pela entrega, a secretária
  e o administrador podem usar **Completa consegna**. Quando só faltar a
  entrega, o botão ou o aviso **Consegna da completare** aparece em amarelo.
- Quando a secretária ou o administrador confirma a entrega, a O.S. registra
  a conta que confirmou e identifica o funcionário designado como responsável
  pela CONSEGNA no CSV.
- O encerramento geral registra `closed_at`. O horário exato da entrega fica
  disponível na aplicação para administrador, secretária e responsáveis
  vinculados à ordem. O CSV administrativo do **A Receber** inclui os nomes da
  limpeza e da entrega após **Immobile**.
- O fluxo passa a valer para ordens ativas e novas quando a configuração for
  habilitada. As ordens encerradas antes da ativação conservam seus dados e a
  regra de reabertura anterior. [Plano de implementação e homologação](service-order-consegna-implementation-plan.md)

## Fotos antes e depois da limpeza

- Com `CLEANING_PHOTOS_ENABLED=true`, os pop-ups de início e conclusão aceitam
  até oito fotos opcionais para as fases `before` e `after`.
- As imagens são comprimidas no navegador, gravadas em bucket privado e só
  aparecem após verificação server-side.
- A galeria fica no detalhe de uma O.S. concluída e organiza fotos por ciclo,
  separando claramente **Prima** e **Dopo**.
- Clientes veem somente fotos de suas próprias O.S. concluídas; exclusão é
  exclusiva do administrador.
- Arquitetura, limites, implantação e rollback estão documentados em
  [`service-order-photos.md`](service-order-photos.md) e no [ADR 012](decisions/012-fotos-privadas-por-ciclo-da-ordem-de-servico.md).

## PDFs por status

- A exportação de concluídas contém somente `done`.
- O PDF de concluídas sem filtros ativos (Modo Diário) exibe a data corrente de Roma formatada como "DD/MM/YYYY (Oggi)" em seu cabeçalho.
- A exportação de ordens em aberto ("Aperti") contém apenas ordens com status `open`.
- A exportação de ordens em andamento ("In corso") contém apenas ordens com status `in_progress`.
- Cada botão exporta os dados já submetidos aos filtros correntes.
- Para Pulizia e Consegna, o cabeçalho dos PDFs ativos sem período manual informa
  explicitamente o limite até hoje, em vez de indicar “Tutte le date”.
- Os PDFs de ordens ativas ("Aperti" e "In corso") usam a prioridade operacional descrita acima; o de concluídas preserva a ordem retornada pela consulta de concluídas.
- Os botões de exportação de PDF de todas as seções são desabilitados visualmente e funcionalmente (via flag `isSyncing`) caso o estado de filtros local do cliente esteja desalinhado com o servidor (durante o debounce de digitação ou o tempo de carregamento da transição assíncrona com `useTransition`), blindando o sistema contra geração de relatórios com dados inconsistentes.
- Para manter o documento compacto, os campos de ocupação usam:
  - `OSPITI` → `PX`
  - `LETTI MATRIMONIALI` → `M`
  - `LETTI SINGOLI` → `S`
  - `DIVANI LETTO` → `DL`
  - `POLTRONE LETTO` → `PL`
  - `BAGNI` → `WC`
  - `BIDET` → `BID`
- O PDF de ordens ativas segue a ordem canônica **O.L. | Immobile | Check-in |
  Check-out | Utente | Consegna | PX | M | S | DL | PL | WC | BID | Culle | Note
  Pulizia**. O PDF de concluídas conserva **Conclusione / Tempo** depois de
  Check-out e aplica a mesma sequência às demais colunas.
- O responsável pela limpeza é apresentado sob o título **Utente**. Quando ao
  menos uma ordem possui responsável visível, o PDF inclui **Utente** e/ou
  **Consegna** antes das colunas de ocupação. Ordens sem atribuição exibem `—`;
  quando nenhum nome está disponível, a respectiva coluna é omitida para
  preservar o espaço.
- Todo o conteúdo do documento é exibido em caixa alta e centralizado, exceto o
  nome do imóvel, que fica alinhado à esquerda e em negrito para facilitar a
  leitura.
- Os conteúdos das colunas **Utente**, **Consegna** e **Note Pulizia** são
  exibidos em negrito para reforçar sua hierarquia visual.
- Check-in é exibido como `DD/MM HH:mm`; Check-out usa `HH:mm DD/MM`. As duas
  informações permanecem em uma única linha, sem o ano, e são formatadas
  explicitamente em `Europe/Rome`.
- Quando Check-in e Check-out pertencem ao mesmo dia em Roma, somente os
  horários aparecem em negrito. Quando pertencem a dias diferentes, a data do
  Check-in aparece em vermelho e negrito, inclusive no PDF de concluídas.
- Em PDFs de ordens abertas ou em andamento, os horários de Check-in e Check-out
  ficam vermelhos quando `is_urgent` é verdadeiro. A regra persistida considera
  urgente a janela de até três horas, inclusive exatamente três horas; o PDF
  consome o indicador calculado, sem duplicar o cálculo. Ordens concluídas não
  recebem o destaque histórico de urgência, em conformidade com a listagem.
- Os totais de ocupação com valor maior que zero são exibidos em uma tabela
  horizontal centralizada, com cabeçalhos e valores alinhados.
- Nos PDFs de abertas, em andamento, concluídas e check-in, `PL` exibe
  exclusivamente `armchair_beds` de cada ordem e sua soma no rodapé, sem
  incorporar poltronas-cama a `S`, `DL` ou `PX`. A coluna permanece na tabela
  principal com `—` quando o valor é zero ou ausente; o total `PL` só aparece
  quando sua soma é maior que zero, seguindo a regra dos demais campos.
- Os nomes usados no PDF são os mesmos do `ServiceOrderListItem`. O perfil
  `cliente` continua sem recebê-los no DTO e, consequentemente, não exibe essas
  colunas.

## Pontos de manutenção

- Consulta, filtros e DTOs: `lib/server/data-access/service-orders.ts` e
  `lib/server/validation/contracts.ts`.
- Histórico da correção do filtro por funcionário: [registro de manutenção de
  2026-09-16](maintenance/2026-09-16-service-order-cleaning-staff-filter.md),
  com os relatórios detalhados das etapas de diagnóstico e homologação.
- Orquestração da listagem: `components/service-orders/ServiceOrderList.tsx` (a sincronização entre props de URL e estado local é feita durante a fase de renderização, sem `useEffect`, evitando loops de navegação reentrante).
- Tabela e cartões: `components/service-orders/ServiceOrderListTable.tsx` (textos dinâmicos são envelopados em `<span>` para proteção DOM e elementos condicionais com hooks usam delimitadores `key` por item para estabilidade do React 19).
- Impressão/PDF: `components/service-orders/ServiceOrderActiveExport.tsx`.
- Ordenação compartilhada: `components/service-orders/ordering.ts` e seu teste
  `components/service-orders/ordering.test.ts`.
- Formatação de data/hora de Roma: `lib/utils/date-rome.ts`. O relógio do
  cabeçalho fica em `components/ui/DateTimeDisplay.tsx`.

## Fuso Horário de Referência (Timezone)

Todo o sistema utiliza o fuso horário oficial da Itália, `Europe/Rome`, como referência para manipulação, armazenamento e exibição de dados temporais.
- A exibição e formatação de datas e horas na tela e nos relatórios PDF (inclusive de extratos a pagar/receber) utilizam `Europe/Rome` na conversão de timestamps TIMESTAMPTZ, garantindo que o fuso horário do usuário (ex: no Brasil) não desloque as datas das limpezas.
- Os campos de formulário de check-out e check-in (`checkout_at` e `checkin_at`) capturam valores no formato de parede (`<input type="datetime-local">`) e utilizam exclusivamente os utilitários de `lib/timezone.ts` (`toRomeIsoString` na submissão e `toRomeLocalInputValue` na hidratação), convertendo valores de parede para UTC ISO no instante de Roma e vice-versa, conforme o [ADR 013](decisions/013-padronizacao-fuso-horario-rome-timestamps.md). É estritamente proibido utilizar manipulação ingênua de strings como `.slice(0, 16)`.
- **Opcionalidade de Check-in, Check-out e Data Pulizia**: Os três campos de visita (`cleaning_date`, `checkout_at` e `checkin_at`) são inteiramente opcionais tanto para o perfil **Secretária** quanto para **Administrador**. O formulário utiliza a diretiva `noValidate` para evitar que navegadores bloqueiem a submissão com erros nativos de `badInput` caso o usuário selecione uma data sem hora. Há botões de limpeza rápida ao lado de cada campo e sanitização defensiva no backend (`optIsoDateStr`), persistindo `NULL` no banco de dados quando vazios ou incompletos.
- O cálculo do Modo Diário no servidor (todayStr) utiliza o fuso `Europe/Rome`.
- O teto de visibilidade da equipe operacional é o próprio dia de Roma,
  calculado no DAL e no PostgreSQL. A página é atualizada ao voltar ao foco após uma
  virada de data em Roma.
- O relógio em tempo real exibido no cabeçalho do painel (`DateTimeDisplay.tsx`) também é sincronizado com o fuso da Itália (`Europe/Rome`). Ele usa `useSyncExternalStore`: o snapshot do servidor retorna `null`, mantendo o mesmo placeholder durante SSR e hidratação; no cliente, um snapshot por segundo passa a alimentar a formatação. Não use uma flag `mounted` atualizada sincronicamente em `useEffect`, pois esse padrão viola o lint e introduz uma renderização em cascata evitável.
