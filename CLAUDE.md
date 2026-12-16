@AGENTS.md

# Veda Bene — Contexto do Projeto

**Veda Bene** é uma empresa de limpeza de imóveis em Roma (Itália), especializada em short-term rentals (Airbnb). Este sistema é um **CRM/ERP operacional** que centraliza imóveis, ordens de serviço (OS), funcionários e finanças.

## Dois tipos de clientes
- **B2B (Rental)**: agência imobiliária com múltiplos imóveis → `agency → properties → service_orders`
- **B2C (Particular)**: proprietário individual → `owner → property → service_orders`

## Cinco perfis de acesso (roles)
| Role | Permissões |
|------|-----------|
| `admin` | Acesso total, incluindo os módulos A Receber e A Pagar |
| `secretaria` | Imóveis + OS, sem acesso aos módulos financeiros nem aos preços dos imóveis |
| `limpeza` | Suas próprias OSs até hoje (hora de Roma) + dados básicos do imóvel (sem preços) |
| `consegna` | Suas próprias OSs até hoje (hora de Roma), somente leitura |
| `cliente` | Seus imóveis e O.S. com Pulizia atribuída, sem nomes de responsáveis. Abertas somente no dia de Roma, em andamento e concluídas conforme os filtros |

## Decisões arquiteturais críticas

As decisões com maior peso e nuance estão registradas em [`docs/decisions/`](docs/decisions/):

- [ADR 001](docs/decisions/001-rls-via-app-role-no-jwt.md) — RLS via `app_role` no JWT (por que policies comparam `= '"admin"'` e não `= 'admin'`)
- [ADR 002](docs/decisions/002-cls-via-filtro-select.md) — decisão histórica de CLS via filtro de `select()`, supersedida pela ADR 018
- [ADR 003](docs/decisions/003-cliente-b2c-via-email-match.md) — Identificação de cliente B2C via match de email (função `client_property_ids` SECURITY DEFINER)
- [ADR 004](docs/decisions/004-proxy-ts-em-vez-de-middleware-ts.md) — `proxy.ts` em vez de `middleware.ts` (convenção do Next.js 16)
- [ADR 005](docs/decisions/005-rls-helpers-em-schema-privado.md) — Helpers privilegiados de RLS ficam em schema privado, não em `public`
- [ADR 006](docs/decisions/006-rpcs-privilegiadas-sem-execucao-direta.md) — RPCs `SECURITY DEFINER` em `public` não ficam executáveis diretamente por `anon`/`authenticated`
- [ADR 007](docs/decisions/007-exposicao-de-notas-de-limpeza-para-todos-os-perfis.md) — Notas de limpeza são visíveis para todos os perfis que já podem ler a OS
- [ADR 008](docs/decisions/008-controles-seguranca-autenticacao.md) — Timeout de sessão por inatividade e bloqueio temporário após falhas de login
- [ADR 012](docs/decisions/012-fotos-privadas-por-ciclo-da-ordem-de-servico.md) — Fotos privadas antes/depois por ciclo, com URLs assinadas e publicação em duas fases
- [ADR 014](docs/decisions/014-fallback-jpeg-e-validacao-integral-de-fotos.md) — Fallback JPEG quando o canvas não codifica WebP e validação integral das variantes no servidor
- [ADR 016](docs/decisions/016-visibilidade-equipe-operacional-somente-ate-hoje.md) — Pulizia e Consegna veem somente O.S. atribuídas até hoje no fuso de Roma
- [ADR 018](docs/decisions/018-confidencialidade-de-colunas-via-grants-e-adapters.md) — grants de coluna + adapters server-only; aplicada e validada remotamente em 2026-08-19

Outras convenções importantes:
- **Integridade dos dados durante desenvolvimento/manutenção (regra absoluta)**: scripts, migrações e operações de manutenção não podem apagar, recriar ou sobrescrever dados e estruturas existentes em produção. Evoluções de banco devem ser incrementais, aditivas e compatíveis; exigem análise de impacto, invariantes verificáveis e rollback não destrutivo. A regra não modifica o CRUD autorizado nem as ações previstas pelas regras de negócio. Leia obrigatoriamente [`docs/production-data-safety.md`](docs/production-data-safety.md) antes de alterar banco, RLS ou Storage.
- **`is_urgent`** na tabela `service_orders`: coluna `GENERATED ALWAYS AS STORED` — não pode ser inserida manualmente. É `true` quando `(checkin_at - checkout_at) <= 3h` (3 horas ou menos).
- **Ordenação de OSs em Aberto**: Na listagem do aplicativo (seção "Aperti") e nos PDFs consolidados de ordens ativas, as ordens de serviço são ordenadas primeiro por `cleaning_date` crescente. Dentro da mesma data, a prioridade é o menor intervalo disponível de limpeza (`checkin_at - checkout_at`). Ordens sem data aparecem por último; dentro de uma data, ordens sem horários de check-in/check-out definidos aparecem após as que possuem uma janela calculável. O desempate final usa `order_number` crescente.
- **Visibilidade da equipe operacional**: `limpeza` e `consegna` só podem ler O.S. atribuídas ao próprio usuário com `cleaning_date <= hoje` em `Europe/Rome`; passado permanece visível e data nula é bloqueada. A regra canônica fica no RLS por meio de `private.operational_staff_service_order_ids()` e é espelhada no DAL. `consegna` permanece somente leitura. Ver ADR 016.
- **Supabase clients**: `utils/supabase/{client,server,middleware}.ts` para uso comum. `utils/supabase/admin.ts` é um adapter admin server-only; não exporta o client service-role bruto e expõe apenas operações administrativas explícitas. O `middleware.ts` aqui é convenção do `@supabase/ssr`, não do Next.js — o arquivo de proxy do Next.js está na raiz como `proxy.ts` (ver ADR 004).
- **Segurança de autenticação**: login por senha passa por `POST /api/auth/login` para aplicar bloqueio server-side após falhas; sessões autenticadas expiram após 45 minutos de inatividade. Ver ADR 008 antes de alterar login, sessão, cookies de atividade ou `public.auth_login_attempts`.
- **Funções privilegiadas**: helpers de RLS com `SECURITY DEFINER` devem ficar em schema privado; RPCs privilegiadas em `public` não devem conceder `EXECUTE` direto a `anon`/`authenticated` sem ADR/revisão explícita.
- **Confidencialidade de colunas**: a versão atual remove `SELECT`, `TRUNCATE`, `REFERENCES`, `TRIGGER` e `MAINTAIN` table-level de `authenticated` em `profiles`, `properties` e `service_orders`, preserva `INSERT`/`UPDATE`/`DELETE`, concede `SELECT` somente em colunas seguras e usa `lib/server/data-access/sensitive-data.ts` para PII, remuneração, preços e valores restritos. Até `admin` não lê essas colunas diretamente pela Data API. O cutover remoto da Sprint 05 foi aplicado e validado em 2026-08-19; ver ADR 018.
- **Preço da OS**: calculado no Server Action ao criar/atualizar (busca `base_price` + `extra_per_person` do imóvel), nunca pelo cliente. `secretaria` pode escolher `pricing_mode`, mas não recebe `base_price` nem valores calculados no navegador.
  - Fórmula centralizada em `calculateTotalPrice` (`lib/server/pricing.ts`). Para OS **já existente**, carregue o contexto com `loadOrderPricingContext(supabase, orderId, overridePropertyId?)` antes de chamar — não replique os fetches inline.
- **Horas de uma OS**: para métricas operacionais, dashboards de produtividade e histórico, use `resolveOrderHours(order, property)` em `lib/server/hours.ts` — retorna `worked_minutes/60` quando registrado, ou `avg_cleaning_hours` do imóvel como fallback. Para remuneração/extrato a pagar, use `resolveOrderPayableHours(property)`, que considera sempre o `avg_cleaning_hours` do imóvel.
- **Timezone de Referência**: Todo o tratamento de datas e horas de exibição na tela e nos PDFs gerados (inclusive nos relatórios operacionais e extratos Payable/Receivable) utiliza obrigatoriamente o timezone da Itália: `Europe/Rome`. Timestamps `TIMESTAMPTZ` do banco devem ser convertidos e formatados especificando `timeZone: 'Europe/Rome'`. Para formatação de UI, prefira `formatInRomeTimezone` em `lib/utils/date-rome.ts`.
  - O relógio do cabeçalho (`DateTimeDisplay.tsx`) é uma fonte externa de tempo: usa `useSyncExternalStore`, retorna `null` no snapshot de servidor e só formata a data após a hidratação. Não substitua esse padrão por uma flag `mounted` atualizada sincronicamente em `useEffect`, pois ele gera erro de lint e uma renderização em cascata evitável.
- **Sincronização de Filtros de URL**: Em `ServiceOrderList.tsx`, as props recebidas do servidor (`initialQ`, `initialStartDate`, etc.) são sincronizadas com o estado local durante a fase de renderização (*render-phase prop sync*), evitando espelhamento via `useEffect`. Isso previne loops de navegação reentrante via `router.replace` e erros de estouro de pilha (`JAVASCRIPT-NEXTJS-F`).
- **Proteção contra Tradução Automática e Autofill (DOM)**: Em `Input.tsx`, `LoginPage` e `ServiceOrderListTable.tsx`, textos dinâmicos e rótulos são envolvidos em tags `<span>` e exceções de DOM causadas por extensões/preenchimento automático/Google Translate são ignoradas em `sentry.client.config.ts` (`JAVASCRIPT-NEXTJS-G` e `JAVASCRIPT-NEXTJS-5`).
- **Key Boundaries para Componentes com Hooks**: Em `ServiceOrderListTable.tsx`, elementos renderizados condicionalmente contendo hooks internos (como `LiveTimer.tsx` e `TrackingActions`) possuem delimitadores `key` explícitos por item para prevenir falhas de reconciliação de hooks no React 19 (`JAVASCRIPT-NEXTJS-C`).

## Documentos de referência
- [`docs/production-data-safety.md`](docs/production-data-safety.md) — política obrigatória de preservação de dados, migrações e rollback em produção
- [`docs/sensitive-data-matrix.md`](docs/sensitive-data-matrix.md) — matriz canônica final de campos sensíveis, grants, papéis, casos de uso e seams server-only das Sprints 03/05
- [`docs/service-orders.md`](docs/service-orders.md) — regras atuais da listagem, filtros, prioridade operacional e PDFs de Ordens de Serviço
- [`docs/operational-service-order-visibility.md`](docs/operational-service-order-visibility.md) — impacto, testes, implantação e rollback da janela da equipe operacional
- [`docs/maintenance/README.md`](docs/maintenance/README.md) — índice de correções relevantes, atualizações de dependências, validações e implantações
- `~/Downloads/prd-veda-bene.md` — PRD completo (schema SQL, RLS, padrões de código)
- `~/Downloads/Spec_1.md` — Plano tático de implementação arquivo a arquivo (derivado do PRD)

## Estado atual
Etapas 0–8 concluídas. O histórico da evolução técnica concluída está em
[`docs/evolution/`](docs/evolution/) e deve ser consultado quando mudanças
tocarem DAL/data access, autorização/validação, service orders,
reporting/exports/dashboard, Supabase/Postgres/RLS ou helpers/RPCs
privilegiados. Componentes UI compartilhados em `components/ui/`.
