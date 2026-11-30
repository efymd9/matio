# Runbook: мобильные сборки (EAS) и TestFlight

Живой документ: сменился аккаунт, команда Apple, профиль сборки или порядок
подачи — обновить здесь тем же PR.

## Аккаунты (решение владельца 15.09.2026, #99)

| Что | Значение | Примечание |
|---|---|---|
| Apple Developer Program | Team **`MTFRZQ8SRX`**, тип **Individual** (Personal Team, оплачен) | тот же, что у Focu (репо agentapp); продавец в App Store — физлицо. Перенос на Organization-аккаунт DEEP ORDINARY LTD (D-U-N-S, проверка Apple 1–2 нед.) — App Transfer в App Store Connect перед публичной подачей, строка в `docs/registry.md` |
| Expo / EAS | организация **`matvei-dev`**, проект **`@matvei-dev/matio`**, id `755ce20c-6975-4c09-99f4-082d1386dacf` | https://expo.dev/accounts/matvei-dev/projects/matio ; логин на машине владельца (`eas whoami`) |
| iOS App ID | `tv.matio.app` | зарегистрирован 15.09.2026; запись в App Store Connect: **ASC App ID `6812321366`** (в `eas.json → submit.production.ios.ascAppId` — без него `--auto-submit`/`eas submit` в `--non-interactive` отказывают) |
| Android / Google Play | `tv.matio.app` | Play Console — **Organization-аккаунт DEEP ORDINARY LTD** (D-U-N-S 235051640), заведён владельцем 30.11.2026 (#495). Organization не подпадает под правило «12 тестеров × 14 дней» для личных аккаунтов. Keystore EAS — ключ **загрузки** (ключ подписи держит Google, Play App Signing); бэкап обязателен — раздел «Android» ниже |

## Профили (`mobile/eas.json`)

- Профиля `development` нет (#307): ему нужен `expo-dev-client` — новая зависимость, не установлена. Отладочная сборка — локально, `cd mobile && npx expo run:ios` на симуляторе (API по умолчанию `http://localhost:3100` в `__DEV__`, `mobile/src/api/client.ts`); на телефоне — `npx expo run:ios --device` с `EXPO_PUBLIC_API_BASE_URL=http://<LAN-IP Mac>:3100` (localhost Mac'а телефону недоступен). Строка в `docs/registry.md`.
- `preview` — internal/ad-hoc сборка релизного бандла, API по умолчанию `https://matio.tv` (`mobile/src/api/client.ts`; стенд за Basic Auth приложению недоступен). На Android — `.apk` (`android.buildType: "apk"`, #503): ставится на телефон по ссылке EAS, без Play Console.
- `production` — store-дистрибуция, `autoIncrement` номера сборки. `appVersionSource: remote` ведёт на сервере EAS **только номер сборки** (`buildNumber` / `versionCode`); версия для стора — `expo.version` в `app.json`, и её **поднимают руками** перед любой сборкой, которая должна стать новой версией в App Store (#307). Иначе после одобрения 1.0.0 каждая следующая загрузка отклоняется: «train version 1.0.0 is closed». С #483 версия **1.0.0** — первая подача в App Store (все сборки TestFlight до (16) были 0.1.0). release-please её не трогает (строка в `docs/registry.md`).

## Первая сборка → TestFlight (владелец, интерактивно)

```
cd mobile
npx eas-cli@latest build --platform ios --profile production --auto-submit
```

(`@latest` обязателен: глобальный `eas-cli` на машине владельца — 19.x, а `eas.json` требует ≥ 24.) Запускать в обычном терминале, НЕ через `! …` основной сессии — там нет TTY, и EAS не может спросить логин Apple («Credentials are not set up. Run this command again in interactive mode»). После первого раза сертификат живёт на сервере EAS, и следующие сборки идут с `--non-interactive` откуда угодно.

Что спросит и что отвечать: логин Apple ID (пароль + код 2FA — вводит только
владелец), «Register bundle identifier tv.matio.app?» → yes, «Generate a new
Apple Distribution Certificate / Provisioning Profile?» → yes (EAS хранит их у
себя), при submit — «Create the app in App Store Connect?» → yes. Сборка
~15–25 мин; после обработки Apple (~10 мин) она появляется в App Store Connect
→ TestFlight → Internal Testing: добавить себя тестером и поставить через
приложение TestFlight на телефоне.

## Следующие сборки

Одна команда из основной сессии (сертификат и `ascAppId` уже есть):

```
cd mobile && npm ci && EAS_BUILD_NO_EXPO_GO_WARNING=true npx eas-cli@latest build -p ios --profile production --auto-submit --non-interactive
```

Если `--auto-submit` не запланировался (сборка ушла, submit отказал) — после `FINISHED`:
`npx eas-cli@latest submit -p ios --id <buildId> --profile production --non-interactive`.
Статус сборки: `npx eas-cli@latest build:view <buildId> --json`; лог из `logFiles` отдаётся в brotli — `curl -s <url> | brotli -dc`.

История: 15.09.2026 — сборки 1–2 упали (TTY; лок/TypeScript), сборка 3 (0.1.0 (3), `cc0ade74`) ушла в TestFlight.

## Новая capability = новый provisioning profile = одна интерактивная сборка

Capability в entitlements (Sign in with Apple с #277, позже Push — #98) меняет
App ID, и прежний профиль к сборке не подходит: `--non-interactive` падает на
credentials. Порядок: владелец включает capability у App ID `tv.matio.app`
(developer.apple.com → Identifiers → Sign In with Apple → Save), затем —
команда «Первая сборка» выше в обычном терминале, на вопросы о capabilities и
перевыпуске профиля — «yes». Следующие сборки снова идут `--non-interactive`.
Если две capability приходят в одну неделю — одна интерактивная сборка на обе.

**Вход через Google (#277) — переменные EAS до сборки.** Кнопка Google
попадает в бинарник только с обоими id клиентов в окружении `production`
(`mobile/app.config.ts` кладёт их в `extra` и выводит URL-схему). Id —
полностью, с хвостом `.apps.googleusercontent.com`, как его показывает
консоль Google: без хвоста схема не выводится, и кнопки Google в сборке не
будет (иначе SDK Google уронил бы приложение на нажатии):

```
cd mobile
npx eas-cli@latest env:set --environment production --name EXPO_PUBLIC_CLERK_GOOGLE_WEB_CLIENT_ID --value "<Web client id из Clerk → SSO → Google>" --visibility plaintext --scope project --non-interactive
npx eas-cli@latest env:set --environment production --name EXPO_PUBLIC_CLERK_GOOGLE_IOS_CLIENT_ID --value "<iOS client id для tv.matio.app>" --visibility plaintext --scope project --non-interactive
npx eas-cli@latest env:list --environment production   # проверка
```

Id клиентов публичны (они в любом бинарнике), но в репо их нет — только EAS
env. Сами кнопки включает серверный рубильник `APP_SOCIAL_SIGNIN` в Vercel
(`docs/services.md` → Clerk), сборка для этого не нужна. Частичного
включения нет: TestFlight-сборки тоже читают прод. Поэтому матрица на
устройстве идёт так — рубильник на проде, пока есть только TestFlight-сборки;
что-то не так — снять его и передеплоить. Матрица должна пройти до первой
публичной версии в App Store, а `apple` при живой публичной сборке — только
когда ключ Apple для отзыва гранта (`APPLE_*`, #407, `docs/services.md`) лежит
в env Vercel и одно удаление Apple-аккаунта из TestFlight дало в логе
`apple: {status: "revoked"}` (`docs/registry.md`). `apple` в рубильнике —
даже для TestFlight — только с ключом `APPLE_*` в Vercel: без него лист Apple
при удалении показывается зря, код отбрасывается. И не раньше мержа PR с
текстом `/privacy`.

  Не запускать одновременно с тяжёлой сборкой веба на этой машине (сборка идёт
  в облаке EAS, но `prebuild` и загрузка проекта — локально).
- `ios/` и `android/` в репо не коммитятся (CNG): EAS делает `expo prebuild`
  сам из `app.json`; локальные папки после `expo run:*` игнорируются gitignore
  и в облако не уходят.
- **Свои нативные модули — в `mobile/modules/` (с #451: `route-picker`, кнопка
  AirPlay).** Это локальные Expo-модули, не npm-пакеты: строки в
  `package.json` и в локе нет, `expo-modules-autolinking` находит их в
  `modules/` сам (папка по умолчанию). Отдельного шага для EAS нет — prebuild
  и CocoaPods он делает сам, модуль собирается вместе с приложением. Проверка
  без Xcode, что автолинковка его видит: `cd mobile && node
  node_modules/expo-modules-autolinking/bin/expo-modules-autolinking.js
  resolve --platform apple --json` — в `modules` должен быть под
  `MatioRoutePicker`. Локальная сборка после нового или изменённого файла в
  `modules/*/ios` — сначала `expo prebuild --clean`. Swift модуля собирается
  только на сборке: ошибка в нём роняет `eas build` на шаге Xcode, а не тесты.
- Внешние тестеры TestFlight и подача в App Store — после App Transfer на
  аккаунт компании (или осознанно с продавцом-физлицом).

## Android → Google Play (#495, #503)

**1. Первая сборка — владелец, в обычном терминале** (EAS один раз спросит,
создать ли keystore — «yes»; в `--non-interactive` новый keystore не создаётся):

```
cd mobile && npm ci && npx eas-cli@latest build --platform android --profile preview
```

`preview` даёт `.apk`: ссылка/QR из EAS → поставить на телефон (разрешить
установку из браузера). Это проверка на устройстве до Play — список в #495,
раздел «Устройство».

**2. В тот же день — бэкап keystore:** `npx eas-cli@latest credentials -p android`
→ production → Keystore → Download → файл и пароли в менеджер паролей
владельца. Ключ подписи приложения у Google (Play App Signing, обязателен для
новых приложений), keystore EAS — ключ загрузки: потерянный сбрасывается
только через поддержку Google, и пока сброс идёт, обновления стоят.

**3. Сборка для Play:**

```
cd mobile && npm ci && npx eas-cli@latest build -p android --profile production --non-interactive
```

`production` даёт `.aab`; `versionCode` ведёт сервер EAS (`appVersionSource:
remote`, `autoIncrement`). Версия — та же `expo.version`, что у iOS.

**4. Первая загрузка — вручную:** Play Console → Test and release → Testing →
Internal testing → Create new release → загрузить `.aab` (ссылка в
`build:view`). API Google не принимает загрузку, пока у приложения нет ни
одной сборки. В App bundle explorer проверить target API 36 и отсутствие
предупреждения про 16 KB page size.

**5. Дальше — `eas submit`.** Владелец: Google Cloud → IAM → Service accounts →
создать, ключ JSON → Play Console → Users and permissions → пригласить email
сервисного аккаунта с правом выпуска релизов. Файл ключа кладётся в
`mobile/google-play-service-account.json` (путь в `eas.json`, файл в
`.gitignore` — в репо не попадает), затем:

```
cd mobile && npx eas-cli@latest submit -p android --profile production --latest --non-interactive
```

Трек — `internal` (`eas.json → submit.production.android.track`). В
Production — кнопкой в Play Console после проверки на телефоне из Internal
testing.

**Вход рецензента Google** — тот же Test mode прод-Clerk, что для Apple
(#486), и только на время ревью; Google проверяет и каждое обновление.

## Грабли

- **Лок мобильного обязан быть согласован для ЛЮБОГО npm, не только для локального.** Сборка 15.09 (build 2) упала в `Install dependencies`: `npm ci` на билдере EAS сказал «Missing: typescript@5.9.3 from lock file» — `typescript ~7` в `mobile/package.json` не удовлетворял peer `^5` у `@solana/codecs-*` (транзитивно из `@clerk/clerk-js`), и npm билдера хотел вложенную 5.9.3, которой в локе нет; локальный npm 11 это прощает. TypeScript мобильного держим на `~5.9` (штатный для Expo SDK 57). Проверка перед сборкой и при любом Dependabot-PR в `mobile/`: `cd mobile && npm ci && npm ls typescript` — ноль строк `invalid`.

- **Privacy manifest ведётся руками** — `ios.privacyManifests` в `app.json` (#483). Предкомпилированные модули Expo (ExpoFileSystem, ExpoImage с фреймворками SDWebImage, ExpoFont, ExpoModulesCore) приходят без `PrivacyInfo.xcprivacy` внутри фреймворка, а агрегация React Native на `pod install` читает только ресурсные бандлы подов — без списка в `app.json` в манифесте приложения не было DiskSpace, хотя ExpoFileSystem его вызывает (App Store отвечает на такую загрузку ITMS-91053). На любом PR, который добавляет или поднимает нативный модуль, — сверка во временной копии (не в репо: `ios/` не коммитим): `rsync -a --exclude node_modules mobile/ <tmp>/mobile/`, симлинк `node_modules`, `CI=1 npx expo prebuild --platform ios --clean --no-install`, `cd ios && LANG=en_US.UTF-8 pod install`, затем `plutil -p ios/Matio/PrivacyInfo.xcprivacy` — категорий и причин там должно быть ровно столько, сколько в `app.json`; лишнее — внести в `app.json` (причины берём из `PrivacyInfo.xcprivacy` самого модуля). Модуль без манифеста проверяется по символам бинарника: `nm -u <framework binary>` (`_NSFileSystemFreeSize`, `_NSURLVolume*CapacityKey`, `_stat`, `_mach_absolute_time`, `_OBJC_CLASS_$_NSUserDefaults`…).

- `ios.infoPlist.ITSAppUsesNonExemptEncryption: false` стоит в `app.json` нарочно: без него App Store Connect требует ручной ответ про экспорт шифрования перед КАЖДЫМ тестом сборки (приложение использует только HTTPS — исключение по правилам Apple).

- **Иконка iOS — без альфа-канала**, иначе App Store отклоняет загрузку. `mobile/assets/images/icon.png` (1024, #307) сделана из веба: `sips -z 1024 1024 public/icon-512.png` (это `app/icon.png`, залитая чёрным, — пиксель в пиксель; холст `sips -j` всегда пишет альфу, поэтому из самого `app/icon.png` непрозрачный PNG без потерь не получить). Проверка после любой замены: `sips -g hasAlpha mobile/assets/images/icon.png` → `no`. Слои Android и заставка — прозрачная M, вырезанная из того же `app/icon.png` скриптом `sips -j` (текст в PR #307). Родной мастер 1024 от дизайнера — строка в `docs/registry.md`.

- Первая сборка требует живой сессии Apple ID; агенту её не отдавать —
  пароль и 2FA вводит владелец через `! …` в основной сессии.
- `--auto-submit` на первой сборке создаёт запись приложения в App Store
  Connect; название «Matio» должно быть свободно в сторе — если занято, EAS
  спросит другое, тогда `ascAppId` в `eas.json → submit.production`.
- **`EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` в облачную сборку сам не попадает.**
  Локально ключ лежит в `mobile/.env.local` — gitignored, и EAS его не
  загружает; `eas.json → env` у профиля `production` пуст, а переменных
  окружения EAS (`eas env:list --environment production`) не было ни одной.
  Так собралась 0.1.0 (4): в её Hermes-бандле ключа нет (`unzip` IPA →
  `strings main.jsbundle | grep -o 'pk_live_[A-Za-z0-9=]*'` даёт только
  8-символьный литерал из кода библиотеки, а не 28-символьный ключ), Clerk в
  приложении не смонтирован, и таб Account падал (#247 — сама падучесть
  исправлена, без ключа таб теперь говорит «Sign-in unavailable», но войти в
  такой сборке нельзя). Перед сборкой в TestFlight ключ должен быть в EAS:
  `npx eas-cli@latest env:create --environment production --name
  EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY --value pk_live_… --visibility plaintext`
  (значение — из `mobile/.env.local`; ключ публичный, он же лежит в HTML
  каждой страницы сайта), проверка — `eas env:list --environment production`.
  Секретов у приложения по-прежнему нет — только этот публичный ключ; в
  `.env` мобильного (коммитимый) ничего не класть. (`--visibility` принимает
  `plaintext` / `sensitive` / `secret` — `plain` eas-cli 24.8 отвергает.)
- **Sentry в приложении (#317) включается так же — переменной EAS, не кодом.**
  `EXPO_PUBLIC_SENTRY_DSN` в окружении `production` (команда —
  `docs/services.md` → Sentry → The app); без неё сборка просто не
  отчитывается. `eas.json` задаёт обоим профилям
  `SENTRY_DISABLE_AUTO_UPLOAD=true` — **не убирать**: плагин
  `@sentry/react-native/expo` встраивает в сборку фазы загрузки карт/dSYM, и
  без токена они роняют `eas build`. Нативный модуль Sentry — ещё одна
  причина, по которой смена `app.json` требует `expo prebuild --clean` перед
  локальной dev-сборкой.
- **Сборка, которой нужен новый роут `/v1`, ждёт релиза, который этот роут подаёт.** Приложение ходит в прод (`https://matio.tv`), а прод — это последний Release, не `main`: слитый в `main` роут до «релизь» отвечает 405/404 (так было с `GET /api/v1/progress`, #303). Порядок: релиз → `curl` нового роута на matio.tv → только потом `eas build`.
