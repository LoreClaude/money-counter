# Счётчик денег

Публичный счётчик канала: сколько денег осталось, кто поддержал и на что они ушли.

## Запуск локально

Нужен Node.js 24 или новее.

```sh
npm install
cp .env.example .env   # при желании поменяйте настройки
npm run dev            # http://localhost:8767
```

## Развернуть на своём сервере

Нужны: сервер с Docker и Docker Compose, домен (или поддомен), A-запись которого указывает на IP сервера, и обратный прокси с HTTPS. Ниже пример с [Caddy](https://caddyserver.com): он сам получает сертификаты.

1. Скачайте код и создайте файл настроек:

   ```sh
   git clone https://github.com/LoreClaude/money-counter.git /opt/money-counter
   cd /opt/money-counter
   cp .env.example .env
   ```

   В `.env` поставьте `TRUST_PROXY=true`, раз перед сервисом стоит прокси.

2. Придумайте пароль админки и получите его хеш. При вводе пароль не отображается:

   ```sh
   docker compose build
   docker compose run --rm app node scripts/hash-password.ts
   ```

   Строку `ADMIN_PASSWORD_HASH=...` впишите в `.env`.

3. Запустите:

   ```sh
   docker compose up -d
   ```

   Сервис слушает только `127.0.0.1:8767`. Напрямую из интернета он недоступен.

4. Добавьте сайт в `/etc/caddy/Caddyfile` и перезагрузите Caddy (`systemctl reload caddy`):

   ```
   money.example.com {
   	encode zstd gzip
   	reverse_proxy 127.0.0.1:8767 {
   		flush_interval -1
   	}
   }
   ```

Готово: публичная страница открывается на `https://money.example.com`, админка на `/admin`.

### Обновление

```sh
cd /opt/money-counter
git pull
docker compose up -d --build
```

База переживает обновления: она лежит в Docker-томе `money-data` вместе с ежедневными бэкапами (`/data/backups`, хранятся последние `BACKUP_KEEP` штук). Скопировать бэкапы с сервера к себе:

```sh
docker compose cp app:/data/backups ./backups
```

## Команды

- `npm run dev` — сервер с автоперезапуском при изменении файлов
- `npm run demo` — отдельная демо-база с выдуманными данными на http://localhost:8768 (настоящую базу не трогает)
- `npm run hash-password` — получить хеш пароля админки для `ADMIN_PASSWORD_HASH`
- `npm test` — тесты
- `npm run typecheck` — проверка типов TypeScript

## Устройство

- `src/server.ts` — точка входа
- `src/app.ts` — маршруты веб-сервера (Fastify), заголовки безопасности, лимиты запросов
- `src/admin.ts` — вход в админку и управление операциями (`/admin`)
- `src/db.ts` — база SQLite; суммы хранятся в копейках
- `public/` — страница, которую видит зритель
