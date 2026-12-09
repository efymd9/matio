# Ранбук: тарифы подписки (#537) — выкладка, репетиция, запуск, откат

Живой документ: поменялся порядок, флаг скрипта или итог репетиции — обновить
здесь тем же PR. Карта инфраструктуры — `/devops` → «Тарифы подписки»;
правила — CLAUDE.md → «Subscriptions» / «Billing portal».

**Что выкладывается.** Три тарифа — Standard $14.99 (`STRIPE_PRICE_STANDARD`),
Premium $25 (`STRIPE_PRICE_MONTHLY`, все подписчики до #537), Superfan $49
(`STRIPE_PRICE_SUPERFAN`) — и смена тарифа в портале Stripe через НАШУ
конфигурацию портала (`STRIPE_PORTAL_CONFIGURATION`). Код уезжает «тёмным»:
пока задана только `STRIPE_PRICE_MONTHLY` и нет `STRIPE_PORTAL_CONFIGURATION`,
всё видимое как сегодня — кроме claim'а `max_resolution: "1080p"` в
не-премиальных токенах воспроизведения и свойства `subscription_tier` в двух
событиях аналитики.

**Порядок обязателен**: миграция → код → `pnpm stripe:tiers --apply` → (только
в день запуска UI) переменные. Скрипт никогда не пишет в дефолтную
конфигурацию портала, поэтому до последнего шага ни один билд — ни старый, ни
новый — не показывает смену тарифа.

## Стенд (песочница Stripe, проект `matio-staging`, ветка Neon стенда)

1. `DATABASE_URL=<стенд> pnpm db:migrate`. Проверить: `\d subscriptions`
   показывает `tier subscription_tier not null default 'premium'`. Миграция
   ставит `SET LOCAL lock_timeout = '5s'`: если вебхук держит транзакцию,
   она падает целиком — повторить.
2. Влить PR, дождаться READY деплоя стенда, `/api/healthz` →
   `"environment":"staging"`.
3. Убедиться, что у вебхук-эндпоинта стенда включены
   `checkout.session.completed`, `customer.subscription.created/updated/deleted`,
   `invoice.paid`, `invoice.payment_failed`. Менять ничего не нужно —
   `subscription_schedule.*` не подписываются намеренно.
4. Сухой прогон:
   `STRIPE_SECRET_KEY=sk_test_… pnpm -s stripe:tiers --premium-price <цена Premium стенда>`.
   Прочитать план и аудит. Отказ (exit 3) — причина в строке `refused: …`;
   ничего не записано.
5. Повторить с `--apply` (`--rename-premium` — только если репетируем
   переименование, решение владельца F4). Записать три напечатанных id.
6. В Vercel стенда: `STRIPE_PRICE_STANDARD`, `STRIPE_PRICE_SUPERFAN`,
   `STRIPE_PORTAL_CONFIGURATION`. Передеплоить стенд.
7. Провести репетицию (ниже). Потом снова шаг 4: должно быть «up to date» и
   ни одного `would …`.

## Продакшн

8. `DATABASE_URL=<прод> pnpm db:migrate` — **до** релиза с кодом, в тихий
   момент. Таймаут блокировки — повторить.
9. Релиз → approve `release-production` → `/api/healthz` показывает версию.
10. Владелец, в своём shell:
    `STRIPE_SECRET_KEY=sk_live_… pnpm -s stripe:tiers --premium-price price_1UDhk3CGXbzphNyzGUObyyrc`
    (сухой прогон). Аудит: около 57 подписок на цене тарифа, 0 на другой
    цене / с несколькими позициями / с расписанием. Подписка на цене, которой
    нет в `products[]` конфигурации, в портале не переключится — до запуска их
    должно быть 0.
11. Повторить с `--apply`. Флаги:
    - `--downgrade immediate`, пока не пройдена R8;
    - `--proration create_prorations`, если R3 показала, что отклонённый
      апгрейд остаётся применённым с `past_due`;
    - `--portal-products` — по решению владельца F2 (по умолчанию все три;
      `standard,premium` — без Superfan).
    Покупателям ничего не видно (кроме имени продукта при `--rename-premium`).
12. **Только в день запуска UI тарифов**: `STRIPE_PRICE_STANDARD` /
    `STRIPE_PRICE_SUPERFAN` (тарифы в checkout) и `STRIPE_PORTAL_CONFIGURATION`
    (смена тарифа) в Vercel Production, затем `deploy-production`
    `workflow_dispatch` живого тега, approve владельца. После: владелец
    открывает «Manage subscription» на настоящем аккаунте — тарифы видны,
    отмена на месте; в Sentry нет `fallback:portal_default`; сухой прогон —
    «up to date».
13. **До любого 4K-ингеста**: аудит только на чтение — `subscriptions.tier`
    каждой строки с доступом совпадает с тарифом её цены в Stripe. Иначе
    строка без известного тарифа получит 4K дешевле.
14. **Откат / перезеркаливание**:
    - откатывать код при живой `STRIPE_PORTAL_CONFIGURATION` — СНАЧАЛА снять
      переменную и передеплоить, потом откат (старое зеркало не должно видеть
      переключений);
    - отложенный даунгрейд, созданный под нашей конфигурацией, на дефолтной
      клиент сам снять не может: перед откатом снять список подписок с
      расписанием (строка аудита сухого прогона) и решить, кого предупредить;
    - после обратной выкладки (или правки env): в Stripe Dashboard найти
      события `customer.subscription.updated` за окно и для каждой
      затронутой подписки сделать no-op правку metadata — придёт свежий
      `customer.subscription.updated`, зеркало пересчитает тариф по цене;
    - контракт схемы (`DROP COLUMN tier; DROP TYPE subscription_tier;`) в
      откат кода не входит никогда — только миграцией последней, после
      READY-билда, который колонку не называет.

## Репетиция на стенде

**P0 — сделано до мержа (основная сессия).** Mux принимает и исполняет
top-level claim `max_resolution` на подписанном воспроизведении: `"720p"`
убирает 1080p-рендишн из манифеста, `"1080p"` — без изменений, сочетается с
`asset_start_time` / `asset_end_time`, нераспознанное значение — 400 от Mux.
Дату и результат — в тело PR.

После шагов 1–6:

| # | Проверка | Ожидается |
|---|---|---|
| S1 | Раскодировать токен `/api/playback-token` для вошедшего неподписчика на member-эпизоде; для тестового подписчика Premium; токен героя `/api/hero-preview-token` | `max_resolution:"1080p"`; без claim'а; клип + 1080p. Всё играет |
| S2 | `/checkout` без тарифа и с `?tier=gold` | Сессия на $25; форма Stripe показывает $25; в PostHog `checkout_started.subscription_tier = premium` |
| S3 | `/checkout?tier=standard` и `?tier=superfan` | Сессии $14.99 / $49; InitiateCheckout value 14.99 / 49; в логах нет `tier price amount differs` |
| S4 | Купить Standard (4242) | Одна строка с `tier='standard'`; один Purchase / `subscribe_succeeded` на 14.99 с `subscription_tier: standard`; в токене `max_resolution:"1080p"` |
| S5 | Этим подписчиком открыть `/checkout?tier=superfan` | Попадает на `/subscribe` с карточкой «уже подписан» |
| R1 | Временно снять `STRIPE_PORTAL_CONFIGURATION` (+ редеплой) | `/api/billing-portal` — сегодняшний портал; отмена работает |
| R2 | В портале апгрейд Standard→Premium, затем Premium→Superfan (4242) | Пропорциональный инвойс оплачен сразу; тот же `stripe_subscription_id`, по-прежнему одна строка, `tier` обновлён; `current_period_end` не сдвинулся; ни Purchase, ни `subscribe_succeeded`, ни маяка ChatGPT Ads; следующий токен без ограничения |
| R3 | Апгрейд с картой по умолчанию `4000000000000341` | Записать точно: ошибка в портале или смена применена + `past_due` или `pending_update`, и что в строке. **Определяет флаг `--proration`** (строка в `docs/registry.md`) |
| R4 | Апгрейд с 3DS-картой `4000002500003155` | Аутентификация проходит в портале; итог отзеркален |
| R5 | Даунгрейд Premium→Standard в конце периода на клиенте с test clock, затем часы за конец периода | До: у подписки `schedule`, строка premium, без ограничения. После: строка standard, инвойс продления $14.99, токен с ограничением, `schedule` null. Если портал не даёт выбрать тариф клиенту с test clock — тестовая цена с коротким интервалом (непоказательно, отметить) |
| R6 | При отложенном даунгрейде: `?flow=plan`; снять отложенное изменение; отдельно — отмена в портале | Deep link отклонён → warn `billing-portal: plan flow refused`, портал открывается на нашей конфигурации и предлагает снять отложенное изменение; снятие оставляет тариф; отмена зеркалится в `cancel_at_period_end` / `cancel_at`. Ещё: `?flow=plan` на подписке с `cancel_at_period_end` — записать, снимает ли смена тарифа отмену |
| R7 | После границы из R5 | В `sub.metadata` нет ключей `capi_*` |
| R8 | `DATABASE_URL=<стенд> STRIPE_SECRET_KEY=sk_test_… pnpm erase-user <id> --apply` для пользователя с отложенным даунгрейдом | Если Stripe отказал в отмене — расписание снято (`subscriptionSchedules.release`), `cancel_at_period_end` стоит; записать, отказал ли Stripe вообще и с каким кодом. **Открывает `--downgrade period_end` в проде** |
| R9 | `?flow=plan` подписчиком; неподписчиком; с заведомо неверной `STRIPE_PORTAL_CONFIGURATION` | Выбор тарифа; обычный портал; откат на дефолтную конфигурацию с предупреждением в Sentry (`fallback:portal_default`), не `/support` |
| R10 | Только при переименовании | Как имя продукта читается в новых и уже выставленных инвойсах, квитанциях, Checkout и портале |
| R11 | Бесплатный режим на стенде (снять `PAYMENTS_ENABLED`, редеплой) | Портал открывается на дефолтной конфигурации; токен строки premium по-прежнему без ограничения |
| R12 | Снова сухой прогон `stripe:tiers` | «up to date», ни одного `would …` |

Итоги R3 и R8 — в тело PR и в соответствующие строки `docs/registry.md`.
