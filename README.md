# JarvisApp — Модульный API-ассистент

Персональный AI-ассистент на TypeScript / Node.js с мультипровайдерным LLM-слоем (**Gemini / OpenAI / Anthropic / AI Gateway**), коннекторами **Google Workspace** (**Gmail, Google Drive, Google Calendar**), долговременной памятью, универсальным REST-коннектором и каналами **Telegram** (текст + голосовые) и **WhatsApp** (**Meta Cloud API**, **Evolution API**, **WAHA**).

---

## Архитектура

```text
Telegram (текст + голос) ──┐
WhatsApp (Meta/Evo/WAHA) ──┼──► Hono HTTP / Webhook API ──► JarvisAgent (AI SDK 7 ToolLoopAgent)
Свой клиент (REST API)   ──┘                                      │
                                                                  ├──► Multi-Provider LLM (Gemini / OpenAI / Claude / Gateway)
                                                                  ├──► SQLite (история чатов, память, шифрованные OAuth-токены)
                                                                  └──► ConnectorRegistry
                                                                         ├── Gmail (поиск, чтение, черновики, отправка)
                                                                         ├── Google Drive (поиск, чтение Docs/Sheets, создание)
                                                                         ├── Google Calendar (список, создание, правка, удаление)
                                                                         ├── Long-Term Memory (запомнить / найти / забыть)
                                                                         └── Custom REST APIs (любые внешние API по конфигу)
```

---

## 1. Быстрый старт

Требуется **Node.js >= 22.5** (используется встроенный `node:sqlite`, без компиляции нативных модулей).

```bash
# 1. Скопировать пример переменных окружения
cp .env.example .env

# 2. Заполнить в .env хотя бы один LLM API ключ (например, GOOGLE_GENERATIVE_AI_API_KEY)
#    и при желании TELEGRAM_BOT_TOKEN

# 3. Запустить в режиме разработки
npm run dev
```

Проверка здоровья сервера:
```bash
curl http://localhost:3000/health
```

---

## 2. Выбор AI-модели (LLM Brain)

Меняется двумя строками в `.env` без изменения кода:

| Провайдер | `LLM_PROVIDER` | Примеры `LLM_MODEL` | Переменная ключа |
|---|---|---|---|
| Google Gemini | `google` | `gemini-2.5-flash`, `gemini-2.5-pro` | `GOOGLE_GENERATIVE_AI_API_KEY` |
| OpenAI | `openai` | `gpt-4.1-mini`, `gpt-4.1` | `OPENAI_API_KEY` |
| Anthropic Claude | `anthropic` | `claude-sonnet-4-5`, `claude-haiku-4-5` | `ANTHROPIC_API_KEY` |
| Vercel AI Gateway | `gateway` | `google/gemini-2.5-flash`, `anthropic/claude-sonnet-4-5` | `AI_GATEWAY_API_KEY` |

> **Голосовые сообщения:** при `LLM_PROVIDER=google` (Gemini) голосовые из Telegram/WhatsApp обрабатываются нативно без доп. ключей. Для OpenAI/Claude достаточно дополнительно указать `OPENAI_API_KEY` — включится автоматическая транскрибация через Whisper.

---

## 3. Подключение Google Workspace (Gmail, Drive, Calendar)

1. Откройте [Google Cloud Console](https://console.cloud.google.com/) и создайте проект.
2. Включите три API в **APIs & Services → Library**:
   - **Gmail API**
   - **Google Drive API**
   - **Google Calendar API**
3. Настройте **OAuth consent screen** (добавьте свой Google-аккаунт в *Test users*, если приложение в статусе Testing).
4. В **Credentials → Create Credentials → OAuth client ID** выберите тип **Web application** и добавьте **Authorized redirect URI**:
   ```text
   http://localhost:3000/auth/google/callback
   ```
5. Вставьте `GOOGLE_CLIENT_ID` и `GOOGLE_CLIENT_SECRET` в `.env`.
6. Рекомендуется также задать `TOKEN_ENCRYPTION_KEY` (64 hex-символа) — тогда OAuth-токены будут храниться в SQLite в зашифрованном виде (`AES-256-GCM`).
7. Перезапустите сервер и откройте в браузере:
   ```text
   http://localhost:3000/auth/google
   ```
8. После входа в Google все 3 коннектора (Gmail, Drive, Calendar) сразу станут активны.

---

## 4. Подключение Telegram

1. Создайте бота у `@BotFather` и скопируйте токен в `TELEGRAM_BOT_TOKEN`.
2. Для локального запуска оставьте `TELEGRAM_MODE=polling` (не нужен домен и HTTPS).
3. Для продакшена на сервере с HTTPS установите `TELEGRAM_MODE=webhook`, `BASE_URL=https://your-domain.com` и `TELEGRAM_WEBHOOK_SECRET`.
4. Рекомендуется указать свой Telegram User ID в `TELEGRAM_ALLOWED_USER_IDS`, чтобы ботом могли пользоваться только вы.

Поддерживаемые команды в боте: `/start`, `/help`, `/status`, `/clear`, а также любые текстовые и голосовые сообщения.

---

## 5. Установка как PWA на iPhone

Джарвис включает встроенное iOS-приложение (PWA) с чатом, записью голоса с микрофона iPhone, озвучкой ответов (TTS), панелью коннекторов и управлением памятью — оно открывается прямо по корневому адресу сервера (`/`).

> **Важно для iPhone:** Safari на iOS разрешает установку полноценного PWA (Service Worker) и доступ к микрофону **только по HTTPS**.

### Как быстро получить HTTPS для своего iPhone:
- **Локально с ПК (за 10 секунд):** запустите бесплатный туннель Cloudflare:
  ```bash
  cloudflared tunnel --url http://localhost:3000
  ```
  Получите адрес вида `https://xxxx.trycloudflare.com` (для Google OAuth также добавьте `https://xxxx.trycloudflare.com/auth/google/callback` в Google Cloud Console, либо разверните на постоянном домене / VPS / Railway / Render).
- **Постоянно 24/7:** задеплойте на VPS (с Caddy/Nginx HTTPS) или Railway / Render / Fly.io и укажите свой домен в `BASE_URL`.

### Шаги установки на iPhone:
1. Откройте ваш `https://...` адрес в **Safari** на iPhone.
2. Введите свой `JARVIS_API_KEY` (он сохранится в защищённом хранилище приложения).
3. Нажмите кнопку **«Поделиться»** (квадрат со стрелкой вверх внизу Safari) → **«На экран „Домой“»** → **«Добавить»**.
4. На рабочем столе iPhone появится иконка **Jarvis**, открывающаяся на весь экран без адресной строки Safari.

---

## 6. Подключение WhatsApp

В `.env` выберите режим в `WHATSAPP_PROVIDER`:

### Вариант A: Официальный Meta WhatsApp Cloud API (`WHATSAPP_PROVIDER=meta`)
1. Создайте приложение в [Meta for Developers](https://developers.facebook.com/) → продукт **WhatsApp**.
2. Заполните `WHATSAPP_META_ACCESS_TOKEN`, `WHATSAPP_META_PHONE_NUMBER_ID`, `WHATSAPP_META_VERIFY_TOKEN`.
3. В настройках Webhook в Meta укажите URL:
   ```text
   https://your-domain.com/webhooks/whatsapp/meta
   ```
   и подпишитесь на событие `messages`.

### Вариант B: Evolution API (`WHATSAPP_PROVIDER=evolution`) — личный номер по QR
1. Поднимите [Evolution API](https://doc.evolution-api.com/) в Docker и отсканируйте QR-код.
2. Заполните `WHATSAPP_EVOLUTION_API_URL`, `WHATSAPP_EVOLUTION_API_KEY`, `WHATSAPP_EVOLUTION_INSTANCE`.
3. Укажите webhook в Evolution API: `https://your-domain.com/webhooks/whatsapp/evolution` (событие `MESSAGES_UPSERT`).

### Вариант C: WAHA (`WHATSAPP_PROVIDER=waha`)
1. Заполните `WHATSAPP_WAHA_API_URL`, `WHATSAPP_WAHA_API_KEY`, `WHATSAPP_WAHA_SESSION`.
2. Укажите webhook в WAHA: `https://your-domain.com/webhooks/whatsapp/waha` (событие `message`).

---

## 7. REST API Джарвиса

Все маршруты `/api/*` защищены заголовком `Authorization: Bearer <JARVIS_API_KEY>` (если задан `JARVIS_API_KEY`).

| Метод | Путь | Описание |
|---|---|---|
| `GET` | `/` | Веб-приложение Jarvis PWA для iPhone |
| `GET` | `/health` | Статус сервера, LLM, каналов и коннекторов |
| `POST` | `/api/chat` | Отправить текстовый запрос Джарвису (`{ "text": "...", "sessionId": "..." }`) |
| `POST` | `/api/chat/voice` | Отправить голосовое сообщение (`multipart/form-data`, поле `audio`) |
| `GET` | `/api/sessions/:sessionId/messages` | Получить историю сообщений сессии |
| `DELETE` | `/api/sessions/:sessionId` | Очистить историю диалога |
| `GET` | `/api/connectors` | Список всех коннекторов и их инструментов |
| `GET` | `/api/memory` | Получить долговременную память (`?q=...` или `?category=...`) |
| `POST` | `/api/memory` | Сохранить факт (`{ "key": "...", "value": "...", "category": "..." }`) |
| `DELETE` | `/api/memory/:key` | Удалить факт из памяти |
| `POST` | `/api/telegram/send` | Отправить проактивное сообщение в Telegram (`{ "chatId": "...", "text": "..." }`) |
| `POST` | `/api/whatsapp/send` | Отправить проактивное сообщение в WhatsApp (`{ "to": "7701...", "text": "..." }`) |

---

## 8. Как подключать новые коннекторы (Notion, CRM, Slack и др.)

1. **Без кода (через `.env`):** добавьте JSON-описание любого REST API в переменную `CUSTOM_WEBHOOK_TOOLS` — Джарвис автоматически получит инструменты `api_<name>`.
2. **На TypeScript:** создайте класс в `src/connectors/`, реализующий интерфейс `JarvisConnector` из `src/core/types.ts`, и зарегистрируйте его в `src/index.ts` через `registry.register(new MyConnector())`.

---

## Скрипты

- `npm run dev` — запуск с hot-reload (`tsx watch`)
- `npm run typecheck` — проверка типов TypeScript
- `npm run build` — компиляция в `dist/`
- `npm start` — запуск скомпилированного сервера
- `npm test` — запуск unit/integration тестов
