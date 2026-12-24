# HANDOFF

## Развернуть этап 1 по аудиту вместе с прежними исправлениями

Выкатывает Watson после слова владельца: один деплой текущего `main` по процедуре «Deployment»
в `CLAUDE.md`. Прежнее поручение на `aa9bde8` он заменяет. Если `aa9bde8` уже развёрнут (на
сервере есть каталог `weatherbot.rollback-aa9bde8-*`), шаги те же, только
пункт 2 не нужен.

Поручение владельца называет `b085620`. Коммиты после него меняют только документы, поэтому
разворачивать текущий `main` можно: `git diff --stat b085620 HEAD` должен показать одни `.md`.

Не начинать между 05:45 и 10:30 по Москве: уходят утренние прогнозы. Файл окружения
до шага 6 не менять. В отчёте не должно быть
ключей, адресов и Telegram ID. Пошло не по описанию — остановиться и написать владельцу.

1. Состояние сервера. Продолжать, только если сервис active, а в available не меньше 250 МиБ:

   ```bash
   ssh "$deploy_host" 'free -m; systemctl is-active weatherbot.service; ls -d /home/opc/apps/weatherbot*; systemctl show weatherbot.service -p EnvironmentFiles -p FragmentPath -p DropInPaths -p User -p WorkingDirectory -p ExecStart -p Restart -p TimeoutStopUSec'
   ```

2. Причина отказов Telegram. Исправление рассчитано на 400 и 403; других кодов или отказов
   без кода больше нескольких штук — остановиться:

   ```bash
   ssh "$deploy_host" 'sudo -n journalctl -u weatherbot.service --since "3 days ago" --no-pager | grep -oE "status: [0-9]+|scheduled forecast failed" | sort | uniq -c'
   ```

3. Деплой. Локальный `npm run check` пропустить: хосту Watson не хватает памяти, его заменяет
   прогон в облачной сессии, 121 из 121. Прогон в staged-каталоге на сервере обязателен.
   Команде `ssh` дать не меньше 10 минут: сервис останавливается до трёх.
4. Сразу после запуска. Ожидается: mode 600, users не меньше, чем в свежем снимке, without
   time — 0. Сценариев может стать на один-два меньше: незаконченный и поездка с датой не
   из календаря уходят в настройку. Пропало больше или убавилось users — не откатывать, написать:

```bash
ssh "$deploy_host" 'sudo -n "$(command -v node)" --max-old-space-size=128 -' <<'EOF'
const fs = require('fs');
const dir = '/var/lib/weatherbot/';
const snapshots = fs.readdirSync(dir).filter((n) => n.startsWith('weatherbot.json.predeploy-'));
const stamp = (n) => n.split('-').at(-1);
const latest = snapshots.sort((a, b) => stamp(a).localeCompare(stamp(b))).at(-1);
for (const n of ['weatherbot.json', latest]) {
  const users = Object.values(JSON.parse(fs.readFileSync(dir + n, 'utf8')).users);
  const scenarios = users.flatMap((u) => u.scenarios || []);
  console.log(n, 'mode', (fs.statSync(dir + n).mode & 0o777).toString(8), 'users', users.length,
    'scenarios', scenarios.length, 'without time', scenarios.filter((s) => !s.settings.time).length,
    'in setup', users.filter((u) => u.setup).length);
}
EOF
```

5. На следующее утро, после 10:30 по Москве:

   ```bash
   ssh "$deploy_host" 'systemctl is-active weatherbot.service; sudo -n journalctl -u weatherbot.service --since today --no-pager | grep -oE "status: [0-9]+|scheduled forecast failed|scheduled window missed|Weather provider [A-Za-z0-9. ]+ failed" | sort | uniq -c'
   ```

6. Если шаг 5 без неожиданностей — убрать строки OpenRouter, бот их больше не читает. Путь взять
   из `EnvironmentFiles` шага 1, остальное содержимое не выводить, сервис не перезапускать.
   Ожидается вывод `0`:

   ```bash
   ssh "$deploy_host" 'env_file=/ПУТЬ/ИЗ/ШАГА/1; sudo -n sed -i "/^OPENROUTER_/d" "$env_file"; sudo -n grep -c "^OPENROUTER_" "$env_file"'
   ```

Владельцу прислать выводы целиком, имена rollback-каталога и нового снимка. Документы и
коммиты не нужны.

Снимки `/var/lib/weatherbot/weatherbot.json.predeploy-*` пока не удалять: в них ранняя история.
Их заменят копиями без адресов после проверки этапа 2.

## Откат текущего релиза

Действует, пока владелец не подтвердил `65583a6`, развёрнутый 2026-10-31 14:01:15 UTC.

- Код: `/home/opc/apps/weatherbot.rollback-65583a6-20261031T140024Z`.
- Данные: `/var/lib/weatherbot/weatherbot.json.predeploy-65583a6-20261031T140024Z`.

Остановить сервис, отложить новое дерево в отдельный каталог, вернуть rollback-дерево
на штатный путь, запустить сервис. JSON без необходимости не откатывать, чтобы не потерять
новые изменения пользователей.

## Остаётся живая проверка владельца

1. `/forecast` регулярного маршрута: при +3 °C и ниже или снеге — «лучше не ехать: холодно,
   возможен гололёд», причина видна и в строке окна.
2. Тот же `/forecast` после 18:00 — дата завтрашняя.
3. «Сброс» переспрашивает, «Отмена» ничего не удаляет.

После этого — этап 2, «Вердикт по поездке», из
[задания](docs/decisions/2026-12-24-verdict-audit.md). Без отзыва владельца не начинать.
