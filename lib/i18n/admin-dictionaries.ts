// String dictionaries for the ADMIN panel only — deliberately separate
// from the public dictionary (lib/i18n/dictionaries.ts, English only since
// #445), which stays untouched. Russian is the admin default; English is
// the secondary locale. The `admin_locale` cookie never affects the
// visitor-facing site language.
//
// Same idiom as the public dict: both locales bundle together, functions
// carry pluralisation / interpolation, and AdminDict = typeof ru keeps
// the two shapes in lockstep. Russian is written first and English mirrors
// it: since #512 the two blocks are rewritten together (plain words, no
// jargon, a delete says what goes with it) — the English is no longer the
// panel's original hard-coded copy.

import { JOB_APPLICATION_RETENTION_MONTHS } from "../job-application";

export type AdminLocale = "ru" | "en";

export const ADMIN_SUPPORTED_LOCALES: readonly AdminLocale[] = ["ru", "en"];
export const DEFAULT_ADMIN_LOCALE: AdminLocale = "ru";

// Russian needs three plural forms (1 сезон / 2 сезона / 5 сезонов, with
// the 11–14 exception) — the English singular/plural ternary is wrong for
// most counts, so dictionary entries pick the noun form here.
function ruPlural(
  n: number,
  [one, few, many]: [string, string, string],
): string {
  const mod10 = Math.abs(n) % 10;
  const mod100 = Math.abs(n) % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

// What deleting a fork PARENT does to its branches (#512):
// episodes.branch_of_episode_id is ON DELETE SET NULL, so each branch
// survives as an ordinary episode — and every public list shows the
// episodes whose branch_of_episode_id is null. A delete dialog has to say so.
function ruBranchesNote(b: number): string {
  return `У эпизода ${b} ${ruPlural(b, ["ветка", "ветки", "веток"])}: развилка исчезнет, а ${
    b === 1
      ? "ветка станет обычным эпизодом и появится"
      : "ветки станут обычными эпизодами и появятся"
  } в списке эпизодов на сайте.`;
}

function enBranchesNote(b: number): string {
  return `This episode has ${b} ${b === 1 ? "branch" : "branches"}: the fork disappears and ${
    b === 1 ? "the branch becomes an ordinary episode" : "the branches become ordinary episodes"
  } listed on the site.`;
}

export const ru = {
  language: {
    // The panel's BCP 47 tag, for `lang` on subtrees a portal renders
    // outside the admin shell (dialogs, select popups) — <html> says "en".
    lang: "ru" as AdminLocale,
    ru: "Русский",
    en: "English",
    switchAria: "Переключить язык админ-панели",
  },
  nav: {
    homeAria: "Главная админ-панели Matio",
    adminBadge: "Админ",
    shows: "Сериалы",
    actors: "Актёры",
    analytics: "Аналитика",
    trackedLinks: "Ссылки",
    ideas: "Идеи",
    careers: "Заявки",
    backToApp: "На сайт",
    sectionsAria: "Разделы админ-панели",
  },
  // Заголовки вкладок браузера (#512): раньше у каждой страницы админки был
  // заголовок публичного сайта, и две открытые вкладки нельзя было отличить.
  pageTitle: {
    suffix: "Админ Matio",
    shows: "Сериалы",
    showNew: "Новый сериал",
    show: "Сериал",
    season: "Сезон",
    episode: "Эпизод",
    actors: "Актёры",
    actorNew: "Новый актёр",
    actor: "Актёр",
    analytics: "Аналитика",
    sessions: "Сессии",
    links: "Ссылки",
    ideas: "Идеи",
    idea: "Идея",
    careers: "Заявки",
    application: "Заявка",
  },
  notFound: {
    title: "Такой страницы нет",
    body: "Запись могли удалить, или ссылка устарела. Данные на сайте это не затронуло.",
    back: "К списку сериалов",
  },
  actorsList: {
    eyebrow: "Каталог",
    title: "Виртуальные актёры",
    total: (n: number) => `всего ${n}`,
    newActor: "Новый актёр",
    noActorsYet: "Актёров пока нет.",
    createFirstActor: "Добавить первого актёра",
    showCount: (n: number) =>
      `${n} ${ruPlural(n, ["сериал", "сериала", "сериалов"])}`,
    edit: "Изменить",
    delete: "Удалить",
    deleteConfirm: (name: string) =>
      `Удалить актёра «${name}»? Он исчезнет со всех страниц сериалов. Это действие необратимо.`,
    searchLabel: "Поиск по актёрам",
    searchPlaceholder: "Имя, адрес страницы или амплуа",
    searchEmpty: "Ни один актёр не подходит под запрос.",
  },
  actorForm: {
    identityKicker: "Основное",
    identityTitle: "Имя, адрес страницы и биография",
    nameLabel: "Имя",
    namePlaceholder: "NOVA",
    slugLabel: "Адрес страницы (slug)",
    slugHint:
      "Строчные латинские буквы, цифры и дефисы. Страница актёра на сайте: /actors/…",
    slugPlaceholder: "nova",
    taglineLabel: "Амплуа",
    taglineHint:
      "Одна строка под именем — например, архетип персонажа.",
    taglinePlaceholder: "ИИ-детектив с тёмным прошлым",
    bioLabel: "Биография",
    bioHint:
      "Показывается во всплывающей карточке на странице сериала и на странице актёра.",
    bioPlaceholder: "Пара предложений о виртуальном актёре.",
    avatarKicker: "Аватар",
    avatarTitle: "Портрет актёра",
    avatarLabel: "Аватар",
    avatarHint:
      "Квадрат 1:1 · от 512×512. Кружок в разделе актёров, попап и страница актёра.",
    createActor: "Создать актёра",
    // Только предупреждение (#512): переадресаций для актёров нет, старый
    // адрес после сохранения просто перестаёт открываться.
    slugChangeWarning: (oldPath: string, indexed: boolean) =>
      `Адрес изменится: ${oldPath} перестанет открываться, переадресации на новый адрес нет.${
        indexed
          ? " Старый адрес есть в карте сайта для поисковиков и в ссылках со страниц сериалов."
          : ""
      }`,
    saveChanges: "Сохранить изменения",
  },
  actorEdit: {
    backToActors: "Актёры",
    viewOnSite: "Открыть на сайте",
    appearsInKicker: "Появления",
    appearsInTitle: "Сериалы с этим актёром",
    noAppearances:
      "Пока не добавлен ни в один сериал. Состав настраивается на странице сериала.",
    asCharacter: (c: string) => `в роли: ${c}`,
    deleteActorDescription:
      "Удаление уберёт актёра со всех страниц сериалов. Это действие необратимо.",
    deleteConfirm: (name: string) =>
      `Удалить актёра «${name}»? Это действие необратимо.`,
    deleteThisActor: "Удалить актёра",
    showDeleted: "удалён",
  },
  showsList: {
    eyebrow: "Каталог",
    title: "Сериалы",
    totalAndPublished: (total: number, published: number) =>
      `всего ${total} · опубликовано ${published}`,
    newShow: "Новый сериал",
    noShowsYet: "Сериалов пока нет.",
    createFirstShow: "Создать первый сериал",
    featured: "На главном баннере",
    justReleased: "Только вышло",
    popular: "Популярное",
    seasonCount: (n: number) =>
      `${n} ${ruPlural(n, ["сезон", "сезона", "сезонов"])}`,
    updatedDate: (date: string) => `обновлено ${date}`,
    delete: "Удалить",
    // Удаление сериала — МЯГКОЕ (softDeleteShow ставит deleted_at): строки
    // остаются в базе, но вернуть сериал из панели нельзя, а адрес занят.
    deleteConfirm: (p: {
      title: string;
      slug: string;
      seasons: number;
      episodes: number;
      published: boolean;
      onBanner: boolean;
    }) =>
      [
        `Сериал «${p.title}» исчезнет из каталога и из админ-панели.` +
          (p.published
            ? " Он сейчас опубликован — его страница перестанет открываться."
            : "") +
          (p.onBanner
            ? " Главный баннер автоматически займёт другой опубликованный сериал, если такой есть. Чтобы выбрать, какой именно, поставьте нужный сериал на баннер на его странице."
            : ""),
        p.seasons > 0
          ? `${p.seasons} ${ruPlural(p.seasons, ["сезон", "сезона", "сезонов"])}` +
            (p.episodes > 0
              ? ` и ${p.episodes} ${ruPlural(p.episodes, ["эпизод", "эпизода", "эпизодов"])} останутся в базе вместе с прогрессом зрителей, но открыть их будет нельзя.`
              : ` ${p.seasons === 1 ? "останется" : "останутся"} в базе, но открыть их будет нельзя.`)
          : null,
        `Вернуть сериал можно только через базу данных. Адрес страницы /shows/${p.slug} останется занят: новый сериал с этим адресом создать не получится.`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    statusDraft: "черновик",
    statusPublished: "опубликован",
    deleteTitle: "Удалить сериал?",
    deleteConfirmLabel: "Удалить сериал",
    filterAria: "Фильтр по статусу",
    filterAll: "Все",
    filterPublished: "Опубликованные",
    filterDraft: "Черновики",
    searchLabel: "Поиск по названию или адресу страницы",
    searchPlaceholder: "Найти сериал…",
    searchEmpty: "По этому запросу сериалов нет.",
    episodeSummary: (total: number, ready: number) =>
      total === 0
        ? "эпизодов нет"
        : `${total} ${ruPlural(total, ["эпизод", "эпизода", "эпизодов"])} · ${ready} готово`,
    noShowsHint:
      "Создайте первый сериал — сезоны и эпизоды добавляются на его странице.",
    noPublished: "Опубликованных сериалов пока нет.",
    noDrafts: "Черновиков нет — все сериалы опубликованы.",
    showAll: "Показать все",
  },
  errorBoundary: {
    title: "Что-то пошло не так",
    unexpectedError: "Произошла непредвиденная ошибка.",
    tryAgain: "Повторить",
    backToAdminHome: "На главную админки",
  },
  analytics: {
    eyebrow: "Аналитика",
    heading: "Дашборд",
    rangeLast24Hours: "последние 24 часа",
    rangeLast7Days: "последние 7 дней",
    rangeLast30Days: "последние 30 дней",
    rangeLast90Days: "последние 90 дней",
    rangeAllTime: "всё время",
    rangeCustom: "произвольный период",
    rangeSelected: "выбранный период",
    touchFirst: "первое касание",
    touchLast: "последнее касание",
    granularityToken: (g: string) =>
      ({
        auto: "авто",
        hour: "по часам",
        hourly: "по часам",
        day: "по дням",
        daily: "по дням",
        week: "по неделям",
        weekly: "по неделям",
        month: "по месяцам",
        monthly: "по месяцам",
      })[g] ?? g,
    kpiSignups: "Регистрации",
    // «до оплаты» — аккаунты, созданные при pay-first покупке
    // (signup_origin='guest_checkout'), сюда не входят: они появляются в
    // момент оплаты и продублировали бы метрику «Новые подписки».
    kpiSignupsSub: (range: string) => `${range} · до оплаты`,
    kpiTrialPreviews: "Превью",
    kpiConversions: "Конверсии",
    kpiConversionsSub: "превью → оплата",
    kpiTrialToPaid: "Сессии → оплата",
    // «по дате старта» — когорта окна считается по старту сессии; конверсия
    // приходит позже (вебхук Stripe), поэтому свежие окна занижены.
    kpiSessionsSub: (converted: number | string, started: number | string) =>
      `${converted}/${started} сессий · по дате старта`,
    kpiMrr: "MRR",
    kpiCancellations: "Отмены",
    // «по дате обновления» — у строки нет canceled_at; окно считается по
    // updated_at (последнее зеркалирование вебхука), это приближение.
    kpiCancellationsSub: (range: string) => `${range} · по дате обновления`,
    kpiActiveSub: (n: number, price: number) =>
      `${n} ${ruPlural(n, ["активная подписка", "активные подписки", "активных подписок"])} × $${price}`,
    // "serviced" = access-granting (active/trialing/past_due) — matches the
    // filter's «С доступом» terminology; «оплачивается» would be wrong for
    // past_due rows mid-retry.
    kpiServicedSub: (n: number | string) => `${n} с доступом`,
    kpiNewSubs: "Новые подписки",
    // Сколько из новых подписок пришло через pay-first гостевую оплату
    // (signup_origin='guest_checkout'). Эти аккаунты НЕ входят в «Регистрации»
    // (создаются в момент оплаты), поэтому показываем их здесь, чтобы
    // гостевые покупки были видны на дашборде.
    kpiNewSubsGuestSub: (range: string, n: number) =>
      `${range} · ${n} ${ruPlural(n, ["гостевая оплата", "гостевые оплаты", "гостевых оплат"])}`,
    sectionAcquisitionFunnel: "Воронка привлечения",
    sectionAcquisitionFunnelHint:
      "60-сек превью · запуск → вовлечение → у пейволла → конверсия",
    funnelPreviewsStarted: "Запущено превью",
    funnelPreviewsStartedHint:
      "Уникальные пары (сессия, сериал) превью за период",
    funnelPlayed: "Воспроизведено (>0 с)",
    funnelPlayedHint: "Превью с зафиксированным воспроизведением",
    funnelReachedPaywall: "Дошли до пейволла (~55 с+)",
    funnelReachedPaywallHint: "Подошли к 60-секундному лимиту превью",
    funnelConverted: "Конвертировались в оплату",
    funnelConvertedHint: "Сессии превью, отмеченные как конвертированные",
    funnelDepthNote: (n: number | string) =>
      `Глубина превью — это последняя сохранённая позиция воспроизведения за сессию, а не суммарное время просмотра: «воспроизведено» занижает совсем короткие превью, которые не успели сохраниться. Средняя глубина ${n} с из лимита 60 с. Строки до 31.05.2026 создавались при открытии страницы (не при нажатии Play) и занижают долю «воспроизведено».`,
    sectionSubscriptions: "Подписки",
    sectionSubscriptionsHintMix: (scope: string) => `распределение · ${scope}`,
    scopeActiveOnly: "только активные",
    scopeAllStatuses: "все статусы",
    scopeAccessGranting: "только с доступом",
    sectionTrend: "Динамика",
    sectionChannelsCampaigns: (touch: string) =>
      `Каналы и кампании · ${touch}`,
    sectionChannelsCampaignsHintFirst:
      "какой канал начал взаимодействие — для сверки с Meta/Google включите последнее касание",
    sectionChannelsCampaignsHintLast:
      "чему рекламные платформы приписывают конверсию",
    sectionTrialPreviewDepth: "Глубина превью",
    sectionTrialPreviewDepthHint:
      "как далеко зрители доходят в 60-секундном превью",
    sectionSubscriberEngagement: "Вовлечённость подписчиков",
    sectionSubscriberEngagementHint:
      "watch_progress · только подписчики · за всё время",
    kpiCompletionRate: "Доля досмотров",
    kpiCompletionRateSub: (
      completed: number | string,
      total: number | string,
    ) => `${completed}/${total} досмотрено`,
    kpiAvgPctWatched: "Средний % просмотра",
    kpiSampleSize: (n: number | string) => `n=${n}`,
    kpiAvgPerViewer: "Среднее на зрителя",
    minutes: (n: number | string) => `${n} мин`,
    kpiViewersCount: (n: number) =>
      `${n} ${ruPlural(n, ["зритель", "зрителя", "зрителей"])}`,
    kpiWatchRows: "Записи просмотра",
    kpiWatchRowsSub: "точки возобновления подписчиков",
    engagementApproxNote:
      "Приблизительно — позиция возобновления на пару (подписчик, эпизод), а не суммарные минуты. Реальное время просмотра — в панели Mux ниже.",
    sectionTopShows: "Топ сериалов",
    sectionTopShowsHint:
      "время просмотра подписчиков (по позиции возобновления) · за всё время · приблизительно",
    topShowsRowSub: (viewers: number, pct: number | string) =>
      `${viewers} ${ruPlural(viewers, ["зритель", "зрителя", "зрителей"])} · ${pct}%`,
    topShowsEmpty: "Прогресс просмотра подписчиков пока не зафиксирован.",
    sectionWatchTimeMux: "Время просмотра · Mux Data",
    sectionWatchTimeMuxHint: (window: string) =>
      `реальное воспроизведение · ${window} · без ролика на главном баннере · только зрители с согласием`,
    muxClampedNotice:
      "Mux Data ограничен 30-дневным окном — показаны последние 30 дней, хотя выбранный период шире.",
    muxNotConnectedPrefix:
      "Не подключено. Добавьте токен доступа Mux с правом",
    muxNotConnectedAs: "в переменных",
    muxNoData:
      "Подключено — просмотров в этом окне пока нет. Данные Mux появляются через несколько минут после просмотров зрителей, давших согласие.",
    muxError:
      "Mux Data сейчас недоступен — попробуйте обновить страницу через минуту.",
    kpiTotalWatchTime: "Общее время просмотра",
    hours: (n: number | string) => `${n} ч`,
    kpiViews: "Просмотры",
    kpiUniqueViewers: "Уникальные зрители",
    kpiAvgView: "Средний просмотр",
    kpiAvgViewSub: "за просмотр",
    muxByShowViews: (n: number) =>
      `${n.toLocaleString("ru-RU")} ${ruPlural(n, ["просмотр", "просмотра", "просмотров"])}`,
    campaignTableEmpty:
      "Нет данных по кампаниям за этот период. Размечайте посадочные URL параметрами utm_source / utm_medium / utm_campaign для атрибуции.",
    campaignSessionsNote:
      "«Сессии» включают и 60-сек превью, и бесплатные эпизоды — итог больше, чем превью-воронка выше.",
    tableColCampaign: "Кампания",
    tableColSourceMedium: "Источник / канал",
    tableColTrials: "Сессии",
    tableColSignups: "Регистрации",
    tableColSubs: "Новые подписки",
    tableColTrialToSub: "Сессии→подписка",
    tableColTrialToSubTitle:
      "Подписки за период к сессиям за период — связаны только атрибуцией, не по-сессионная когорта",
    tableColMrr: "Новый MRR",
    tableColWall: "До стены",
    tableColWallTitle:
      "Доля сессий, дошедших до пейволла превью (≥55 с), до стены регистрации или до конца бесплатных эпизодов",
    // ---- воронка эпизодов (бесплатный уровень, по сериалу) ----
    episodeFunnelTitle: (title: string) => `Воронка эпизодов · ${title}`,
    episodeFunnelHint: (free: number, member: number, range: string) =>
      `бесплатных: ${free} · по аккаунту: ${member} · ${range}`,
    efStarted: "Начали смотреть бесплатно",
    efStartedHint: "Анонимные сессии, запустившие бесплатный эпизод за период",
    efWallHit: "Дошли до стены регистрации",
    efWallHitHint: "Стена показана, или бесплатные эпизоды закончились",
    // Вариант для сериалов без эпизодов по аккаунту: после бесплатных
    // эпизодов сразу пейволл подписки (pay-first), стены регистрации нет.
    efPaywallDirect: "Дошли до пейволла подписки",
    efPaywallDirectHint:
      "Бесплатные эпизоды закончились — дальше сразу пейволл (эпизодов по аккаунту нет)",
    efSignedUp: "Получили аккаунт",
    efSignedUpHint:
      "Сессии со стены, привязанные к аккаунту. При pay-first аккаунт создаётся в момент покупки — это уже не «регистрация до оплаты»",
    efMemberWatchers: "Смотрели эпизоды по аккаунту",
    efMemberWatchersHint:
      "Привязанные пользователи с прогрессом на эпизодах по аккаунту",
    efPaywallHit: "Дошли до пейволла подписки",
    efPaywallHitHint:
      "Привязанные пользователи, досмотревшие последний эпизод по аккаунту",
    efSubscribed: "Оформили подписку",
    efSubscribedHint:
      "Сессии воронки, отмеченные конвертированными вебхуком Stripe",
    efMemberEpisodesLabel: "Эпизоды по аккаунту · привязанные пользователи",
    efCompleted: (n: number | string) => `досмотрели: ${n}`,
    efViewers: (n: number) =>
      `${n.toLocaleString("ru-RU")} ${ruPlural(n, ["зритель", "зрителя", "зрителей"])}`,
    efNoMemberViews: "Просмотров эпизодов по аккаунту пока нет.",
    efDepthLabel: "Глубина бесплатного уровня · сессии, дошедшие до эпизода N",
    efDepthNote:
      "Глубина — позиция самого дальнего начатого эпизода за сессию (монотонная запись), не досмотр. Привязка к аккаунту: при обычной регистрации — по trial-cookie с IP-фолбэком (может слегка завышаться в общих сетях), при pay-first покупке — только по точному токену (может занижаться, если webview потерял cookie).",
    // ---- Бесплатный режим: органическая воронка (PAYMENTS_ENABLED не задан) ----
    freeModeBadge: "бесплатный режим",
    kpiFreeSessions: "Сессии просмотра",
    // «браузеров» — уникальные trial-cookie за период (одна кука может
    // открыть несколько сериалов → сессий больше, чем браузеров).
    kpiFreeSessionsSub: (viewers: number) =>
      `${viewers.toLocaleString("ru-RU")} ${ruPlural(viewers, ["браузер", "браузера", "браузеров"])}`,
    kpiPlayed: "Начали смотреть",
    kpiPctOfSessions: (pct: number | string) => `${pct}% сессий`,
    kpiEngaged2: "2+ эпизода",
    kpiAvgDepth: "Эпизодов за сессию",
    kpiAvgDepthSub: "среди начавших смотреть",
    sectionOrganicFunnel: "Органическая воронка",
    sectionOrganicFunnelHint:
      "анонимные сессии просмотра за период · без стен и оплат",
    ofSessions: "Сессии",
    ofSessionsHint:
      "Строка trial_sessions (браузер × сериал), создаётся при старте плеера",
    ofPlayed: "Начали смотреть",
    ofPlayedHint: "Есть сохранённая позиция — кадры реально рендерились",
    ofEngaged2: "Дошли до 2-го эпизода",
    ofEngaged2Hint: "Самый дальний начатый эпизод ≥ 2",
    ofEngaged3: "Дошли до 3-го эпизода",
    ofEngaged3Hint: "Самый дальний начатый эпизод ≥ 3",
    organicDepthNote: (avg: number | string) =>
      `В среднем ${avg} эп. на сессию среди начавших смотреть. Число сессий — нижняя граница: лимит 10 минтов на (IP, сериал) в час молча отбрасывает трекинг в горячих сетях (CGNAT, webview), а без согласия на cookies (с 19.10.2026 его спрашивают во всех странах) метки не пишутся.`,
    sectionSources: "Источники трафика",
    sourcesEmpty:
      "Размеченного трафика пока нет — создайте отслеживаемую ссылку и поделитесь ею.",
    sourceSessionsCount: (n: number) =>
      `${n.toLocaleString("ru-RU")} ${ruPlural(n, ["сессия", "сессии", "сессий"])}`,
    sourceRowSub: (viewers: number) =>
      `${viewers.toLocaleString("ru-RU")} ${ruPlural(viewers, ["браузер", "браузера", "браузеров"])}`,
    tableColSessions: "Сессии",
    tableColPlayedPct: "Начали",
    tableColAvgEps: "Эп./сессия",
    tableColDeepPct: "2+ эп.",
    campaignFreeNote:
      "Сессии — анонимные сессии просмотра с выбранной моделью атрибуции; «(direct)» — без UTM-меток (органика, вводы вручную и клики без согласия на cookies — с 19.10.2026 его спрашивают во всех странах). Регистрации — аккаунты, чьё касание по выбранной модели совпало с кампанией.",
    sectionTrackedLinks: "Отслеживаемые ссылки",
    sectionTrackedLinksHint: "по первому касанию · за выбранный период",
    trackedLinksManage: "Управлять ссылками →",
    trackedLinksEmpty:
      "Ссылок пока нет. Создайте первую в разделе «Ссылки» — и делитесь ею в соцсетях.",
    tlColName: "Ссылка",
    tlColTarget: "Куда ведёт",
    tlColSessions: "Сессии",
    tlColPlayed: "Начали",
    tlColSignups: "Регистрации",
    tlColAllTime: "Всё время",
    showDepthTitle: (title: string) => `Глубина · ${title}`,
    showDepthHint: (started: number, range: string) =>
      `${started.toLocaleString("ru-RU")} ${ruPlural(started, ["сессия", "сессии", "сессий"])} · ${range}`,
    showDepthPlayed: (n: number | string) => `начали смотреть: ${n}`,
    showDepthBarsNote:
      "Сессии, дошедшие до эпизода N (кумулятивно, по самому дальнему начатому эпизоду).",
    sectionSignedInEngagement: "Вовлечённость · вошедшие зрители",
    sectionSignedInEngagementHint:
      "watch_progress: зрители с аккаунтом (в бесплатном режиме — любой вошедший) · всё время",
    // ---- Воронка регистраций (REQUIRE_SIGNUP: анонимный просмотр закрыт,
    // верх воронки живёт только в PostHog) ----
    sectionSignupFunnel: "Воронка регистраций",
    signupFunnelHint: "весь сайт · только период — фильтры не применяются",
    sfVisitors: "Посетители",
    sfVisitorsHint: "Уникальные посетители по PostHog ($pageview)",
    sfWall: "Увидели стену регистрации",
    sfWallHint: "Событие signup_wall_shown (PostHog), уникальные посетители",
    sfSignups: "Зарегистрировались",
    sfSignupsHint: "Аккаунты за период (clerk_signup) — из нашей БД",
    sfWatching: "Начали смотреть после регистрации",
    sfWatchingHint:
      "Из зарегистрировавшихся за период — сохранили прогресс просмотра (watch_progress, БД)",
    sfBySourceLabel: "Посетители по источникам (PostHog)",
    sfBySourceEmpty: "Нет просмотров страниц за период.",
    sfSourceRowSub: (wall: number) =>
      `стену увидели: ${wall.toLocaleString("ru-RU")}`,
    sfVisitorsCount: (n: number) =>
      `${n.toLocaleString("ru-RU")} ${ruPlural(n, ["посетитель", "посетителя", "посетителей"])}`,
    sfConsentNote:
      "«Посетители» и «Стена» — персоны PostHog: считаются только браузеры с согласием на маркетинговые cookies (с 19.10.2026 его спрашивают во всех странах), поэтому это нижняя граница. «Зарегистрировались» и «Смотрели» — данные из нашей БД.",
    sfNotConnected1:
      "Панель не подключена. Создайте в PostHog personal API key со scope",
    sfNotConnected2: "и задайте",
    sfError: "Не удалось получить данные PostHog.",
    ofGateNote:
      "С 16.07.2026 включена обязательная регистрация (REQUIRE_SIGNUP): анонимные сессии больше не создаются, и эта воронка не пополняется. Живой верх воронки — в «Воронке регистраций» выше.",
  },
  showNew: {
    heading: "Создать сериал",
    subheading: "Сезоны и эпизоды можно добавить после создания.",
  },
  showEdit: {
    viewOnSite: "Открыть на сайте",
    homeHeroKicker: "Главная страница",
    featuredShowTitle: "Главный баннер",
    heroCurrentDescription:
      "Этот сериал сейчас стоит на баннере главной страницы. Там может быть только один сериал.",
    removeFromHero: "Снять с баннера",
    heroPromoteDescription:
      "Поставить этот сериал на баннер главной страницы. Сериал, который стоит там сейчас, будет снят.",
    heroPublishFirstDescription:
      "Сначала опубликуйте сериал — на главный баннер попадают только опубликованные.",
    featureOnHome: "Поставить на баннер",
    contentKicker: "Контент",
    seasonsTitle: "Сезоны и эпизоды",
    seasonCount: (n: number) =>
      `${n} ${ruPlural(n, ["сезон", "сезона", "сезонов"])}`,
    seasonLabel: (n: number) => `Сезон ${n}`,
    // Удаление сезона — НАСТОЯЩЕЕ: каскад уносит эпизоды, а с ними
    // watch_progress и watch_segments зрителей. Видео в Mux остаются.
    // orphanedBranches: branches stored in OTHER seasons whose parent is in
    // this one — they outlive the delete as ordinary listed episodes.
    deleteSeasonConfirm: (
      n: number,
      p: { episodes: number; branches: number; orphanedBranches?: number },
    ) =>
      p.episodes + p.branches === 0
        ? `Сезон ${n} пуст — в нём нет эпизодов. Он будет удалён безвозвратно.`
        : [
            `Сезон ${n} будет удалён безвозвратно вместе с ${[
              p.episodes > 0 &&
                `${p.episodes} ${ruPlural(p.episodes, ["эпизодом", "эпизодами", "эпизодами"])}`,
              p.branches > 0 &&
                `${p.branches} ${ruPlural(p.branches, ["веткой", "ветками", "ветками"])}`,
            ]
              .filter(Boolean)
              .join(" и ")}.`,
            "С эпизодами сотрутся прогресс просмотра зрителей и статистика просмотров по ним, а развилки, которые ведут в эти эпизоды, исчезнут. Сами видео в Mux останутся.",
            (p.orphanedBranches ?? 0) > 0
              ? `От эпизодов этого сезона ${ruPlural(p.orphanedBranches!, ["отходит", "отходят", "отходят"])} ${p.orphanedBranches} ${ruPlural(p.orphanedBranches!, ["ветка", "ветки", "веток"])} из других сезонов: ${p.orphanedBranches === 1 ? "она станет обычным эпизодом и появится" : "они станут обычными эпизодами и появятся"} в списке эпизодов на сайте.`
              : null,
            "Отменить удаление нельзя.",
          ]
            .filter(Boolean)
            .join("\n\n"),
    seasonNumberPlaceholder: "№",
    seasonNumberAria: "Номер сезона",
    seasonTitlePlaceholder: "Название (необязательно)",
    seasonTitleAria: "Название сезона",
    add: "Добавить",
    deleteShowDescription:
      "Сериал исчезнет из каталога и из админ-панели. Сезоны, эпизоды и прогресс зрителей останутся в базе, но вернуть сериал можно только через базу данных, а адрес его страницы останется занят.",
    deleteThisShow: "Удалить сериал",
    statusDraft: "черновик",
    statusPublished: "опубликован",
    featured: "На главном баннере",
    castKicker: "Состав",
    castTitle: "Виртуальные актёры",
    castCount: (n: number) =>
      `${n} ${ruPlural(n, ["актёр", "актёра", "актёров"])}`,
    noCastYet: "Актёры пока не добавлены. Добавьте первого ниже.",
    characterPlaceholder: "Роль (необязательно)",
    characterAria: (name: string) => `Роль актёра ${name} в этом сериале`,
    characterAddAria: "Роль в этом сериале",
    saveCharacter: "Сохранить",
    moveUpAria: (name: string) => `Поднять ${name} выше в списке`,
    moveDownAria: (name: string) => `Опустить ${name} ниже в списке`,
    removeCastConfirm: (name: string) =>
      `Убрать «${name}» из состава этого сериала? Сам актёр не удаляется.`,
    removeFromCast: "Убрать",
    addToCast: "Добавить",
    selectActorAria: "Выберите актёра",
    selectActorPlaceholder: "— актёр —",
    allActorsAdded: "Все существующие актёры уже в составе.",
    noActorsExistHint: "Актёров пока нет — сначала создайте их.",
    manageActorsLink: "Управление актёрами →",
    sectionNavAria: "Разделы страницы сериала",
    navEpisodes: "Эпизоды",
    navDetails: "Основное",
    navArtwork: "Обложки",
    navCast: "Актёры",
    navReminders: "Рассылка",
    seasonSummary: (c: { total: number; ready: number; branches: number }) =>
      (c.total === 0
        ? "эпизодов нет"
        : `${c.total} ${ruPlural(c.total, ["эпизод", "эпизода", "эпизодов"])} · ${c.ready} готово`) +
      (c.branches > 0
        ? ` · ${c.branches} ${ruPlural(c.branches, ["ветка", "ветки", "веток"])}`
        : ""),
    noSeasonsTitle: "Сезонов пока нет",
    noSeasonsHint:
      "Добавьте первый сезон ниже — эпизоды добавляются внутри сезона.",
    noEpisodesInSeason: "В этом сезоне пока нет эпизодов.",
    addEpisode: "Добавить эпизод",
    newSeasonLabel: "Новый сезон",
    deleteSeasonTitle: (n: number) => `Удалить сезон ${n}?`,
    deleteSeasonLabel: "Удалить сезон",
    heroDraftDescription:
      "Сериал отмечен для главного баннера, но сейчас он не опубликован, поэтому баннер его не показывает. После публикации он вернётся на баннер.",
    newTabHint: "откроется в новой вкладке",
  },
  season: {
    seasonN: (n: number) => `Сезон ${n}`,
    panelKickerContent: "Контент",
    panelTitleEpisodes: "Эпизоды",
    edit: "Изменить",
    deleteEpisodeConfirm: (number: number, title: string, branches = 0) =>
      `Удалить эпизод ${number} «${title}»?\n\nВместе с ним удалятся прогресс просмотра зрителей и статистика досмотра этого эпизода.${branches > 0 ? ` ${ruBranchesNote(branches)}` : ""} Видеофайл в Mux останется. Отменить удаление нельзя.`,
    delete: "Удалить",
    addAnEpisode: "Новый эпизод",
    fieldNumber: "Номер",
    fieldTitle: "Название",
    episodeTitlePlaceholder: "Название эпизода",
    fieldDescription: "Описание",
    descriptionPlaceholder: "Краткое описание (необязательно).",
    // Страница сезона после переделки (#512).
    emptyEpisodesTitle: "В сезоне пока нет эпизодов",
    emptyEpisodesHint:
      "Добавьте первый в форме ниже — после этого откроется его страница, где загружается видео.",
    deleteEpisodeTitle: (number: number) => `Удалить эпизод ${number}?`,
    accessHint:
      "Список «Кто может смотреть» в строке эпизода сохраняется сразу, без кнопки, и сразу действует на сайте.",
    episodeLinkAria: (number: number, title: string) =>
      `Открыть эпизод ${number} «${title}»`,
    editKicker: "Сезон",
    editTitle: "Номер и название сезона",
    editHint:
      "Название видно зрителям на странице сериала, когда сезонов больше одного. Номер задаёт порядок сезонов на сайте.",
    seasonNumberLabel: "Номер сезона",
    seasonTitleLabel: "Название сезона",
    seasonTitlePlaceholder: "Необязательно",
    saveSeason: "Сохранить сезон",
    numberHint: (floor: number) =>
      `Подставлен следующий свободный. Ветки нумеруйте с ${floor}.`,
    addAndUpload: "Добавить и перейти к загрузке видео",
    addAnother: "Добавить и остаться здесь",
    addPending: "Добавляем…",
    addedStay: "Эпизод добавлен — он в списке выше.",
  },
  episode: {
    kickerSeasonEpisode: (s: number, e: number) =>
      `Сезон ${s} · Эпизод ${e}`,
    videoKicker: "Видео",
    replaceVideo: "Заменить видео",
    uploadVideo: "Загрузить видео",
    videoUploadHint:
      "Файл уходит напрямую в видеохостинг Mux. После загрузки Mux обрабатывает видео — обычно несколько минут, — и статус сам меняется на «Готово».",
    noPreviewYet: "Кадра пока нет",
    noVideo: "Нет видео",
    metaStatus: "Статус",
    metaDuration: "Длительность",
    metaAssetId: "ID видео в Mux",
    metaPlaybackId: "ID воспроизведения",
    detailsKicker: "Сведения",
    episodeInfo: "Информация об эпизоде",
    fieldNumber: "Номер",
    fieldTitle: "Название",
    fieldDescription: "Описание",
    skipIntro: "Пропуск заставки",
    skipIntroBlankHint: "Оставьте оба поля пустыми, чтобы скрыть кнопку",
    fieldStart: "Начало",
    fieldEnd: "Конец",
    secondsHint: "секунды или м:сс",
    skipIntroPlaceholderStart: "напр. 0:05",
    skipIntroPlaceholderEnd: "напр. 1:00",
    introRangeError: "«Конец» должен быть позже «Начала».",
    skipIntroExplain:
      "Пока воспроизведение в этом промежутке, плеер показывает кнопку «Пропустить заставку», а по нажатию перематывает к точке «Конец».",
    savingPending: "Сохранение…",
    saveChanges: "Сохранить изменения",
    deleteDescription: (branches = 0) =>
      `Удалится эпизод вместе с прогрессом просмотра зрителей и статистикой досмотра.${branches > 0 ? ` ${ruBranchesNote(branches)}` : ""} Видеофайл в Mux останется. Отменить удаление нельзя.`,
    deleteConfirm: (n: number, title: string, branches = 0) =>
      `Удалить эпизод ${n} «${title}»?\n\nВместе с ним удалятся прогресс просмотра зрителей и статистика досмотра этого эпизода.${branches > 0 ? ` ${ruBranchesNote(branches)}` : ""} Видеофайл в Mux останется. Отменить удаление нельзя.`,
    deleteThisEpisode: "Удалить этот эпизод",
    // Страница эпизода после переделки (#512).
    deleteTitle: (n: number) => `Удалить эпизод ${n}?`,
    introIncomplete: "Заполните оба поля — или оставьте оба пустыми.",
    introNotATime: "Введите время: секунды (90) или минуты:секунды (1:30).",
    introPastDuration: (clock: string) =>
      `«Конец» должен быть раньше конца видео (${clock}).`,
    introDurationNote: (clock: string) => `Длительность видео — ${clock}.`,
    neighboursAria: "Соседние эпизоды",
    neighbourLabel: (n: number) => `Эпизод ${n}`,
    notOnSiteDraft: "На сайте эпизода пока нет: сериал не опубликован.",
    notOnSiteNoVideo: "На сайте эпизода пока нет: видео не готово.",
    techDetails: "Технические данные",
  },
  // Ветвящееся видео (#143): панель «Ветвление» на странице эпизода. Здесь
  // только копия админки — вопрос и подписи, которые видит ЗРИТЕЛЬ, вводятся
  // на es/en (локали сайта) и хранятся в episodes / episode_choices.
  fork: {
    panelKicker: "Ветвление",
    panelTitle: "Ветка и развилка",
    panelHint:
      "Ветка — обычный эпизод, до которого зритель доходит только выбрав его на развилке родителя; в списках его нет. Развилка — вопрос в конце эпизода с 2–3 вариантами.",
    branchOfLabel: "Ветка эпизода →",
    branchOfNone: "— обычный эпизод —",
    branchOfHint: (floor: number) =>
      `Ветки скрыты со всех публичных страниц. Нумеруйте их с ${floor}, чтобы не пересекаться с обычной нумерацией сезона.`,
    forkTitle: "Развилка",
    forkHint:
      "0 вариантов — обычное продолжение. 1 вариант — тихий переход без вопроса (так ветка возвращается в общий эпизод; цель — любой готовый эпизод). 2–3 варианта — вопрос зрителю; цели — только ветки этого эпизода.",
    promptEn: "Вопрос · EN",
    promptEs: "Вопрос · ES",
    promptPlaceholderEn: "Kiss or hug?",
    promptPlaceholderEs: "¿Beso o abrazo?",
    windowLabel: "Таймер",
    windowHint: (min: number, max: number) =>
      `${min}–${max} секунд до конца эпизода: за сколько показать вопрос и сколько ждать выбора`,
    choicesTitle: "Варианты",
    choiceN: (n: number) => `Вариант ${n}`,
    labelEn: "Подпись · EN",
    labelEs: "Подпись · ES",
    target: "Куда ведёт",
    targetNone: "— выберите эпизод —",
    targetBranchOfThis: "ветка этого эпизода",
    targetNotReady: "не готов",
    defaultChoice: "По умолчанию, если зритель не выбрал",
    addChoice: "Добавить вариант",
    removeChoice: "Убрать",
    previewTitle: "Как увидит зритель",
    previewLocaleAria: "Язык превью",
    previewTimer: (s: number) => `${s} с`,
    previewAuto: (target: string) =>
      `Без вопроса: после этого эпизода сразу играет «${target}».`,
    previewEnding:
      "Концовка: после этой ветки плеер покажет финал сериала.",
    previewLinear:
      "Обычное продолжение: дальше играет следующий эпизод по списку.",
    previewEmptyPrompt: "(вопрос не задан)",
    previewEmptyLabel: "(без подписи)",
    savePending: "Сохранение…",
    save: "Сохранить ветвление",
    saved: "Сохранено",
    branchBadge: "ветка",
    branchOfBadge: (n: number) => `ветка E${n}`,
    deleteBlockedByChoices:
      "Этот эпизод — цель развилки или перехода другого эпизода. Сначала уберите его из вариантов там, потом удаляйте.",
    // Панель после переделки (#512).
    unsaved: "Есть несохранённые изменения",
    removeChoiceAria: (n: number) => `Убрать вариант ${n}`,
    collapsedHint:
      "У этого эпизода нет ни ветки, ни развилки — он идёт по порядку, как обычный.",
    openPanel: "Настроить ветвление",
    becomesBranchWarning:
      "После сохранения эпизод станет веткой: он исчезнет из списка эпизодов на сайте, и зритель попадёт в него только через развилку.",
    targetNotBranchOfThis: "не ветка этого эпизода",
    targetTaken: "уже выбран в другом варианте",
  },
  // Спецификация «Аналитика» 18.07.2026 — free-mode дашборд: «цепляет ли
  // контент настолько, что люди возвращаются?». Собственный first-party
  // счётчик (matio_aid) + леджеры просмотров.
  analyticsSpec: {
    eyebrow: "Аналитика",
    heading: "Возвращаются ли зрители",
    ledgerNote:
      "Посетителей, страны и источники считает наш собственный счётчик, без сторонних сервисов. Он работает с июля 2026 года — более ранние периоды пустые. Даты — по UTC.",
    na: "—",
    freshNote: "Нет данных за выбранный период и фильтры.",
    // фильтры
    filterCustom: "Свои даты",
    filterFrom: "Дата начала",
    filterTo: "Дата окончания",
    filterSource: "Источник",
    filterAllSources: "Все источники",
    filterCountry: "Страна",
    filterAllCountries: "Все страны",
    filterWindow: "Активные зрители за",
    // KPI
    kpiVisits: "Посетители",
    kpiRegistrations: "Регистрации",
    kpiConversion: (pct: string) => `${pct} от посетителей`,
    kpiNorthStar: "Глубокий досмотр (≥80%)",
    kpiNorthStarSub: (deep: number, total: number) =>
      `${deep} из ${total} ${ruPlural(total, ["нового аккаунта", "новых аккаунтов", "новых аккаунтов"])}`,
    kpiReleaseRetention: "Возврат к новому эпизоду",
    kpiReleaseRetentionSub: (ret: number, fin: number) =>
      `${ret} из ${fin} досмотревших`,
    // блок 2 — активная аудитория
    sectionPulse: "Активная аудитория по дням",
    pulseHint: (w: number) =>
      `линия — зрители с аккаунтом, смотревшие хоть что-то за последние ${w} ${ruPlural(w, ["день", "дня", "дней"])}; столбцы — новые и вернувшиеся за день, вниз — потерянные (7 дней без просмотра)`,
    pulseNetWeek: (added: number, lost: number, days: number) =>
      `${days === 1 ? "за последний день периода" : `за последние ${days} ${ruPlural(days, ["день", "дня", "дней"])} периода`}: +${added} ${ruPlural(added, ["новый", "новых", "новых"])} · −${lost} ${ruPlural(lost, ["потерянный", "потерянных", "потерянных"])}`,
    pulseWau: (w: number) =>
      `Активные за ${w} ${ruPlural(w, ["день", "дня", "дней"])}`,
    pulseNew: "Новые",
    pulseReturning: "Вернувшиеся",
    pulseLost: "Потерянные",
    pulseRelease: "Выход эпизода",
    // блок 3 — воронка
    sectionFunnel: "Воронка новых посетителей",
    funnelHint:
      "кто впервые зашёл за период и как далеко прошёл; доли просмотра — по первому начатому эпизоду",
    fVisited: "Впервые зашли на сайт",
    fVisitedHint: (home: number) => `из них на главную: ${home}`,
    fShow: "Открыли страницу сериала",
    fWall: "Увидели стену регистрации",
    fRegistered: "Зарегистрировались",
    fStarted: "Начали смотреть",
    f25: "Досмотрели 25%",
    f50: "Досмотрели 50%",
    f80: "Досмотрели 80%",
    f100: "Досмотрели до конца",
    // блок 4 — гео
    sectionGeo: "География",
    geoHint:
      "карта — регистрации по странам; таблица — посетители, регистрации и досмотр",
    geoEmpty: "Регистраций за период нет",
    geoUnknown: "Не определена",
    geoMapValue: (n: number) => `регистраций: ${n}`,
    thCountry: "Страна",
    thVisits: "Посетители",
    thConversion: "Регистрации, %",
    thCompletion: "Досмотрели, %",
    thReleaseRet: "Возврат, %",
    // блок 5 — матрица
    sectionMatrix: "Источники × страны",
    matrixHint: "качество трафика, а не объём: топ-5 стран по посетителям",
    thSource: "Источник",
    sourceOther: "Прочее",
    matrixCellTitle: (visits: number, regs: number) =>
      `посетителей: ${visits}, регистраций: ${regs}`,
    matrixCellHint:
      "В ячейке: регистрации от посетителей · глубокий досмотр первого эпизода (≥80%). Подсветка — по досмотру и только от 5 регистраций.",
    // блок 6 — контент
    sectionContent: "Эпизоды и удержание",
    contentHint:
      "старты и досмотры — зрители с аккаунтом, впервые начавшие эпизод за период",
    widgetAvgPerDay: "Ср. просмотр на зрителя в день",
    widgetTotal: "Всего часов просмотра",
    widgetViewerDays: "Дни просмотра (зритель × день)",
    hoursSuffix: "ч",
    thEpisode: "Эпизод",
    thStarts: "Старты",
    thCompletionRate: "Досмотрели, %",
    thAvgWatched: "Ср. % досмотра",
    thRewatches: "Пересмотрели",
    curveTitle: (label: string) => `Кривая удержания — ${label}`,
    curveYAxis: "% от начавших",
    curveViews: "просмотров",
    curveNoData:
      "Кривая появится, когда у эпизода будут просмотры за выбранный период (считаем 10-секундные отрезки).",
    durationPlotTitle: "Досмотр и длина эпизода",
    // блок 7 — возврат к новым эпизодам
    sectionRelease: "Возврат к новым эпизодам по сериалам",
    releaseHint:
      "досмотрели эпизод N → начали N+1 в первые 7 дней после его выхода",
    releaseEmpty:
      "Заполнится, когда у сериала будут два вышедших эпизода и первые досмотры.",
    // #512: подписи фильтров, подсказки к метрикам, размеры выборки, ошибки блоков
    presetLabel: (p: string) =>
      ({ "24h": "24 часа", "7d": "7 дней", "30d": "30 дней", "90d": "90 дней" })[
        p
      ] ?? p,
    rangeGroupAria: "Период",
    windowGroupAria: "Окно активной аудитории (график по дням)",
    windowOption: (w: number) => `${w} дн.`,
    applyRange: "Применить",
    resetFilters: "Сбросить фильтры",
    refreshing: "Обновляем данные…",
    kpiRowTitle: "Ключевые показатели",
    kpiVisitsHint: "Уникальные браузеры, открывавшие сайт за период",
    kpiRegistrationsHint:
      "Новые аккаунты за период, кроме созданных при гостевой оплате",
    kpiNorthStarHint:
      "Доля новых аккаунтов периода, чей первый начатый эпизод просмотрен на 80% и больше",
    kpiReleaseRetentionHint:
      "Досмотревшие эпизод N, начавшие N+1 в первые 7 дней после выхода; эпизоды, вышедшие за период",
    scopeApplies: (list: string) => `Учитывает: ${list}`,
    scopeIgnores: (list: string) => `не учитывает: ${list}`,
    scopePeriod: "период",
    scopeSource: "источник",
    scopeCountry: "страну",
    sourceDirect: "Прямые заходы",
    smallSampleNote: (min: number) =>
      `Если людей меньше ${min}, вместо процента показана дробь «сколько из скольких»: на такой выборке процент ничего не значит.`,
    smallSampleTitle: (part: number, whole: number) =>
      `${part} из ${whole} — слишком мало для процента`,
    thConversionHint: "Регистрации от посетителей из этой страны за период",
    thCompletionHint: "Доля эпизодов, начатых за период и досмотренных до конца",
    thReleaseRetHint:
      "Досмотрели эпизод N и начали N+1 в первые 7 дней после выхода — за всё время",
    geoUnknownNote:
      "Страна аккаунта записывается, когда зритель с аккаунтом открывает плеер на сайте. У регистраций, которые ещё не смотрели на сайте (например, из приложения), её нет — поэтому в строке «Не определена» доля регистраций может быть больше 100%.",
    thStartsHint: "Зрители с аккаунтом, впервые начавшие эпизод за период",
    thRewatchesHint:
      "Зрители, суммарно посмотревшие эпизод на 130% его длины и больше",
    widgetScope:
      "Время просмотра и кривая удержания — по всем зрителям: фильтры источника и страны к ним не применяются.",
    blockError: "Этот блок не загрузился. Остальные цифры на странице актуальны.",
    blockRetry: "Повторить",
    worldMapTitle: "Карта регистраций",
    worldMapAria: (title: string, n: number) =>
      `${title}: стран с регистрациями — ${n}`,
    worldMapEmptyAria: (title: string) => `${title}: регистраций за период нет`,
    pulseAria: (
      from: string,
      to: string,
      peak: number,
      peakDay: string,
      added: number,
      lost: number,
    ) =>
      `График активной аудитории с ${from} по ${to}: максимум ${peak} — ${peakDay}; новых за период ${added}, потерянных ${lost}`,
    curveAria: (starts: number, mid: string, end: string) =>
      `Кривая удержания: начали ${starts}; к середине эпизода смотрят ${mid}, к концу — ${end}`,
    durationPlotAria: (n: number) =>
      `Точечный график досмотра и длины для ${n} ${ruPlural(n, ["эпизода", "эпизодов", "эпизодов"])}`,
    selectionSummary: (from: string, to: string) => `${from} — ${to}`,
  },
  analyticsSessions: {
    eyebrow: "Аналитика",
    heading: "Сессии",
    subtitle: "Лента событий по каждому визиту",
    tabOverview: "Обзор",
    tabSessions: "Сессии",
    tabLegacy: "Старый дашборд",
    coverageNote:
      "Источник — PostHog: видны только визиты с согласием на куки (посетители без согласия — с 19.10.2026 его спрашивают во всех странах — и часть трафика с блокировщиками сюда не попадают). Время — UTC.",
    listTitle: "Сессии",
    notConfiguredTitle: "PostHog не подключён",
    notConfiguredBody:
      "Страница читает сессии через HogQL API. Задайте POSTHOG_PERSONAL_API_KEY (personal API key со scope query:read) и POSTHOG_PROJECT_ID в окружении и передеплойте.",
    loadError: "Не удалось загрузить сессии из PostHog",
    empty: "Сессий за период нет",
    anonymous: "Аноним",
    direct: "Прямой заход",
    eventsCount: (n: number) =>
      `${n} ${ruPlural(n, ["событие", "события", "событий"])}`,
    durationSec: (n: number) => `${n} сек`,
    durationMin: (n: number) => `${n} мин`,
    endedOn: (path: string) => `Завершено на ${path}`,
    replay: "Запись сессии ↗",
    showMore: "Показать ещё",
    moreEvents: (n: number) =>
      `ещё ${n} ${ruPlural(n, ["событие", "события", "событий"])} скрыто`,
    epShort: (n: number) => `эп. ${n}`,
    // Типы событий таймлайна (ключ = имя события PostHog).
    eventLabels: {
      $pageview: "открыл(а) страницу",
      $pageleave: "закрыл(а) страницу",
      show_viewed: "страница сериала",
      trial_play_started: "началось превью",
      free_episode_started: "включил(а) эпизод",
      member_episode_started: "включил(а) эпизод",
      play_attempted: "нажал(а) play",
      first_frame: "пошло видео",
      playback_failed: "ошибка воспроизведения",
      episode_auto_advanced: "автопереход к следующему эпизоду",
      signup_wall_shown: "увидел(а) стену регистрации",
      paywall_shown: "увидел(а) пейволл",
      signup_cta_clicked: "клик по кнопке регистрации",
      signup_completed: "зарегистрировался(-ась)",
      checkout_started: "начал(а) оплату",
      subscribe_succeeded: "оформил(а) подписку",
      welcome_signin_succeeded: "вошёл(а) после оплаты",
      welcome_signin_failed: "не смог(ла) войти после оплаты",
      welcome_fallback_shown: "показан резервный вход",
    },
    // #512: «вошёл» читается из Clerk-id событий сессии (после #466 почты нет).
    signedIn: "С аккаунтом",
    signedInTitle: (id: string) => `Аккаунт ${id}`,
  },
  analyticsFilters: {
    presetAll: "Все",
    customPreset: "Свой",
    granularityAuto: "Авто",
    granularityHourly: "По часам",
    granularityDaily: "По дням",
    granularityWeekly: "По неделям",
    granularityMonthly: "По месяцам",
    fromDateAria: "Дата начала",
    toDateAria: "Дата окончания",
    intervalLabel: "Интервал",
    showLabel: "Сериал",
    allShows: "Все сериалы",
    channelLabel: "Канал",
    allChannels: "Все каналы",
    campaignLabel: "Кампания",
    allCampaigns: "Все кампании",
    subsLabel: "Подписки",
    statusAccessGranting: "С доступом",
    statusActiveOnly: "Только активные",
    statusAll: "Все статусы",
    firstTouch: "Первое касание",
    lastTouch: "Последнее касание",
    reset: "Сбросить",
    apply: "Применить",
    presetsAria: "Период",
  },
  charts: {
    approxBadge: "ПРИБЛ.",
    approxTooltip:
      "Приблизительно — по последней сохранённой позиции воспроизведения, а не суммарному времени просмотра",
    noChange: "без изменений",
    newDelta: "с нуля",
    vsPreviousPeriod: (prev: number | string) =>
      `к предыдущему периоду (${prev})`,
    noDataYet: "Пока нет данных.",
    ofPrev: (pct: string) => `${pct} от пред. шага`,
    noSubscriptionsYet: "Подписок пока нет.",
    subs: "подписок",
    // #512: нет данных за прошлый период — это не «с нуля»
    noPrevious: "в прошлом периоде нет данных",
    deltaPoints: (v: string) => `${v} п.п.`,
    deltaUpAria: "рост",
    deltaDownAria: "снижение",
  },
  formSubmit: {
    savingDefault: "Сохранение…",
    saved: "Сохранено",
    deletingDefault: "Удаление…",
  },
  // Диалог подтверждения вместо window.confirm (#512).
  confirm: {
    title: "Подтвердите действие",
    cancel: "Отмена",
    confirmDelete: "Удалить",
  },
  // Нижняя панель сохранения в формах сериала и актёра — одна на обе формы.
  saveBar: {
    unsaved: "Есть несохранённые изменения",
    saved: "Все изменения сохранены",
    notSaved: "Не сохранено — исправьте ошибку выше",
    saving: "Сохранение…",
    cancel: "Отмена",
  },
  imageUpload: {
    uploadFailed:
      "Не удалось загрузить файл. Обновите страницу и, если понадобится, войдите заново. Если ошибка повторится — сообщите разработчику.",
    altPreview: (label: string) => `${label} — превью`,
    dropOrClickToReplace: "Перетащите или нажмите, чтобы заменить",
    couldntLoadUrl: "Картинка по этой ссылке не открывается",
    dropImage: "Перетащите изображение",
    orBrowse: "или выберите файл",
    formatHint: "PNG, JPG, WebP, AVIF или GIF · до 15 МБ",
    uploadingPercent: (percent: string) => `Загрузка · ${percent}%`,
    urlPlaceholder: "Ссылка на картинку — появится сама после загрузки",
    dismiss: "Закрыть",
    unsupportedType:
      "Этот формат не подходит. Загрузите PNG, JPG, WebP, AVIF или GIF.",
    tooLarge: "Файл больше 15 МБ. Сожмите изображение и загрузите снова.",
    urlAria: (label: string) => `${label}: ссылка на картинку`,
  },
  showForm: {
    identityKicker: "Основное",
    identityTitle: "Название, адрес страницы и описание",
    titleLabel: "Название",
    titlePlaceholder: "QUÉDATE CONMIGO",
    slugLabel: "Адрес страницы (slug)",
    slugHint: "matio.tv/shows/… — строчная латиница, цифры, дефисы",
    slugPlaceholder: "quedate-conmigo",
    descriptionLabel: "Описание",
    descriptionPlaceholder: "Одно-два предложения, которые продают сериал.",
    genreLabel: "Жанр",
    genreHint: "Через запятую. Показываются тегами в каталоге.",
    genrePlaceholder: "romance, thriller, drama",
    artworkKicker: "Обложки",
    artworkTitle: "Постер и большая обложка",
    artworkHint:
      "Перетащите файл для загрузки — превью показывает точный кадр, который отрисует сайт.",
    posterLabel: "Постер",
    posterHint:
      "Портрет 2:3 · 1024×1536. Карточки каталога; запасной фон картинки для соцсетей, если нет большой обложки.",
    heroLabel: "Большая обложка",
    heroHint:
      "Широкая ≈21:9 · 2560×1080, без впечатанного названия. Страница сериала, главный баннер, картинка для соцсетей и приложение. Ключевые объекты — в центральных 60%.",
    visibilityKicker: "Видимость",
    visibilityTitle: "Статус и размещение",
    statusLabel: "Статус",
    statusHint: "Черновики скрыты из публичного каталога.",
    orientationLabel: "Формат видео",
    orientationHint:
      "Вертикальный включает плеер в стиле TikTok на телефонах. На десктопе вид не меняется.",
    homepageRowsLabel: "Ряды на главной",
    homepageRowsHint:
      "В каких рядах на главной появляется этот сериал. Может быть в обоих, в одном или ни в одном (страница всё равно доступна по URL).",
    justReleasedLabel: "Только вышло",
    popularNowLabel: "Популярное сейчас",
    createShow: "Создать сериал",
    saveChanges: "Сохранить изменения",
    slugChangeWarning: (oldSlug: string) =>
      `Сериал опубликован. После сохранения старые ссылки на /shows/${oldSlug} и /watch/${oldSlug} перестанут открываться: в YouTube и рекламе, в разделе «Ссылки», в уже отправленных письмах. Отдельного перенаправления со старого адреса нет.`,
    uploadInProgress:
      "Обложка ещё загружается. Дождитесь конца загрузки и сохраните ещё раз.",
  },
  // Вопрос формы, когда ссылка уводит от несохранённых правок
  // (components/admin/unsaved-guard.tsx).
  leaveGuard: {
    title: "Уйти без сохранения?",
    message: "На странице есть несохранённые изменения. Если уйти, они пропадут.",
    stay: "Остаться",
    leave: "Уйти без сохранения",
  },
  // Копия для типизированных кодов ошибок AdminFormState (createShow /
  // updateShow / createActor / updateActor в app/admin/actions.ts) — тот же
  // приём, что и links.err*: понятная ошибка в форме вместо общей страницы
  // «Что-то пошло не так».
  formErrors: {
    titleRequired: "Укажите название.",
    nameRequired: "Укажите имя.",
    slugRequired: "Укажите адрес страницы (slug).",
    slugInvalid:
      "Адрес страницы (slug) — только строчные латинские буквы, цифры и дефисы.",
    slugTaken: "Этот адрес страницы уже занят — выберите другой.",
    episodeNumberInvalid: "Номер эпизода — целое число от 1.",
    episodeNumberTaken:
      "Этот номер в сезоне уже занят — выберите другой.",
    introMarkersInvalid:
      "Пропуск заставки: время в секундах или м:сс, заполните оба поля или ни одного; «Конец» позже «Начала» и раньше конца видео.",
    // Сезоны и удаление эпизода (#195). Причина отказа удалить — та же, что
    // fork.deleteBlockedByChoices, но как ответ формы: на странице сезона
    // рёбер не видно, и кнопку там не спрятать.
    seasonNumberInvalid: "Номер сезона — целое число от 1.",
    seasonNumberTaken: "Такой номер сезона уже есть — выберите другой.",
    episodeIsChoiceTarget:
      "Не удалено: этот эпизод — цель развилки или перехода другого эпизода. Сначала уберите его из вариантов там.",
    unknown: "Не удалось сохранить. Попробуйте ещё раз.",
    notSaved: "Не сохранено",
    // Ветвление (#143): панель на странице эпизода + publish-guard сериала.
    forkWindowOutOfRange:
      "Таймер развилки — целое число от 3 до 30 секунд.",
    branchParentInvalid:
      "Родитель ветки — другой эпизод этого же сериала.",
    tooManyChoices: "На развилке не больше трёх вариантов.",
    choiceTargetRequired: "У каждого варианта должен быть выбран эпизод.",
    choiceTargetInvalid: "Цель варианта — другой эпизод этого же сериала.",
    choiceTargetNotReady:
      "Цель варианта ещё не готова — видео не обработано.",
    duplicateChoiceTarget: "Два варианта ведут в один и тот же эпизод.",
    forkNeedsTwoChoices:
      "Для развилки с вопросом нужно минимум два варианта. Уберите вопрос — останется тихий переход.",
    forkPromptRequired: "Задайте вопрос на обоих языках — EN и ES.",
    choiceLabelRequired:
      "Заполните подписи всех вариантов на обоих языках — EN и ES.",
    choiceTargetNotBranch:
      "Варианты развилки ведут только в ветки этого эпизода: у цели должно стоять «Ветка эпизода → этот эпизод».",
    publishForkIncomplete:
      "Публикация заблокирована: у одного из эпизодов задан вопрос развилки, но меньше двух вариантов.",
    publishBranchNotReady:
      "Публикация заблокирована: одна из веток или целей перехода ещё не готова.",
    publishChoiceTargetNotBranch:
      "Публикация заблокирована: вариант развилки ведёт в эпизод, который больше не ветка своего родителя.",
    publishBranchCycle:
      "Публикация заблокирована: переходы между эпизодами образуют цикл.",
    // Форма сериала показывает это вместо общего slugTaken: адрес может
    // держать УДАЛЁННЫЙ сериал, которого нет ни в одном списке (#512).
    showSlugTaken:
      "Этот адрес страницы уже занят другим сериалом — возможно, удалённым. Выберите другой.",
  },
  statusSelect: {
    draft: "Черновик",
    published: "Опубликован",
  },
  orientationSelect: {
    horizontal: "Горизонтальный (16:9)",
    vertical: "Вертикальный (9:16)",
  },
  accessSelect: {
    free: "Бесплатно",
    member: "С аккаунтом",
    subscriber: "По подписке",
    whoCanWatch: "Кто может смотреть",
    whoCanWatchHint:
      "Бесплатно — все, без аккаунта. С аккаунтом — любой вошедший пользователь. По подписке — только платные подписчики.",
    // Список в строке эпизода на странице сезона (#512): сохраняется сразу.
    rowAria: (number: number) => `Кто может смотреть эпизод ${number}`,
    saved: "Сохранено",
    notSaved: "Не сохранено — доступ остался прежним. Попробуйте ещё раз.",
  },
  timeSeriesChart: {
    metricTrials: "Превью",
    metricFree: "Бесплатные",
    // Ярлык той же метрики kind='episodes' в бесплатном режиме — там это
    // просто «сессии», слова «бесплатные» и «превью» не несут смысла.
    metricSessions: "Сессии",
    metricSignups: "Регистрации",
    metricConversions: "Конверсии",
    metricNewSubs: "Новые подписки",
    total: (n: number | string) => `всего ${n}`,
    noData: "Нет данных за этот период.",
    peak: (n: number | string) => `пик ${n}`,
    chartAria: (
      metric: string,
      from: string,
      to: string,
      total: string,
      peak: string,
    ) => `${metric} с ${from} по ${to}: всего ${total}, пик ${peak}`,
  },
  uploadWidget: {
    invalidVideoFile:
      "Это не видеофайл. Подойдут MP4, MOV, MKV, WebM и другие видеоформаты.",
    failedToStartUpload: "Не удалось начать загрузку. Попробуйте ещё раз.",
    uploadFailed: "Загрузка не удалась",
    uploadFinishedButMarkFailed:
      "Файл загружен, но привязать его к эпизоду не удалось.",
    dropVideoPrefix: "Перетащите видео сюда или ",
    browse: "выберите файл",
    acceptedFormatsHint:
      "MP4, MOV или любой видеофайл · загружается напрямую в Mux",
    uploadedBadge: "Загружено",
    remove: "Убрать",
    preparingUpload: "Подготовка загрузки…",
    uploadingProgress: (percent: string) => `Загрузка · ${percent}%`,
    startUpload: "Начать загрузку",
    dismiss: "Закрыть",
    // Обрыв связи — штатная часть многогигабайтной загрузки, а не поломка:
    // сообщаем, что идёт повтор, и не убираем прогресс.
    retryingChunk: (attemptsLeft: number) =>
      `Связь прервалась — повторяем (осталось попыток: ${attemptsLeft})`,
    uploadFailedHint:
      "Файл загружен не полностью. Нажмите «Попробовать снова» — загрузка начнётся заново. Если обрывается повторно, помогает проводной интернет или файл поменьше: перекодируйте в 1080p, качество на сайте от этого не пострадает.",
    tryAgain: "Попробовать снова",
    technicalDetails: "Технические детали",
    // Пост-загрузочные состояния (#136): «обрабатывается» — не ошибка, и это
    // надо говорить прямым текстом, иначе человек перезаливает готовый файл.
    transcodingWait:
      "Видео загружено ✓ Идёт обработка на Mux — обычно несколько минут. Страницу можно закрыть: эпизод появится сам.",
    transcodingDone: "Готово — видео обработано и привязано к эпизоду.",
    processingBanner:
      "Видео уже загружено и обрабатывается на Mux — это не ошибка. Обычно занимает несколько минут; страница обновится сама.",
    erroredBanner:
      "Mux не смог обработать загруженное видео. Попробуйте перекодировать файл (MP4, H.264) и загрузить заново.",
    // Ошибки и предупреждения после переделки (#512).
    muxUnavailable:
      "Не удалось начать загрузку: видеохостинг Mux не принял запрос. Попробуйте ещё раз через минуту.",
    markFailedHint:
      "Файл уже в Mux целиком. Нажмите «Попробовать снова» — повторим только последний шаг, загружать заново не нужно.",
    // Замена видео без простоя (#542): прежнее видео играет, пока новое
    // обрабатывается, и эпизод переключается сам.
    replaceLiveWarning:
      "Текущее видео остаётся на сайте, пока новое обрабатывается; эпизод переключится сам.",
    replaceReadyWarning:
      "Текущее видео остаётся у эпизода, пока новое обрабатывается; эпизод переключится сам.",
    replaceVideo: "Заменить видео",
    replacementInProgress:
      "Новая версия ещё обрабатывается. Дождитесь её или отмените.",
    startFailed: "Не удалось начать загрузку. Попробуйте ещё раз.",
    replacementLive: "Новая версия на сайте.",
    replacementSuperseded: "Эту загрузку заменила более новая.",
    replacementDiscarded: "Новая версия отменена.",
    notConfirmed:
      "Mux не подтвердил готовность — проверьте позже или отмените.",
    durationChanged: (from: string, to: string) =>
      `Длительность изменилась: ${from} → ${to} — проверьте отметки интро и развилку.`,
    // «Проверить в Mux» и отмена новой версии.
    checkWithMux: "Проверить в Mux",
    checking: "Проверяем…",
    checkStillProcessing: "Mux ещё обрабатывает новую версию.",
    checkStillUploading: "Mux ещё ждёт файл новой версии.",
    checkUnavailable:
      "Не удалось связаться с Mux. Попробуйте ещё раз через минуту.",
    discardNewVersion: "Отменить новую версию",
    discardTitle: "Отменить новую версию?",
    discardConfirm:
      "Обрабатываемая новая версия будет отброшена, на сайте останется текущее видео. Файл в Mux не удаляется.",
    dismissNewVersion: "Скрыть",
    dismissTitle: "Скрыть сообщение об ошибке?",
    dismissConfirm:
      "Сообщение об ошибке новой версии исчезнет; на сайте остаётся текущее видео. Файл в Mux не удаляется.",
    discarding: "Отменяем…",
    discardStale:
      "Состояние эпизода изменилось — страница обновлена, проверьте ещё раз.",
    discardFailed: "Не удалось отменить новую версию. Попробуйте ещё раз.",
  },
  adminUi: {
    dangerZone: "Опасная зона",
    noVideo: "Нет видео",
    ready: "Готово",
    error: "Ошибка",
    processing: "Обработка",
    breadcrumbs: "Путь к странице",
    loading: "Загрузка…",
    // Качество видео на сайте — resolution_tier из Mux (#542).
    qualityLabel: "Качество на сайте",
    qualityUnknown: "нет данных",
    qualityUnknownHint:
      "видео, загруженные до поддержки 4K, — не выше 1080p",
    // Замена видео у эпизода на сайте (#542).
    replacementUploading: "Загрузка новой версии начата",
    replacementProcessing: "Новая версия обрабатывается",
    replacementProcessingLine:
      "Зрители смотрят текущую версию; эпизод переключится сам, когда новая будет готова.",
    replacementFailed: "Новая версия: ошибка",
    replacementFailedLine:
      "Mux не смог обработать новый файл. На сайте осталась прежняя версия.",
  },
  // Поиск по строкам списка (RowFilter): счётчик один на все списки.
  rowFilter: {
    count: (shown: number, total: number) => `найдено ${shown} из ${total}`,
  },
  links: {
    eyebrow: "Маркетинг",
    heading: "Отслеживаемые ссылки",
    sub: "Ссылки с UTM-метками для соцсетей: дашборд покажет, откуда пришли зрители и как глубоко они смотрят.",
    formKicker: "Новая ссылка",
    formTitle: "Сгенерировать ссылку",
    nameLabel: "Название",
    namePlaceholder: "Июльский рил в IG",
    nameHint: "Видно только в админке — в саму ссылку не попадает.",
    targetLabel: "Куда ведёт",
    targetHome: "Главная страница",
    targetWatch: (title: string) => `Плеер — ${title}`,
    targetShow: (title: string) => `Страница сериала — ${title}`,
    targetCustom: "Свой путь…",
    customPathLabel: "Путь",
    customPathPlaceholder: "/watch/moy-serial",
    customPathHint:
      "Начинается с «/», без ?, # и домена — метки добавятся автоматически.",
    sourceLabel: "Источник · utm_source",
    sourceCustom: "Другой…",
    sourceCustomPlaceholder: "pinterest",
    mediumLabel: "Канал · utm_medium",
    mediumHint: "«social» — органика в соцсетях, «paid» — платная реклама.",
    campaignLabel: "Кампания · utm_campaign",
    campaignPlaceholder: "ig-reel-0715",
    campaignHint:
      "Уникальное имя на пост или размещение — так виден вклад каждого.",
    aliasNote:
      "Значения приводятся к канону автоматически: строчные, только [a-z0-9_-]; instagram → ig, facebook и meta → fb.",
    previewLabel: "Ссылка получится такой",
    // Подставляется в copyAria как имя ссылки для кнопки под предпросмотром.
    previewCopyName: "предпросмотр",
    submit: "Создать ссылку",
    submitPending: "Создаём…",
    createdOk: "Ссылка создана — скопируйте её из таблицы ниже.",
    errNameRequired: "Укажите название.",
    errTargetInvalid:
      "Путь должен начинаться с «/» и не содержать ?, # или домен.",
    errUtmRequired:
      "Источник, канал и кампания обязательны — и не должны быть пустыми после нормализации.",
    errDuplicate:
      "Активная ссылка с такой комбинацией source · medium · campaign уже есть — дайте кампании другое имя.",
    errShowNotFound: "Сериал не найден.",
    errUnknown: "Не получилось создать ссылку. Попробуйте ещё раз.",
    tableKicker: "Ссылки",
    tableTitle: "Все ссылки",
    tableHint:
      "Сессии — по первому касанию: браузеры, чей первый размеченный визит пришёл с меток ссылки.",
    colName: "Название",
    colTarget: "Куда ведёт",
    colSessions30: "Сессии · 30 дн.",
    colPlayed: "Начали",
    colSignups: "Регистрации",
    colAllTime: "Всё время",
    colCreated: "Создана",
    copy: "Копировать",
    copied: "Скопировано",
    copyAria: (name: string) => `Копировать ссылку «${name}»`,
    archive: "В архив",
    archiveConfirm: (name: string) =>
      `Убрать «${name}» в архив? Сессии по её меткам останутся в аналитике; комбинацию меток можно будет использовать снова.`,
    empty: "Ссылок пока нет — создайте первую выше.",
    consentNote:
      "Метки пишутся только после согласия на cookies (с 19.10.2026 — во всех странах), поэтому часть кликов оседает в «(direct)».",
    copyFailed:
      "Не удалось скопировать — выделите ссылку в поле и скопируйте вручную.",
    copyManualLabel: (name: string) => `Ссылка «${name}» — выделите и скопируйте`,
    // Черновик и удалённый сериал не открываются публично (#512): такие цели
    // не прячем (ссылку можно готовить заранее), но помечаем.
    targetGroupPublished: "Опубликованные сериалы",
    targetGroupUnpublished: "Не опубликованы — ссылка пока не откроется",
    targetUnpublishedWarning:
      "Сериал ещё не опубликован: пока его не опубликуют, ссылка не откроется. Создать её заранее можно.",
    healthUnpublished: "не опубликован",
    healthMissing: "адрес не найден",
    healthHint:
      "Пометка у адреса — ссылка сейчас не откроется. «Не опубликован» — сериал есть, но не опубликован; «адрес не найден» — сериала с таким адресом больше нет: адрес сериала изменили или сериал удалили.",
    archivePending: "Убираем…",
  },
  reminders: {
    kicker: "Рассылка",
    title: "Напоминания о новых эпизодах",
    pendingBadge: (n: number) =>
      `${n} ${ruPlural(n, ["адрес ждёт", "адреса ждут", "адресов ждут"])}`,
    description:
      "Зрители, оставившие почту после финала. Выберите вышедший эпизод — каждому уйдёт письмо со ссылкой на него.",
    episodeOption: (s: number, e: number, title: string | null) =>
      `S${s} · E${e}${title ? ` — ${title}` : ""}`,
    confirmSend: (p: { count: number; episode: string; show: string }) =>
      `Письмо о новом эпизоде сериала «${p.show}» (${p.episode}) уйдёт ${p.count} ${ruPlural(p.count, ["адресу", "адресам", "адресам"])}.\n\nОтменить отправку нельзя: письма уходят сразу, а эти адреса перестают ждать письма.`,
    sendCta: "Разослать письма",
    sendPending: "Отправляем…",
    sentOk: (n: number) =>
      `Отправлено ${n} ${ruPlural(n, ["письмо", "письма", "писем"])}.`,
    noPending:
      "Пока никто не ждёт письма. Форма показывается зрителям после финального эпизода сериала.",
    sentSoFar: (n: number) => `Уже уведомлено адресов: ${n}`,
    notConfigured:
      "Resend не подключён — задайте RESEND_API_KEY, чтобы отправлять письма. Адреса при этом продолжают сохраняться.",
    publishFirst:
      "Сначала опубликуйте сериал — письмо ведёт на публичную страницу просмотра.",
    noEpisodes: "Нет готовых эпизодов для рассылки.",
    errorEpisodeInvalid: "Эпизод не найден или ещё не готов.",
    errorNoPending: "Нет адресов, ожидающих письма.",
    errorSendFailed:
      "Resend вернул ошибку — часть писем могла не уйти. Проверьте дашборд Resend и попробуйте ещё раз.",
    errorUnknown: "Что-то пошло не так. Попробуйте ещё раз.",
    episodeLabel: "Эпизод, о котором письмо",
    summary: (p: { count: number; episode: string }) =>
      `${p.count} ${ruPlural(p.count, ["адрес получит", "адреса получат", "адресов получат"])} письмо про ${p.episode}.`,
    capNote: (cap: number, left: number) =>
      `За одну рассылку уходит не больше ${cap} писем. Ещё ${left} ${ruPlural(left, ["адрес останется", "адреса останутся", "адресов останутся"])} ждать — разошлите ещё раз.`,
    confirmTitle: "Разослать письма?",
    confirmCta: "Разослать",
    rejected: (n: number) =>
      `${n} ${ruPlural(n, ["адрес отклонён", "адреса отклонены", "адресов отклонено"])} почтовым сервисом: письмо на них не ушло, и повторно они в рассылку не попадут.`,
    allSent: "Все адреса, ждавшие письма, обработаны.",
  },
  // Story ideas sent through the public /ideas landing (#297). Read-only:
  // the panel lists and deletes (spam, a fan's request) and never edits.
  ideasList: {
    eyebrow: "Фанаты",
    title: "Идеи историй",
    sub: "Идеи, присланные через публичную страницу /ideas. Правки нет: удаление — для спама и по просьбе автора.",
    countLine: (shown: number, total: number) => {
      const all = `всего ${total} ${ruPlural(total, ["идея", "идеи", "идей"])}`;
      return shown < total ? `показаны последние ${shown} · ${all}` : all;
    },
    empty: "Идей пока нет. Форма живёт на странице /ideas.",
    colReceived: "Получена",
    colSource: "Источник · кампания",
    continuation: "Продолжение",
    newSeries: "Новый сериал",
    showGone: "сериал удалён",
    yes: "да",
    no: "нет",
    delete: "Удалить",
    deleteConfirm: (title: string) =>
      `Удалить идею «${title}»? Будут стёрты текст истории, имя и email автора. Это действие необратимо.`,
    retentionNote:
      "Каждая идея удаляется автоматически через 24 месяца после отправки. «Источник · кампания» — первое касание; пусто, если у автора не было маркетингового согласия.",
    colPitch: "Идея",
    colAuthor: "Автор",
    // Поиск только по строкам на странице (#512): в адрес и в логи ничего
    // не уходит.
    searchLabel: "Поиск по идеям",
    searchPlaceholder: "Название, логлайн, автор или email",
    searchEmpty:
      "Среди показанных идей ничего не нашлось. Поиск не заглядывает в текст истории.",
    deleteFailed: "Не удалось удалить идею. Попробуйте ещё раз.",
  },
  ideaDetail: {
    back: "Идеи",
    kickerContinuation: "Продолжение сериала",
    kickerNewSeries: "Новый сериал",
    untitled: "Без названия",
    received: (date: string) => `получена ${date}`,
    pitchKicker: "Питч",
    pitchTitle: "Сериал, название и логлайн",
    seriesLabel: "Сериал",
    workingTitleLabel: "Рабочее название",
    loglineLabel: "Логлайн",
    storyKicker: "История",
    storyTitle: "Текст идеи",
    storyHint:
      "Показан как простой текст: ссылки не кликабельны, разметка не исполняется.",
    authorKicker: "Автор",
    authorTitle: "Кредит и контакт",
    nameLabel: "Имя или псевдоним",
    emailLabel: "Email",
    localeLabel: "Язык сайта",
    marketingLabel: "Письма о новых эпизодах",
    termsLabel: "Версия условий",
    idLabel: "Id",
    attributionKicker: "Атрибуция",
    attributionTitle: "Откуда пришёл автор",
    attributionHint: "Пусто, если у автора не было маркетингового согласия.",
    firstTouch: "Первое касание",
    lastTouch: "Последнее касание",
    deleteDescription:
      "Удаление стирает идею целиком. Для спама и по просьбе автора (письмо на maksym@matio.tv) — тогда запишите id в реестр заявок. Это действие необратимо.",
    deleteConfirm: (title: string) =>
      `Удалить идею «${title}»? Будут стёрты текст истории, имя и email автора. Это действие необратимо.`,
    deleteThisIdea: "Удалить идею",
    deleteFailed: "Не удалось удалить идею. Попробуйте ещё раз.",
    pagerLabel: "Соседние идеи",
    newer: "Новее",
    older: "Старее",
  },
  // Job applications sent through the public /careers page (#376). Read and
  // delete only — no edit, no candidate statuses (registry).
  careersList: {
    eyebrow: "Найм",
    title: "Заявки на вакансии",
    sub: "Заявки, присланные через публичную страницу /careers. Правки нет: удаление — для спама и по просьбе кандидата.",
    countLine: (shown: number, total: number) => {
      const all = `всего ${total} ${ruPlural(total, ["заявка", "заявки", "заявок"])}`;
      return shown < total ? `показаны последние ${shown} · ${all}` : all;
    },
    filterAria: "Фильтр по вакансии",
    filterAll: "Все",
    empty: "Заявок пока нет. Форма живёт на странице /careers.",
    emptyFiltered: "На эту вакансию заявок пока нет.",
    colReceived: "Получена",
    colName: "Имя",
    colPosition: "Вакансия",
    colEmail: "Email",
    retentionNote:
      `Каждая заявка удаляется автоматически через ${JOB_APPLICATION_RETENTION_MONTHS} ${ruPlural(JOB_APPLICATION_RETENTION_MONTHS, ["месяц", "месяца", "месяцев"])} после отправки.`,
    searchLabel: "Поиск по заявкам",
    searchPlaceholder: "Имя, город или email",
    searchEmpty: "Среди показанных заявок ничего не нашлось.",
  },
  careerDetail: {
    back: "Заявки",
    received: (date: string) => `получена ${date}`,
    candidateKicker: "Кандидат",
    candidateTitle: "Контакт",
    nameLabel: "Имя",
    emailLabel: "Email",
    locationLabel: "Где живёт",
    positionLabel: "Вакансия",
    workKicker: "Работы",
    workTitle: "Ссылки и профили",
    workHint:
      "Кликабельны только ссылки http(s); @handle показан текстом. Ссылки открываются в новой вкладке без реферера.",
    linkedinLabel: "LinkedIn",
    portfolioLabel: "Портфолио / работы",
    socialsLabel: "Соцсети",
    none: "—",
    messageKicker: "О себе",
    messageTitle: "Текст кандидата",
    messageHint:
      "Показан как простой текст: ссылки не кликабельны, разметка не исполняется.",
    idLabel: "Id",
    deleteDescription:
      "Удаление стирает заявку целиком. Для спама и по просьбе кандидата (письмо на maksym@matio.tv) — тогда запишите id в реестр заявок. Это действие необратимо.",
    deleteConfirm: (name: string, role: string) =>
      `Удалить заявку: ${name}, ${role}? Будут стёрты контакты, ссылки и текст кандидата. Это действие необратимо.`,
    deleteThis: "Удалить заявку",
    delete: "Удалить",
    deleteFailed: "Не удалось удалить заявку. Попробуйте ещё раз.",
    pagerLabel: "Соседние заявки",
    newer: "Новее",
    older: "Старее",
  },
};

export type AdminDict = typeof ru;

export const en: AdminDict = {
  language: {
    lang: "en",
    ru: "Русский",
    en: "English",
    switchAria: "Switch admin language",
  },
  nav: {
    homeAria: "Matio admin home",
    adminBadge: "Admin",
    shows: "Shows",
    actors: "Actors",
    analytics: "Analytics",
    trackedLinks: "Links",
    ideas: "Ideas",
    careers: "Applications",
    backToApp: "View site",
    sectionsAria: "Admin sections",
  },
  // Browser tab titles (#512): every admin page used to carry the public
  // site's title, so two open tabs were indistinguishable.
  pageTitle: {
    suffix: "Matio Admin",
    shows: "Shows",
    showNew: "New show",
    show: "Show",
    season: "Season",
    episode: "Episode",
    actors: "Actors",
    actorNew: "New actor",
    actor: "Actor",
    analytics: "Analytics",
    sessions: "Sessions",
    links: "Links",
    ideas: "Ideas",
    idea: "Idea",
    careers: "Applications",
    application: "Application",
  },
  notFound: {
    title: "No such page",
    body: "The record may have been deleted, or the link is out of date. Nothing on the site was affected.",
    back: "Back to shows",
  },
  actorsList: {
    eyebrow: "Catalog",
    title: "Virtual actors",
    total: (n: number) => `${n} total`,
    newActor: "New actor",
    noActorsYet: "No actors yet.",
    createFirstActor: "Add the first actor",
    showCount: (n: number) => `${n} ${n === 1 ? "show" : "shows"}`,
    edit: "Edit",
    delete: "Delete",
    deleteConfirm: (name: string) =>
      `Delete actor "${name}"? They will disappear from every show page. This cannot be undone.`,
    searchLabel: "Search actors",
    searchPlaceholder: "Name, page address or archetype",
    searchEmpty: "No actor matches the search.",
  },
  actorForm: {
    identityKicker: "Identity",
    identityTitle: "Name, page address & bio",
    nameLabel: "Name",
    namePlaceholder: "NOVA",
    slugLabel: "Page address (slug)",
    slugHint:
      "Lowercase letters, digits and hyphens. The actor's page on the site: /actors/…",
    slugPlaceholder: "nova",
    taglineLabel: "Archetype",
    taglineHint: "One line under the name — e.g. the character archetype.",
    taglinePlaceholder: "AI detective with a dark past",
    bioLabel: "Bio",
    bioHint:
      "Shown in the hover card on show pages and on the actor's page.",
    bioPlaceholder: "A couple of sentences about the virtual actor.",
    avatarKicker: "Avatar",
    avatarTitle: "Actor portrait",
    avatarLabel: "Avatar",
    avatarHint:
      "Square 1:1 · 512×512 or larger. Used for the cast circle, hover card, and actor page.",
    createActor: "Create actor",
    slugChangeWarning: (oldPath: string, indexed: boolean) =>
      `The address will change: ${oldPath} will stop opening, and there is no redirect to the new one.${
        indexed
          ? " The old address is in the sitemap for search engines and linked from show pages."
          : ""
      }`,
    saveChanges: "Save changes",
  },
  actorEdit: {
    backToActors: "Actors",
    viewOnSite: "View on site",
    appearsInKicker: "Appearances",
    appearsInTitle: "Shows featuring this actor",
    noAppearances:
      "Not part of any show yet. Cast is managed on each show's page.",
    asCharacter: (c: string) => `as ${c}`,
    deleteActorDescription:
      "Deleting removes the actor from every show page. This cannot be undone.",
    deleteConfirm: (name: string) =>
      `Delete actor "${name}"? This cannot be undone.`,
    deleteThisActor: "Delete actor",
    showDeleted: "deleted",
  },
  showsList: {
    eyebrow: "Catalog",
    title: "Shows",
    totalAndPublished: (total: number, published: number) =>
      `${total} total · ${published} published`,
    newShow: "New show",
    noShowsYet: "No shows yet.",
    createFirstShow: "Create the first show",
    featured: "On the home banner",
    justReleased: "Just released",
    popular: "Popular",
    seasonCount: (n: number) => `${n} ${n === 1 ? "season" : "seasons"}`,
    updatedDate: (date: string) => `updated ${date}`,
    delete: "Delete",
    // Deleting a show is a SOFT delete (softDeleteShow stamps deleted_at):
    // the rows stay, but the panel cannot bring it back and the address
    // stays taken.
    deleteConfirm: (p: {
      title: string;
      slug: string;
      seasons: number;
      episodes: number;
      published: boolean;
      onBanner: boolean;
    }) =>
      [
        `"${p.title}" will disappear from the catalog and from the admin panel.` +
          (p.published
            ? " It is published right now — its page will stop opening."
            : "") +
          (p.onBanner
            ? " Another published show, if there is one, will take the home banner automatically. To choose which, feature it on its page."
            : ""),
        p.seasons > 0
          ? `${p.seasons} ${p.seasons === 1 ? "season" : "seasons"}` +
            (p.episodes > 0
              ? ` and ${p.episodes} ${p.episodes === 1 ? "episode" : "episodes"} stay in the database with viewers' progress, but nothing will be able to open them.`
              : ` ${p.seasons === 1 ? "stays" : "stay"} in the database, but nothing will be able to open ${p.seasons === 1 ? "it" : "them"}.`)
          : null,
        `The show can only be brought back through the database. The page address /shows/${p.slug} stays taken: a new show cannot be created with it.`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    statusDraft: "draft",
    statusPublished: "published",
    deleteTitle: "Delete this show?",
    deleteConfirmLabel: "Delete show",
    filterAria: "Filter by status",
    filterAll: "All",
    filterPublished: "Published",
    filterDraft: "Drafts",
    searchLabel: "Search by title or page address",
    searchPlaceholder: "Find a show…",
    searchEmpty: "No shows match this search.",
    episodeSummary: (total: number, ready: number) =>
      total === 0
        ? "no episodes"
        : `${total} ${total === 1 ? "episode" : "episodes"} · ${ready} ready`,
    noShowsHint:
      "Create the first show — seasons and episodes are added on its page.",
    noPublished: "No published shows yet.",
    noDrafts: "No drafts — every show is published.",
    showAll: "Show all",
  },
  errorBoundary: {
    title: "Something went wrong",
    unexpectedError: "An unexpected error occurred.",
    tryAgain: "Try again",
    backToAdminHome: "Back to admin home",
  },
  analytics: {
    eyebrow: "Analytics",
    heading: "Dashboard",
    rangeLast24Hours: "last 24 hours",
    rangeLast7Days: "last 7 days",
    rangeLast30Days: "last 30 days",
    rangeLast90Days: "last 90 days",
    rangeAllTime: "all time",
    rangeCustom: "custom range",
    rangeSelected: "selected range",
    touchFirst: "first-touch",
    touchLast: "last-touch",
    granularityToken: (g: string) => g,
    kpiSignups: "Signups",
    // "pre-purchase" — accounts created by a pay-first purchase
    // (signup_origin='guest_checkout') are excluded: they materialize at
    // payment and would double-read the "New subs" metric.
    kpiSignupsSub: (range: string) => `${range} · pre-purchase`,
    kpiTrialPreviews: "Trial previews",
    kpiConversions: "Conversions",
    kpiConversionsSub: "trials → paid",
    kpiTrialToPaid: "Sessions → paid",
    // "by session start" — the cohort is windowed on session start;
    // conversion lands later (Stripe webhook), so fresh windows read low.
    kpiSessionsSub: (converted: number | string, started: number | string) =>
      `${converted}/${started} sessions · by session start`,
    kpiMrr: "MRR",
    kpiCancellations: "Cancellations",
    // "by last update" — no canceled_at column; the window keys on
    // updated_at (last webhook mirror), so this is an approximation.
    kpiCancellationsSub: (range: string) => `${range} · by last update`,
    kpiActiveSub: (n: number, price: number) => `${n} active × $${price}`,
    kpiServicedSub: (n: number | string) => `${n} serviced`,
    kpiNewSubs: "New subs",
    // How many of the new subs came via the pay-first guest checkout
    // (signup_origin='guest_checkout'). These accounts are NOT in "Signups"
    // (created at purchase), so we surface them here to keep guest buyers
    // visible on the dashboard.
    kpiNewSubsGuestSub: (range: string, n: number) =>
      `${range} · ${n} via guest checkout`,
    sectionAcquisitionFunnel: "Acquisition funnel",
    sectionAcquisitionFunnelHint:
      "60s previews · started → engaged → near paywall → converted",
    funnelPreviewsStarted: "Trial previews started",
    funnelPreviewsStartedHint: "Distinct (session, show) trial rows in range",
    funnelPlayed: "Played (>0s)",
    funnelPlayedHint: "Trials that recorded any playhead",
    funnelReachedPaywall: "Reached paywall (~55s+)",
    funnelReachedPaywallHint: "Got near the 60s preview cap",
    funnelConverted: "Converted to paid",
    funnelConvertedHint: "Trial sessions now marked converted",
    funnelDepthNote: (n: number | string) =>
      `Trial depth is the last-saved resume playhead per session, not cumulative watch time — “played” undercounts very short previews that never ticked a save. Avg depth ${n}s of the 60s cap. Rows before 2026-05-31 were minted on page-load (not play) and undercount play-through.`,
    sectionSubscriptions: "Subscriptions",
    sectionSubscriptionsHintMix: (scope: string) => `mix · ${scope}`,
    scopeActiveOnly: "active only",
    scopeAllStatuses: "all statuses",
    scopeAccessGranting: "access-granting only",
    sectionTrend: "Trend",
    sectionChannelsCampaigns: (touch: string) =>
      `Channels & campaigns · ${touch}`,
    sectionChannelsCampaignsHintFirst:
      "which channel opened the relationship — switch to last-touch to reconcile with Meta/Google",
    sectionChannelsCampaignsHintLast:
      "what ad platforms attribute the conversion to",
    sectionTrialPreviewDepth: "Trial preview depth",
    sectionTrialPreviewDepthHint: "how far into the 60s preview viewers get",
    sectionSubscriberEngagement: "Subscriber engagement",
    sectionSubscriberEngagementHint:
      "watch_progress · subscriber-only · all-time",
    kpiCompletionRate: "Completion rate",
    kpiCompletionRateSub: (
      completed: number | string,
      total: number | string,
    ) => `${completed}/${total} finished`,
    kpiAvgPctWatched: "Avg % watched",
    kpiSampleSize: (n: number | string) => `n=${n}`,
    kpiAvgPerViewer: "Avg / viewer",
    minutes: (n: number | string) => `${n} min`,
    kpiViewersCount: (n: number) => `${n} viewer${n === 1 ? "" : "s"}`,
    kpiWatchRows: "Watch rows",
    kpiWatchRowsSub: "subscriber resume points",
    engagementApproxNote:
      "Approximate — resume playhead per (subscriber, episode), not cumulative minutes. Real watch-time is in the Mux panel below.",
    sectionTopShows: "Top shows",
    sectionTopShowsHint:
      "subscriber watch time (resume-position proxy) · all-time · approximate",
    topShowsRowSub: (viewers: number, pct: number | string) =>
      `${viewers} viewer${viewers === 1 ? "" : "s"} · ${pct}%`,
    topShowsEmpty: "No subscriber watch progress recorded yet.",
    sectionWatchTimeMux: "Watch time · Mux Data",
    sectionWatchTimeMuxHint: (window: string) =>
      `real playback · ${window} · home banner video excluded · consenting viewers only`,
    muxClampedNotice:
      "Mux Data caps at a 30-day window — showing the last 30 days even though the dashboard range is wider.",
    muxNotConnectedPrefix: "Not connected. Add a Mux access token with",
    muxNotConnectedAs: "as",
    muxNoData:
      "Connected — no views recorded in this window yet. Mux Data appears a few minutes after consenting viewers watch.",
    muxError:
      "Mux Data is unavailable right now — try refreshing in a minute.",
    kpiTotalWatchTime: "Total watch time",
    hours: (n: number | string) => `${n} h`,
    kpiViews: "Views",
    kpiUniqueViewers: "Unique viewers",
    kpiAvgView: "Avg view",
    kpiAvgViewSub: "per view",
    muxByShowViews: (n: number) =>
      `${n.toLocaleString("en-GB")} view${n === 1 ? "" : "s"}`,
    campaignTableEmpty:
      "No campaign data in this range. Tag landing URLs with utm_source / utm_medium / utm_campaign to attribute.",
    campaignSessionsNote:
      "Sessions counts both 60s previews and free-tier sessions — totals exceed the preview-only funnel above.",
    tableColCampaign: "Campaign",
    tableColSourceMedium: "Source / medium",
    tableColTrials: "Sessions",
    tableColSignups: "Signups",
    tableColSubs: "New subs",
    tableColTrialToSub: "Sess→sub",
    tableColTrialToSubTitle:
      "In-range subs over in-range sessions — linked by attribution only, not a per-session cohort",
    tableColMrr: "New MRR",
    tableColWall: "Wall %",
    tableColWallTitle:
      "Share of sessions reaching the preview paywall (≥55s), the sign-up wall, or the end of the free tier",
    // ---- episode-gated funnel (free tier, per show) ----
    episodeFunnelTitle: (title: string) => `Episode funnel · ${title}`,
    episodeFunnelHint: (free: number, member: number, range: string) =>
      `${free} free + ${member} member episodes · ${range}`,
    efStarted: "Started watching free",
    efStartedHint: "Anonymous sessions that played a free episode in range",
    efWallHit: "Hit sign-up wall",
    efWallHitHint: "Wall shown, or reached the end of the free tier",
    // Variant for shows with no member episodes: after the free tier the
    // viewer lands straight on the subscription paywall (pay-first) — there
    // is no sign-up wall.
    efPaywallDirect: "Hit subscription paywall",
    efPaywallDirectHint:
      "Reached the end of the free tier — next stop is the paywall (no member episodes on this show)",
    efSignedUp: "Got an account",
    efSignedUpHint:
      "Wall-stage sessions linked to a user account. Under pay-first the account is created at purchase — no longer a pre-payment signup",
    efMemberWatchers: "Watched member episodes",
    efMemberWatchersHint: "Linked users with progress on any member episode",
    efPaywallHit: "Hit subscription paywall",
    efPaywallHitHint: "Linked users who completed the last member episode",
    efSubscribed: "Subscribed",
    efSubscribedHint:
      "Funnel sessions marked converted by the Stripe webhook",
    efMemberEpisodesLabel: "Member episodes · linked users",
    efCompleted: (n: number | string) => `${n} completed`,
    efViewers: (n: number) =>
      `${n.toLocaleString("en-GB")} viewer${n === 1 ? "" : "s"}`,
    efNoMemberViews: "No member-episode views yet.",
    efDepthLabel: "Free-tier depth · sessions reaching episode N",
    efDepthNote:
      "Depth is the furthest episode position a session started (write-monotonic), not completion. Account linking: classic signups use the trial cookie with an IP-bucket fallback (can slightly over-attribute on shared networks); pay-first purchases link by exact token only (can under-attribute when a webview dropped the cookie).",
    // ---- Free mode: organic funnel (PAYMENTS_ENABLED unset) ----
    freeModeBadge: "free mode",
    kpiFreeSessions: "Watch sessions",
    // “browsers” = distinct trial cookies in range (one cookie can open
    // several shows → sessions exceed browsers).
    kpiFreeSessionsSub: (viewers: number) =>
      `${viewers.toLocaleString("en-GB")} browser${viewers === 1 ? "" : "s"}`,
    kpiPlayed: "Started watching",
    kpiPctOfSessions: (pct: number | string) => `${pct}% of sessions`,
    kpiEngaged2: "2+ episodes",
    kpiAvgDepth: "Episodes per session",
    kpiAvgDepthSub: "among sessions that played",
    sectionOrganicFunnel: "Organic funnel",
    sectionOrganicFunnelHint:
      "anonymous watch sessions in range · no walls, no payments",
    ofSessions: "Sessions",
    ofSessionsHint:
      "trial_sessions row (browser × show), minted when the player starts",
    ofPlayed: "Started watching",
    ofPlayedHint: "Has a saved position — frames actually rendered",
    ofEngaged2: "Reached episode 2",
    ofEngaged2Hint: "Furthest episode started ≥ 2",
    ofEngaged3: "Reached episode 3",
    ofEngaged3Hint: "Furthest episode started ≥ 3",
    organicDepthNote: (avg: number | string) =>
      `Avg ${avg} episodes per session among those that played. Session counts are a floor: the 10-mints-per-(IP, show)-hour cap silently drops tracking on hot networks (CGNAT, webviews), and visitors without cookie consent (asked in every country since 2026-10-19) carry no UTM cookies.`,
    sectionSources: "Traffic sources",
    sourcesEmpty:
      "No tagged traffic yet — create a tracked link and share it.",
    sourceSessionsCount: (n: number) =>
      `${n.toLocaleString("en-GB")} session${n === 1 ? "" : "s"}`,
    sourceRowSub: (viewers: number) =>
      `${viewers.toLocaleString("en-GB")} browser${viewers === 1 ? "" : "s"}`,
    tableColSessions: "Sessions",
    tableColPlayedPct: "Played",
    tableColAvgEps: "Eps/session",
    tableColDeepPct: "2+ eps",
    campaignFreeNote:
      "Sessions are anonymous watch sessions under the selected attribution model; “(direct)” means no UTM tags (organic, hand-typed URLs and clicks from visitors without cookie consent — asked in every country since 2026-10-19). Signups are accounts whose touch under the selected model matched the campaign.",
    sectionTrackedLinks: "Tracked links",
    sectionTrackedLinksHint: "first-touch · selected range",
    trackedLinksManage: "Manage links →",
    trackedLinksEmpty:
      "No links yet. Create one under “Links” and share it on social.",
    tlColName: "Link",
    tlColTarget: "Target",
    tlColSessions: "Sessions",
    tlColPlayed: "Played",
    tlColSignups: "Signups",
    tlColAllTime: "All time",
    showDepthTitle: (title: string) => `Depth · ${title}`,
    showDepthHint: (started: number, range: string) =>
      `${started.toLocaleString("en-GB")} session${started === 1 ? "" : "s"} · ${range}`,
    showDepthPlayed: (n: number | string) => `started watching: ${n}`,
    showDepthBarsNote:
      "Sessions that reached episode N (cumulative, by furthest episode started).",
    sectionSignedInEngagement: "Engagement · signed-in viewers",
    sectionSignedInEngagementHint:
      "watch_progress: viewers with an account (any signed-in user while free mode is on) · all time",
    // ---- Signup funnel (REQUIRE_SIGNUP: anonymous playback gated, the top
    // of funnel lives only in PostHog) ----
    sectionSignupFunnel: "Signup funnel",
    signupFunnelHint: "site-wide · range only — filters don't apply",
    sfVisitors: "Visitors",
    sfVisitorsHint: "Unique visitors per PostHog ($pageview)",
    sfWall: "Saw the signup wall",
    sfWallHint: "signup_wall_shown event (PostHog), unique visitors",
    sfSignups: "Signed up",
    sfSignupsHint: "Accounts created in range (clerk_signup) — from our DB",
    sfWatching: "New signups who watched",
    sfWatchingHint:
      "Of the in-range signups — saved watch progress (watch_progress, DB)",
    sfBySourceLabel: "Visitors by source (PostHog)",
    sfBySourceEmpty: "No pageviews in range.",
    sfSourceRowSub: (wall: number) => `saw the wall: ${wall.toLocaleString("en-GB")}`,
    sfVisitorsCount: (n: number) =>
      `${n.toLocaleString("en-GB")} visitor${n === 1 ? "" : "s"}`,
    sfConsentNote:
      "Visitors and Wall are PostHog persons: only browsers that consented to marketing cookies are counted (asked in every country since 2026-10-19), so they are a floor. Signed up and Watched come from our own DB.",
    sfNotConnected1:
      "Panel not connected. Create a PostHog personal API key with the",
    sfNotConnected2: "scope and set",
    sfError: "Couldn't fetch PostHog data.",
    ofGateNote:
      "Mandatory signup (REQUIRE_SIGNUP) has been on since 2026-07-16: anonymous sessions are no longer minted and this funnel stops filling. The live top of funnel is in “Signup funnel” above.",
  },
  showNew: {
    heading: "Create a show",
    subheading: "You can add seasons and episodes after it’s created.",
  },
  showEdit: {
    viewOnSite: "View on site",
    homeHeroKicker: "Home page",
    featuredShowTitle: "Home banner",
    heroCurrentDescription:
      "This show is on the home page's main banner right now. Only one show can be there.",
    removeFromHero: "Take off the banner",
    heroPromoteDescription:
      "Put this show on the home page's main banner. The show that is there now will be taken off.",
    heroPublishFirstDescription:
      "Publish the show first — only published shows can go on the home banner.",
    featureOnHome: "Put on the banner",
    contentKicker: "Content",
    seasonsTitle: "Seasons and episodes",
    seasonCount: (n: number) => `${n} ${n === 1 ? "season" : "seasons"}`,
    seasonLabel: (n: number) => `Season ${n}`,
    // Deleting a season is a REAL delete: the cascade takes the episodes and,
    // with them, viewers' watch_progress and watch_segments. Mux keeps the
    // videos.
    deleteSeasonConfirm: (
      n: number,
      p: { episodes: number; branches: number; orphanedBranches?: number },
    ) =>
      p.episodes + p.branches === 0
        ? `Season ${n} is empty — it has no episodes. It will be deleted for good.`
        : [
            `Season ${n} will be deleted for good, together with ${[
              p.episodes > 0 && `${p.episodes} ${p.episodes === 1 ? "episode" : "episodes"}`,
              p.branches > 0 && `${p.branches} ${p.branches === 1 ? "branch" : "branches"}`,
            ]
              .filter(Boolean)
              .join(" and ")}.`,
            "Viewers' watch progress and the viewing statistics for those episodes are erased with them, and the forks leading into those episodes disappear. The videos themselves stay in Mux.",
            (p.orphanedBranches ?? 0) > 0
              ? `${p.orphanedBranches} ${p.orphanedBranches === 1 ? "branch" : "branches"} stored in other seasons ${p.orphanedBranches === 1 ? "comes" : "come"} off this season's episodes: ${p.orphanedBranches === 1 ? "it becomes an ordinary episode" : "they become ordinary episodes"} listed on the site.`
              : null,
            "This cannot be undone.",
          ]
            .filter(Boolean)
            .join("\n\n"),
    seasonNumberPlaceholder: "No.",
    seasonNumberAria: "Season number",
    seasonTitlePlaceholder: "Title (optional)",
    seasonTitleAria: "Season title",
    add: "Add",
    deleteShowDescription:
      "The show disappears from the catalog and from the admin panel. Its seasons, episodes and viewers' progress stay in the database, but the show can only be brought back through the database, and its page address stays taken.",
    deleteThisShow: "Delete this show",
    statusDraft: "draft",
    statusPublished: "published",
    featured: "On the home banner",
    castKicker: "Cast",
    castTitle: "Virtual actors",
    castCount: (n: number) => `${n} ${n === 1 ? "actor" : "actors"}`,
    noCastYet: "No actors added yet. Add the first one below.",
    characterPlaceholder: "Character (optional)",
    characterAria: (name: string) => `${name}'s character in this show`,
    characterAddAria: "Character in this show",
    saveCharacter: "Save",
    moveUpAria: (name: string) => `Move ${name} up`,
    moveDownAria: (name: string) => `Move ${name} down`,
    removeCastConfirm: (name: string) =>
      `Remove "${name}" from this show's cast? The actor itself is not deleted.`,
    removeFromCast: "Remove",
    addToCast: "Add",
    selectActorAria: "Pick an actor",
    selectActorPlaceholder: "— actor —",
    allActorsAdded: "Every existing actor is already in the cast.",
    noActorsExistHint: "No actors exist yet — create them first.",
    manageActorsLink: "Manage actors →",
    sectionNavAria: "Sections of the show page",
    navEpisodes: "Episodes",
    navDetails: "Details",
    navArtwork: "Artwork",
    navCast: "Cast",
    navReminders: "Email",
    seasonSummary: (c: { total: number; ready: number; branches: number }) =>
      (c.total === 0
        ? "no episodes"
        : `${c.total} ${c.total === 1 ? "episode" : "episodes"} · ${c.ready} ready`) +
      (c.branches > 0
        ? ` · ${c.branches} ${c.branches === 1 ? "branch" : "branches"}`
        : ""),
    noSeasonsTitle: "No seasons yet",
    noSeasonsHint:
      "Add the first season below — episodes are added inside a season.",
    noEpisodesInSeason: "This season has no episodes yet.",
    addEpisode: "Add an episode",
    newSeasonLabel: "New season",
    deleteSeasonTitle: (n: number) => `Delete Season ${n}?`,
    deleteSeasonLabel: "Delete season",
    heroDraftDescription:
      "This show is marked for the home banner, but it is not published right now, so the banner does not show it. Once published, it goes back on the banner.",
    newTabHint: "opens in a new tab",
  },
  season: {
    seasonN: (n: number) => `Season ${n}`,
    panelKickerContent: "Content",
    panelTitleEpisodes: "Episodes",
    edit: "Edit",
    deleteEpisodeConfirm: (number: number, title: string, branches = 0) =>
      `Delete episode ${number} "${title}"?\n\nViewers' watch progress and the watch statistics of this episode go with it.${branches > 0 ? ` ${enBranchesNote(branches)}` : ""} The video file stays in Mux. This cannot be undone.`,
    delete: "Delete",
    addAnEpisode: "New episode",
    fieldNumber: "Number",
    fieldTitle: "Title",
    episodeTitlePlaceholder: "Episode title",
    fieldDescription: "Description",
    descriptionPlaceholder: "Optional synopsis.",
    emptyEpisodesTitle: "This season has no episodes yet",
    emptyEpisodesHint:
      "Add the first one in the form below — its page opens next, and that is where the video is uploaded.",
    deleteEpisodeTitle: (number: number) => `Delete episode ${number}?`,
    accessHint:
      "The “Who can watch” list in an episode's row is saved at once, with no button, and takes effect on the site immediately.",
    episodeLinkAria: (number: number, title: string) =>
      `Open episode ${number} "${title}"`,
    editKicker: "Season",
    editTitle: "Season number and title",
    editHint:
      "Viewers see the title on the show page when the show has more than one season. The number sets the order of seasons on the site.",
    seasonNumberLabel: "Season number",
    seasonTitleLabel: "Season title",
    seasonTitlePlaceholder: "Optional",
    saveSeason: "Save season",
    numberHint: (floor: number) =>
      `The next free number is filled in. Number branches from ${floor}.`,
    addAndUpload: "Add and go to the video upload",
    addAnother: "Add and stay here",
    addPending: "Adding…",
    addedStay: "Episode added — it is in the list above.",
  },
  episode: {
    kickerSeasonEpisode: (s: number, e: number) =>
      `Season ${s} · Episode ${e}`,
    videoKicker: "Video",
    replaceVideo: "Replace video",
    uploadVideo: "Upload video",
    videoUploadHint:
      "The file goes straight to the video host, Mux. After the upload Mux processes the video — usually a few minutes — and the status changes to Ready by itself.",
    noPreviewYet: "No frame yet",
    noVideo: "No video",
    metaStatus: "Status",
    metaDuration: "Duration",
    metaAssetId: "Video ID in Mux",
    metaPlaybackId: "Playback ID",
    detailsKicker: "Details",
    episodeInfo: "Episode info",
    fieldNumber: "Number",
    fieldTitle: "Title",
    fieldDescription: "Description",
    skipIntro: "Skip intro",
    skipIntroBlankHint: "Leave both blank to hide the chip",
    fieldStart: "Start",
    fieldEnd: "End",
    secondsHint: "seconds or m:ss",
    skipIntroPlaceholderStart: "e.g. 0:05",
    skipIntroPlaceholderEnd: "e.g. 1:00",
    introRangeError: "End must be later than Start.",
    skipIntroExplain:
      "The player shows a “Skip intro” pill while playback is in this window and seeks to End on click.",
    savingPending: "Saving…",
    saveChanges: "Save changes",
    deleteDescription: (branches = 0) =>
      `The episode is deleted together with viewers' watch progress and its watch statistics.${branches > 0 ? ` ${enBranchesNote(branches)}` : ""} The video file stays in Mux. This cannot be undone.`,
    deleteConfirm: (n: number, title: string, branches = 0) =>
      `Delete episode ${n} "${title}"?\n\nViewers' watch progress and the watch statistics of this episode go with it.${branches > 0 ? ` ${enBranchesNote(branches)}` : ""} The video file stays in Mux. This cannot be undone.`,
    deleteThisEpisode: "Delete this episode",
    deleteTitle: (n: number) => `Delete episode ${n}?`,
    introIncomplete: "Fill in both fields — or leave both empty.",
    introNotATime: "Enter a time: seconds (90) or minutes:seconds (1:30).",
    introPastDuration: (clock: string) =>
      `End must be before the end of the video (${clock}).`,
    introDurationNote: (clock: string) => `The video is ${clock} long.`,
    neighboursAria: "Neighbouring episodes",
    neighbourLabel: (n: number) => `Episode ${n}`,
    notOnSiteDraft: "Not on the site yet: the show is not published.",
    notOnSiteNoVideo: "Not on the site yet: the video is not ready.",
    techDetails: "Technical details",
  },
  fork: {
    panelKicker: "Branching",
    panelTitle: "Branch and fork",
    panelHint:
      "A branch is a regular episode the viewer reaches only by picking it on its parent's fork; it appears in no list. A fork is a question at the end of an episode with 2–3 options.",
    branchOfLabel: "Branch of episode →",
    branchOfNone: "— regular episode —",
    branchOfHint: (floor: number) =>
      `Branches are hidden from every public page. Number them from ${floor} so they never collide with the season's regular numbering.`,
    forkTitle: "Fork",
    forkHint:
      "0 options — the regular next episode. 1 option — a silent transition, no question (this is how a branch converges back; the target may be any ready episode). 2–3 options — the viewer is asked; targets must be branches of this episode.",
    promptEn: "Question · EN",
    promptEs: "Question · ES",
    promptPlaceholderEn: "Kiss or hug?",
    promptPlaceholderEs: "¿Beso o abrazo?",
    windowLabel: "Timer",
    windowHint: (min: number, max: number) =>
      `${min}–${max} seconds before the end: when the question appears and how long the viewer has`,
    choicesTitle: "Options",
    choiceN: (n: number) => `Option ${n}`,
    labelEn: "Label · EN",
    labelEs: "Label · ES",
    target: "Leads to",
    targetNone: "— pick an episode —",
    targetBranchOfThis: "branch of this episode",
    targetNotReady: "not ready",
    defaultChoice: "Default when the viewer doesn't pick",
    addChoice: "Add option",
    removeChoice: "Remove",
    previewTitle: "What the viewer sees",
    previewLocaleAria: "Preview language",
    previewTimer: (s: number) => `${s}s`,
    previewAuto: (target: string) =>
      `No question: after this episode “${target}” plays right away.`,
    previewEnding:
      "Ending: after this branch the player shows the series finale.",
    previewLinear:
      "Regular continuation: the next episode in the list plays.",
    previewEmptyPrompt: "(no question yet)",
    previewEmptyLabel: "(no label)",
    savePending: "Saving…",
    save: "Save branching",
    saved: "Saved",
    branchBadge: "branch",
    branchOfBadge: (n: number) => `branch of E${n}`,
    deleteBlockedByChoices:
      "This episode is the target of another episode's fork or transition. Remove it from the options there first, then delete.",
    unsaved: "There are unsaved changes",
    removeChoiceAria: (n: number) => `Remove option ${n}`,
    collapsedHint:
      "This episode is neither a branch nor a fork — it plays in order, like any other.",
    openPanel: "Set up branching",
    becomesBranchWarning:
      "After saving, this episode becomes a branch: it leaves the episode list on the site, and a viewer reaches it only through a fork.",
    targetNotBranchOfThis: "not a branch of this episode",
    targetTaken: "already picked in another option",
  },
  analyticsSpec: {
    eyebrow: "Analytics",
    heading: "Do viewers come back",
    ledgerNote:
      "Visitors, countries and sources come from our own counter, no third-party services. It has been running since July 2026 — earlier periods are empty. Dates are UTC.",
    na: "—",
    freshNote: "No data for the selected period and filters.",
    filterCustom: "Custom dates",
    filterFrom: "Start date",
    filterTo: "End date",
    filterSource: "Source",
    filterAllSources: "All sources",
    filterCountry: "Country",
    filterAllCountries: "All countries",
    filterWindow: "Active viewers over",
    kpiVisits: "Visitors",
    kpiRegistrations: "Registrations",
    kpiConversion: (pct: string) => `${pct} of visitors`,
    kpiNorthStar: "Deep watch (≥80%)",
    kpiNorthStarSub: (deep: number, total: number) =>
      `${deep} of ${total} new ${total === 1 ? "account" : "accounts"}`,
    kpiReleaseRetention: "Return to the next episode",
    kpiReleaseRetentionSub: (ret: number, fin: number) =>
      `${ret} of ${fin} finishers`,
    sectionPulse: "Active audience by day",
    pulseHint: (w: number) =>
      `line — signed-in viewers who watched anything in the last ${w} days; bars — new and returning that day, below — lost (7 days without watching)`,
    pulseNetWeek: (added: number, lost: number, days: number) =>
      `${days === 1 ? "the last day of the range" : `last ${days} days of the range`}: +${added} new · −${lost} lost`,
    pulseWau: (w: number) => `Active over ${w} days`,
    pulseNew: "New",
    pulseReturning: "Returning",
    pulseLost: "Lost",
    pulseRelease: "Episode release",
    sectionFunnel: "New-visitor funnel",
    funnelHint:
      "who first visited in the period and how far they got; watch depth is for the first episode started",
    fVisited: "First visited the site",
    fVisitedHint: (home: number) => `of which the homepage: ${home}`,
    fShow: "Opened a show page",
    fWall: "Saw the sign-up wall",
    fRegistered: "Registered",
    fStarted: "Started watching",
    f25: "Reached 25%",
    f50: "Reached 50%",
    f80: "Reached 80%",
    f100: "Finished",
    sectionGeo: "Geography",
    geoHint:
      "map — registrations by country; table — visitors, registrations and completion",
    geoEmpty: "No registrations in this period",
    geoUnknown: "Unknown",
    geoMapValue: (n: number) => `registrations: ${n}`,
    thCountry: "Country",
    thVisits: "Visitors",
    thConversion: "Registered, %",
    thCompletion: "Finished, %",
    thReleaseRet: "Returned, %",
    sectionMatrix: "Sources × countries",
    matrixHint: "traffic quality, not volume: top 5 countries by visitors",
    thSource: "Source",
    sourceOther: "Other",
    matrixCellTitle: (visits: number, regs: number) =>
      `visitors: ${visits}, registrations: ${regs}`,
    matrixCellHint:
      "Per cell: share of visitors who registered · deep watch of the first episode (≥80%). The highlight follows deep watch, from 5 registrations only.",
    sectionContent: "Episodes and retention",
    contentHint:
      "starts and completions — signed-in viewers who first started the episode in the period",
    widgetAvgPerDay: "Avg watch per viewer-day",
    widgetTotal: "Total hours watched",
    widgetViewerDays: "Viewer-days",
    hoursSuffix: "h",
    thEpisode: "Episode",
    thStarts: "Starts",
    thCompletionRate: "Finished, %",
    thAvgWatched: "Avg % watched",
    thRewatches: "Rewatchers",
    curveTitle: (label: string) => `Retention curve — ${label}`,
    curveYAxis: "% of starts",
    curveViews: "views",
    curveNoData:
      "The curve appears once the episode has views in the selected period (counted in 10-second segments).",
    durationPlotTitle: "Completion and episode length",
    sectionRelease: "Return to new episodes by show",
    releaseHint: "finished ep N → started ep N+1 within 7 days of its release",
    releaseEmpty:
      "Fills in once a show has two released episodes and first completions.",
    presetLabel: (p: string) => p,
    rangeGroupAria: "Period",
    windowGroupAria: "Active-audience window (daily chart)",
    windowOption: (w: number) => `${w} days`,
    applyRange: "Apply",
    resetFilters: "Reset filters",
    refreshing: "Refreshing…",
    kpiRowTitle: "Key figures",
    kpiVisitsHint: "Unique browsers that opened the site in the period",
    kpiRegistrationsHint:
      "New accounts in the period, excluding ones created at guest checkout",
    kpiNorthStarHint:
      "Share of the period's new accounts whose first started episode reached 80% or more",
    kpiReleaseRetentionHint:
      "Finishers of ep N who started ep N+1 within 7 days of its release; episodes released in the period",
    scopeApplies: (list: string) => `Uses: ${list}`,
    scopeIgnores: (list: string) => `ignores: ${list}`,
    scopePeriod: "period",
    scopeSource: "source",
    scopeCountry: "country",
    sourceDirect: "Direct",
    smallSampleNote: (min: number) =>
      `Fewer than ${min} people show as a fraction ("how many of how many") instead of a percentage: on a sample that small a percentage means nothing.`,
    smallSampleTitle: (part: number, whole: number) =>
      `${part} of ${whole} — too few for a percentage`,
    thConversionHint: "Share of this country's visitors in the period who registered",
    thCompletionHint:
      "Share of the episodes started in the period that were finished",
    thReleaseRetHint:
      "Finished ep N and started ep N+1 within 7 days of its release — all time",
    geoUnknownNote:
      "An account's country is recorded when a signed-in viewer opens the player on the site. Registrations that have not watched on the site yet (for example, from the app) have none — so the “Unknown” row's registration share can exceed 100%.",
    thStartsHint: "Signed-in viewers who first started the episode in the period",
    thRewatchesHint: "Viewers whose total watch time reached 130% of the episode's length",
    widgetScope:
      "Watch time and the retention curve cover all viewers: the source and country filters do not apply to them.",
    blockError: "This block could not load. The other figures on the page are current.",
    blockRetry: "Try again",
    worldMapTitle: "Registrations map",
    worldMapAria: (title: string, n: number) =>
      `${title}: ${n} ${n === 1 ? "country" : "countries"} with registrations`,
    worldMapEmptyAria: (title: string) =>
      `${title}: no registrations in this period`,
    pulseAria: (
      from: string,
      to: string,
      peak: number,
      peakDay: string,
      added: number,
      lost: number,
    ) =>
      `Active-audience chart from ${from} to ${to}: peak ${peak} on ${peakDay}; ${added} new and ${lost} lost in the period`,
    curveAria: (starts: number, mid: string, end: string) =>
      `Retention curve: ${starts} started; ${mid} still watching at the middle, ${end} at the end`,
    durationPlotAria: (n: number) =>
      `Scatter plot of completion and length for ${n} ${n === 1 ? "episode" : "episodes"}`,
    selectionSummary: (from: string, to: string) => `${from} — ${to}`,
  },
  analyticsSessions: {
    eyebrow: "Analytics",
    heading: "Sessions",
    subtitle: "An event feed for every visit",
    tabOverview: "Overview",
    tabSessions: "Sessions",
    tabLegacy: "Legacy dashboard",
    coverageNote:
      "Source — PostHog: only cookie-consented visits appear (visitors without cookie consent — asked in every country since 2026-10-19 — and some ad-blocked traffic are invisible here). Times are UTC.",
    listTitle: "Sessions",
    notConfiguredTitle: "PostHog is not connected",
    notConfiguredBody:
      "This page reads sessions via the HogQL API. Set POSTHOG_PERSONAL_API_KEY (a personal API key with the query:read scope) and POSTHOG_PROJECT_ID in the environment and redeploy.",
    loadError: "Could not load sessions from PostHog",
    empty: "No sessions in this period",
    anonymous: "Anonymous",
    direct: "Direct",
    eventsCount: (n: number) => `${n} ${n === 1 ? "event" : "events"}`,
    durationSec: (n: number) => `${n} sec`,
    durationMin: (n: number) => `${n} min`,
    endedOn: (path: string) => `Ended on ${path}`,
    replay: "Session replay ↗",
    showMore: "Show more",
    moreEvents: (n: number) =>
      `${n} more ${n === 1 ? "event" : "events"} hidden`,
    epShort: (n: number) => `ep. ${n}`,
    // Timeline event types (key = PostHog event name).
    eventLabels: {
      $pageview: "opened a page",
      $pageleave: "left the page",
      show_viewed: "show page",
      trial_play_started: "preview started",
      free_episode_started: "started an episode",
      member_episode_started: "started an episode",
      play_attempted: "pressed play",
      first_frame: "video started",
      playback_failed: "playback failed",
      episode_auto_advanced: "auto-advanced to the next episode",
      signup_wall_shown: "saw the signup wall",
      paywall_shown: "saw the paywall",
      signup_cta_clicked: "clicked the signup CTA",
      signup_completed: "signed up",
      checkout_started: "started checkout",
      subscribe_succeeded: "subscribed",
      welcome_signin_succeeded: "signed in after purchase",
      welcome_signin_failed: "failed to sign in after purchase",
      welcome_fallback_shown: "fallback sign-in shown",
    },
    signedIn: "Signed in",
    signedInTitle: (id: string) => `Account ${id}`,
  },
  analyticsFilters: {
    presetAll: "All",
    customPreset: "Custom",
    granularityAuto: "Auto",
    granularityHourly: "Hourly",
    granularityDaily: "Daily",
    granularityWeekly: "Weekly",
    granularityMonthly: "Monthly",
    fromDateAria: "From date",
    toDateAria: "To date",
    intervalLabel: "Interval",
    showLabel: "Show",
    allShows: "All shows",
    channelLabel: "Channel",
    allChannels: "All channels",
    campaignLabel: "Campaign",
    allCampaigns: "All campaigns",
    subsLabel: "Subs",
    statusAccessGranting: "Access-granting",
    statusActiveOnly: "Active only",
    statusAll: "All statuses",
    firstTouch: "First-touch",
    lastTouch: "Last-touch",
    reset: "Reset",
    apply: "Apply",
    presetsAria: "Period",
  },
  charts: {
    approxBadge: "APPROX",
    approxTooltip:
      "Approximate — derived from last-saved playhead, not cumulative watch time",
    noChange: "no change",
    newDelta: "new",
    vsPreviousPeriod: (prev: number | string) =>
      `vs previous period (${prev})`,
    noDataYet: "No data yet.",
    ofPrev: (pct: string) => `${pct} of prev`,
    noSubscriptionsYet: "No subscriptions yet.",
    subs: "subs",
    noPrevious: "no data last period",
    deltaPoints: (v: string) => `${v} pp`,
    deltaUpAria: "up",
    deltaDownAria: "down",
  },
  formSubmit: {
    savingDefault: "Saving…",
    saved: "Saved",
    deletingDefault: "Deleting…",
  },
  // Confirmation dialog that replaced window.confirm (#512).
  confirm: {
    title: "Confirm this action",
    cancel: "Cancel",
    confirmDelete: "Delete",
  },
  // The sticky save bar of the show and actor forms — one for both.
  saveBar: {
    unsaved: "You have unsaved changes",
    saved: "All changes saved",
    notSaved: "Not saved — fix the error above",
    saving: "Saving…",
    cancel: "Cancel",
  },
  imageUpload: {
    uploadFailed:
      "The file could not be uploaded. Reload the page and sign in again if asked. If it keeps failing, tell the developer.",
    altPreview: (label: string) => `${label} preview`,
    dropOrClickToReplace: "Drop or click to replace",
    couldntLoadUrl: "The picture at this link does not open",
    dropImage: "Drop image",
    orBrowse: "or browse",
    formatHint: "PNG, JPG, WebP, AVIF or GIF · up to 15 MB",
    uploadingPercent: (percent: string) => `Uploading · ${percent}%`,
    urlPlaceholder: "Link to the picture — filled in after an upload",
    dismiss: "Dismiss",
    unsupportedType:
      "This format is not accepted. Upload a PNG, JPG, WebP, AVIF or GIF.",
    tooLarge: "The file is over 15 MB. Compress the image and upload it again.",
    urlAria: (label: string) => `${label}: link to the picture`,
  },
  showForm: {
    identityKicker: "Identity",
    identityTitle: "Title, page address and description",
    titleLabel: "Title",
    titlePlaceholder: "QUÉDATE CONMIGO",
    slugLabel: "Page address (slug)",
    slugHint: "matio.tv/shows/… — lowercase letters, digits, hyphens",
    slugPlaceholder: "quedate-conmigo",
    descriptionLabel: "Description",
    descriptionPlaceholder: "One or two sentences that sell the show.",
    genreLabel: "Genre",
    genreHint: "Comma-separated. Shown as tags on the catalog.",
    genrePlaceholder: "romance, thriller, drama",
    artworkKicker: "Artwork",
    artworkTitle: "Poster and wide cover",
    artworkHint:
      "Drop a file to upload — the preview shows the exact crop the site will render.",
    posterLabel: "Poster",
    posterHint:
      "Portrait 2:3 · 1024×1536. Catalog cards; the fallback background of the social-media picture when there is no wide cover.",
    heroLabel: "Wide cover",
    heroHint:
      "Wide ≈21:9 · 2560×1080, no baked title. The show page, the home banner, the social-media picture and the app. Keep subjects in the centre 60%.",
    visibilityKicker: "Visibility",
    visibilityTitle: "Status & placement",
    statusLabel: "Status",
    statusHint: "Drafts are hidden from the public catalog.",
    orientationLabel: "Video format",
    orientationHint:
      "Vertical switches to a TikTok-style player on phones. Desktop looks the same either way.",
    homepageRowsLabel: "Homepage rows",
    homepageRowsHint:
      "Which rows this show appears in on the home page. It can be in both, either, or neither (still reachable via its URL).",
    justReleasedLabel: "Just released",
    popularNowLabel: "Popular now",
    createShow: "Create show",
    saveChanges: "Save changes",
    slugChangeWarning: (oldSlug: string) =>
      `This show is published. Once saved, the old links to /shows/${oldSlug} and /watch/${oldSlug} stop opening: on YouTube and in ads, in the Links section, in emails already sent. There is no separate redirect from the old address.`,
    uploadInProgress:
      "The artwork is still uploading. Wait for it to finish, then save again.",
  },
  leaveGuard: {
    title: "Leave without saving?",
    message: "This page has unsaved changes. If you leave, they are lost.",
    stay: "Stay",
    leave: "Leave without saving",
  },
  // Copy for the typed AdminFormState error codes (createShow / updateShow /
  // createActor / updateActor in app/admin/actions.ts) — same pattern as
  // links.err*: an inline form error instead of the generic error page.
  formErrors: {
    titleRequired: "Title is required.",
    nameRequired: "Name is required.",
    slugRequired: "Enter the page address (slug).",
    slugInvalid:
      "The page address (slug) takes lowercase letters, numbers and hyphens only.",
    slugTaken: "That page address is already taken — pick another.",
    episodeNumberInvalid: "Episode number must be a whole number from 1.",
    episodeNumberTaken:
      "That number is already used in this season — pick another.",
    introMarkersInvalid:
      "Skip intro: a time in seconds or m:ss, both fields or neither; End after Start and before the end of the video.",
    seasonNumberInvalid: "Season number must be a whole number from 1.",
    seasonNumberTaken: "That season number already exists — pick another.",
    episodeIsChoiceTarget:
      "Not deleted: this episode is the target of another episode's fork or transition. Remove it from the options there first.",
    unknown: "Couldn’t save. Try again.",
    notSaved: "Not saved",
    forkWindowOutOfRange:
      "The fork timer must be a whole number from 3 to 30 seconds.",
    branchParentInvalid:
      "A branch's parent must be another episode of this show.",
    tooManyChoices: "A fork has at most three options.",
    choiceTargetRequired: "Every option needs an episode to lead to.",
    choiceTargetInvalid:
      "An option must lead to another episode of this show.",
    choiceTargetNotReady:
      "An option leads to an episode that isn't ready — its video hasn't finished processing.",
    duplicateChoiceTarget: "Two options lead to the same episode.",
    forkNeedsTwoChoices:
      "A fork with a question needs at least two options. Clear the question to keep a silent transition.",
    forkPromptRequired: "Set the question in both languages — EN and ES.",
    choiceLabelRequired:
      "Fill in every option's label in both languages — EN and ES.",
    choiceTargetNotBranch:
      "Fork options can only lead to branches of this episode: the target must have “Branch of episode → this episode”.",
    publishForkIncomplete:
      "Publishing blocked: an episode has a fork question but fewer than two options.",
    publishBranchNotReady:
      "Publishing blocked: a branch or transition target isn't ready yet.",
    publishChoiceTargetNotBranch:
      "Publishing blocked: a fork option leads to an episode that is no longer a branch of its parent.",
    publishBranchCycle:
      "Publishing blocked: the transitions between episodes form a cycle.",
    // The show form says this instead of the generic slugTaken: the address
    // may be held by a DELETED show that no list shows (#512).
    showSlugTaken:
      "This page address is already taken by another show — possibly a deleted one. Pick another.",
  },
  statusSelect: {
    draft: "Draft",
    published: "Published",
  },
  orientationSelect: {
    horizontal: "Horizontal (16:9)",
    vertical: "Vertical (9:16)",
  },
  accessSelect: {
    free: "Free",
    member: "Members",
    subscriber: "Subscribers",
    whoCanWatch: "Who can watch",
    whoCanWatchHint:
      "Free — anyone, no account. Members — any signed-in user. Subscribers — paid members only.",
    rowAria: (number: number) => `Who can watch episode ${number}`,
    saved: "Saved",
    notSaved: "Not saved — access is unchanged. Try again.",
  },
  timeSeriesChart: {
    metricTrials: "Trials",
    metricFree: "Free tier",
    // Same kind='episodes' metric relabeled for free mode — there it is
    // simply “sessions”; “free tier” and “previews” carry no meaning.
    metricSessions: "Sessions",
    metricSignups: "Signups",
    metricConversions: "Conversions",
    metricNewSubs: "New subs",
    total: (n: number | string) => `${n} total`,
    noData: "No data in this range.",
    peak: (n: number | string) => `peak ${n}`,
    chartAria: (
      metric: string,
      from: string,
      to: string,
      total: string,
      peak: string,
    ) => `${metric} from ${from} to ${to}: total ${total}, peak ${peak}`,
  },
  uploadWidget: {
    invalidVideoFile:
      "That is not a video file. MP4, MOV, MKV, WebM and other video formats work.",
    failedToStartUpload: "The upload could not be started. Try again.",
    uploadFailed: "Upload failed",
    uploadFinishedButMarkFailed:
      "The file is uploaded, but it could not be attached to the episode.",
    dropVideoPrefix: "Drop a video here, or ",
    browse: "browse",
    acceptedFormatsHint:
      "MP4, MOV, or any video file · uploaded straight to Mux",
    uploadedBadge: "Uploaded",
    remove: "Remove",
    preparingUpload: "Preparing upload…",
    uploadingProgress: (percent: string) => `Uploading · ${percent}%`,
    startUpload: "Start upload",
    dismiss: "Dismiss",
    retryingChunk: (attemptsLeft: number) =>
      `Connection dropped — retrying (${attemptsLeft} attempts left)`,
    uploadFailedHint:
      "The file did not upload completely. Press “Try again” to start over. If it keeps dropping, a wired connection helps — or a smaller file: re-encode to 1080p, the site quality won't suffer.",
    tryAgain: "Try again",
    technicalDetails: "Technical details",
    transcodingWait:
      "Video uploaded ✓ Mux is processing it — usually a few minutes. Safe to close this page: the episode will appear on its own.",
    transcodingDone: "Done — the video is processed and attached to the episode.",
    processingBanner:
      "The video is already uploaded and processing on Mux — this is not an error. It usually takes a few minutes; the page will update itself.",
    erroredBanner:
      "Mux could not process the uploaded video. Try re-encoding the file (MP4, H.264) and uploading again.",
    muxUnavailable:
      "The upload could not be started: the video host, Mux, did not accept the request. Try again in a minute.",
    markFailedHint:
      "The whole file is already in Mux. Press “Try again” — only the last step is repeated, there is no need to upload again.",
    replaceLiveWarning:
      "The current video stays live while the new one processes; the episode switches on its own.",
    replaceReadyWarning:
      "The current video stays with the episode while the new one processes; the episode switches on its own.",
    replaceVideo: "Replace video",
    replacementInProgress:
      "A new version is still processing. Wait for it or discard it.",
    startFailed: "Could not start the upload. Try again.",
    replacementLive: "The new version is live.",
    replacementSuperseded: "A newer upload replaced this one.",
    replacementDiscarded: "The new version was discarded.",
    notConfirmed:
      "Mux has not confirmed the result — check again later or discard.",
    durationChanged: (from: string, to: string) =>
      `Duration changed: ${from} → ${to} — check the intro marks and the fork.`,
    checkWithMux: "Check with Mux",
    checking: "Checking…",
    checkStillProcessing: "Mux is still processing the new version.",
    checkStillUploading: "Mux is still waiting for the new version's file.",
    checkUnavailable: "Could not reach Mux. Try again in a minute.",
    discardNewVersion: "Discard new version",
    discardTitle: "Discard the new version?",
    discardConfirm:
      "The new version being processed is dropped; the current video stays live. The file in Mux is not deleted.",
    dismissNewVersion: "Dismiss",
    dismissTitle: "Dismiss the error?",
    dismissConfirm:
      "The new version's error message goes away; the current video stays live. The file in Mux is not deleted.",
    discarding: "Discarding…",
    discardStale:
      "The episode changed meanwhile — the page has been refreshed, check again.",
    discardFailed: "Could not discard the new version. Try again.",
  },
  adminUi: {
    dangerZone: "Danger zone",
    noVideo: "No video",
    ready: "Ready",
    error: "Error",
    processing: "Processing",
    breadcrumbs: "Breadcrumb",
    loading: "Loading…",
    qualityLabel: "Live quality",
    qualityUnknown: "not recorded",
    qualityUnknownHint: "videos uploaded before 4K support are at most 1080p",
    replacementUploading: "New version upload started",
    replacementProcessing: "New version processing",
    replacementProcessingLine:
      "Viewers keep the current version; the episode switches on its own once the new one is ready.",
    replacementFailed: "New version failed",
    replacementFailedLine:
      "Mux could not process the new file. The previous version is still live.",
  },
  rowFilter: {
    count: (shown: number, total: number) => `${shown} of ${total} match`,
  },
  links: {
    eyebrow: "Marketing",
    heading: "Tracked links",
    sub: "UTM-tagged links for social posts: the dashboard shows where viewers came from and how deep they watch.",
    formKicker: "New link",
    formTitle: "Generate a link",
    nameLabel: "Name",
    namePlaceholder: "July IG reel",
    nameHint: "Admin-only label — it never appears in the link itself.",
    targetLabel: "Target",
    targetHome: "Home page",
    targetWatch: (title: string) => `Player — ${title}`,
    targetShow: (title: string) => `Show page — ${title}`,
    targetCustom: "Custom path…",
    customPathLabel: "Path",
    customPathPlaceholder: "/watch/my-show",
    customPathHint:
      "Starts with “/”, no ?, # or domain — the tags are appended automatically.",
    sourceLabel: "Source · utm_source",
    sourceCustom: "Other…",
    sourceCustomPlaceholder: "pinterest",
    mediumLabel: "Medium · utm_medium",
    mediumHint: "“social” for organic posts, “paid” for ads.",
    campaignLabel: "Campaign · utm_campaign",
    campaignPlaceholder: "ig-reel-0715",
    campaignHint:
      "A unique name per post or placement — that’s what makes each one measurable.",
    aliasNote:
      "Values are canonicalized automatically: lowercase, [a-z0-9_-] only; instagram → ig, facebook and meta → fb.",
    previewLabel: "Your link will be",
    // Interpolated into copyAria as the link name for the preview's copy button.
    previewCopyName: "preview",
    submit: "Create link",
    submitPending: "Creating…",
    createdOk: "Link created — copy it from the table below.",
    errNameRequired: "Name is required.",
    errTargetInvalid:
      "The path must start with “/” and contain no ?, # or domain.",
    errUtmRequired:
      "Source, medium and campaign are required — and must survive normalization.",
    errDuplicate:
      "An active link with this source · medium · campaign combination already exists — pick a different campaign name.",
    errShowNotFound: "Show not found.",
    errUnknown: "Couldn’t create the link. Try again.",
    tableKicker: "Links",
    tableTitle: "All links",
    tableHint:
      "Sessions are first-touch: browsers whose first tagged visit carried this link’s tags.",
    colName: "Name",
    colTarget: "Target",
    colSessions30: "Sessions · 30d",
    colPlayed: "Played",
    colSignups: "Signups",
    colAllTime: "All time",
    colCreated: "Created",
    copy: "Copy",
    copied: "Copied",
    copyAria: (name: string) => `Copy link “${name}”`,
    archive: "Archive",
    archiveConfirm: (name: string) =>
      `Archive “${name}”? Sessions matched to its tags stay in analytics; the tag combination becomes reusable.`,
    empty: "No links yet — create the first one above.",
    consentNote:
      "Tags persist only after cookie consent (in every country since 2026-10-19), so some clicks land in “(direct)”.",
    copyFailed: "Couldn’t copy — select the link in the field and copy it by hand.",
    copyManualLabel: (name: string) => `Link “${name}” — select and copy`,
    targetGroupPublished: "Published shows",
    targetGroupUnpublished: "Not published — the link won’t open yet",
    targetUnpublishedWarning:
      "This show isn’t published yet: the link won’t open until it is. You can still create it ahead of time.",
    healthUnpublished: "not published",
    healthMissing: "address not found",
    healthHint:
      "A mark next to the target means the link won’t open right now. “Not published” — the show exists but isn’t published; “address not found” — no show has this address any more: the show’s address was changed or the show was deleted.",
    archivePending: "Archiving…",
  },
  reminders: {
    kicker: "Email",
    title: "Episode reminders",
    pendingBadge: (n: number) =>
      `${n} ${n === 1 ? "address waiting" : "addresses waiting"}`,
    description:
      "Viewers who left their email after the finale. Pick the episode that just dropped — each gets an email linking straight to it.",
    episodeOption: (s: number, e: number, title: string | null) =>
      `S${s} · E${e}${title ? ` — ${title}` : ""}`,
    confirmSend: (p: { count: number; episode: string; show: string }) =>
      `The email about the new episode of "${p.show}" (${p.episode}) goes to ${p.count} ${p.count === 1 ? "address" : "addresses"}.\n\nThis cannot be undone: the emails go out at once, and these addresses stop waiting for one.`,
    sendCta: "Send the emails",
    sendPending: "Sending…",
    sentOk: (n: number) => `Sent ${n} ${n === 1 ? "email" : "emails"}.`,
    noPending:
      "Nobody is waiting for an email yet. The capture form shows after a show's final episode.",
    sentSoFar: (n: number) => `Addresses already notified: ${n}`,
    notConfigured:
      "Resend isn't connected — set RESEND_API_KEY to send email. Addresses keep being collected meanwhile.",
    publishFirst:
      "Publish the show first — the email links to the public watch page.",
    noEpisodes: "No ready episodes to announce.",
    errorEpisodeInvalid: "Episode not found or not ready.",
    errorNoPending: "No addresses waiting for an email.",
    errorSendFailed:
      "Resend returned an error — some emails may not have gone out. Check the Resend dashboard and try again.",
    errorUnknown: "Something went wrong. Try again.",
    episodeLabel: "Episode the email is about",
    summary: (p: { count: number; episode: string }) =>
      `${p.count} ${p.count === 1 ? "address gets" : "addresses get"} an email about ${p.episode}.`,
    capNote: (cap: number, left: number) =>
      `One send delivers at most ${cap} emails. ${left} more ${left === 1 ? "address stays" : "addresses stay"} waiting — send again afterwards.`,
    confirmTitle: "Send the emails?",
    confirmCta: "Send",
    rejected: (n: number) =>
      `${n} ${n === 1 ? "address was" : "addresses were"} rejected by the mail service: no email went to them, and they will not be retried.`,
    allSent: "Every address that was waiting has been handled.",
  },
  ideasList: {
    eyebrow: "Fans",
    title: "Story ideas",
    sub: "Ideas sent through the public /ideas page. No editing: delete is for spam and for a fan's request.",
    countLine: (shown: number, total: number) =>
      shown < total
        ? `showing the latest ${shown} of ${total}`
        : `${total} total`,
    empty: "No ideas yet. The form lives on /ideas.",
    colReceived: "Received",
    colSource: "Source · campaign",
    continuation: "Continuation",
    newSeries: "New series",
    showGone: "show deleted",
    yes: "yes",
    no: "no",
    delete: "Delete",
    deleteConfirm: (title: string) =>
      `Delete the idea “${title}”? The story text and the author’s name and email will be erased. This cannot be undone.`,
    retentionNote:
      "Every idea is deleted automatically 24 months after it was sent. “Source · campaign” is first-touch; empty when the fan had no marketing consent.",
    colPitch: "Idea",
    colAuthor: "Author",
    searchLabel: "Search ideas",
    searchPlaceholder: "Title, logline, author or email",
    searchEmpty:
      "Nothing matches among the ideas shown. The search doesn’t look inside the story text.",
    deleteFailed: "Couldn’t delete the idea. Try again.",
  },
  ideaDetail: {
    back: "Ideas",
    kickerContinuation: "Series continuation",
    kickerNewSeries: "New series",
    untitled: "Untitled",
    received: (date: string) => `received ${date}`,
    pitchKicker: "Pitch",
    pitchTitle: "Series, title and logline",
    seriesLabel: "Series",
    workingTitleLabel: "Working title",
    loglineLabel: "Logline",
    storyKicker: "Story",
    storyTitle: "The idea",
    storyHint:
      "Shown as plain text: links are not clickable and no markup runs.",
    authorKicker: "Author",
    authorTitle: "Credit and contact",
    nameLabel: "Name or pen name",
    emailLabel: "Email",
    localeLabel: "Site language",
    marketingLabel: "Emails about new episodes",
    termsLabel: "Terms version",
    idLabel: "Id",
    attributionKicker: "Attribution",
    attributionTitle: "Where the author came from",
    attributionHint: "Empty when the fan had no marketing consent.",
    firstTouch: "First touch",
    lastTouch: "Last touch",
    deleteDescription:
      "Deleting erases the idea completely. For spam, and for a fan's request (an email to maksym@matio.tv) — then record the id in the requests log. This cannot be undone.",
    deleteConfirm: (title: string) =>
      `Delete the idea “${title}”? The story text and the author’s name and email will be erased. This cannot be undone.`,
    deleteThisIdea: "Delete idea",
    deleteFailed: "Couldn’t delete the idea. Try again.",
    pagerLabel: "Neighbouring ideas",
    newer: "Newer",
    older: "Older",
  },
  careersList: {
    eyebrow: "Hiring",
    title: "Job applications",
    sub: "Applications sent through the public /careers page. No editing: delete is for spam and for a candidate's request.",
    countLine: (shown: number, total: number) =>
      shown < total
        ? `showing the latest ${shown} of ${total}`
        : `${total} total`,
    filterAria: "Filter by role",
    filterAll: "All",
    empty: "No applications yet. The form lives on /careers.",
    emptyFiltered: "No applications for this role yet.",
    colReceived: "Received",
    colName: "Name",
    colPosition: "Role",
    colEmail: "Email",
    retentionNote:
      `Every application is deleted automatically ${JOB_APPLICATION_RETENTION_MONTHS} months after it was sent.`,
    searchLabel: "Search applications",
    searchPlaceholder: "Name, city or email",
    searchEmpty: "Nothing matches among the applications shown.",
  },
  careerDetail: {
    back: "Applications",
    received: (date: string) => `received ${date}`,
    candidateKicker: "Candidate",
    candidateTitle: "Contact",
    nameLabel: "Name",
    emailLabel: "Email",
    locationLabel: "Based in",
    positionLabel: "Role",
    workKicker: "Work",
    workTitle: "Links and profiles",
    workHint:
      "Only http(s) links are clickable; an @handle is shown as text. Links open in a new tab with no referrer.",
    linkedinLabel: "LinkedIn",
    portfolioLabel: "Portfolio / work",
    socialsLabel: "Social profiles",
    none: "—",
    messageKicker: "About",
    messageTitle: "In the candidate's words",
    messageHint:
      "Shown as plain text: links are not clickable and no markup runs.",
    idLabel: "Id",
    deleteDescription:
      "Deleting erases the application completely. For spam, and for a candidate's request (an email to maksym@matio.tv) — then record the id in the requests log. This cannot be undone.",
    deleteConfirm: (name: string, role: string) =>
      `Delete the application: ${name}, ${role}? The candidate’s contacts, links and text will be erased. This cannot be undone.`,
    deleteThis: "Delete application",
    delete: "Delete",
    deleteFailed: "Couldn't delete the application. Try again.",
    pagerLabel: "Neighbouring applications",
    newer: "Newer",
    older: "Older",
  },
};

export const ADMIN_DICTS = { ru, en } as const;

export function adminDictFor(locale: AdminLocale): AdminDict {
  return locale === "en" ? en : ru;
}
