# HANDOFF

## Этап 2, «Вердикт по поездке»: развёрнут, сервис намеренно остановлен

**Сервис не запускать и запуск не предлагать.** Он остановлен осознанным решением владельца
и стоит, пока тот сам не поручит запуск. `inactive` здесь — норма, а не поломка.

По отчёту Watson шаги 1 и 2 выполнены на коммите `de71912`, в staged-каталоге 113 из 113.
Заново не разворачивать. Без запуска осталось:

1. Выполнить шаг 3 ниже: он только читает хранилище. Если `regular without hours` не 0, новый
   код ещё не работал с этим файлом; записать и ничего не делать.
2. Назвать каталог и снимок этого деплоя и подтвердить, что сервис стоит:

   ```bash
   ssh "$deploy_host" 'ls -d /home/opc/apps/weatherbot.rollback-de71912-*; sudo -n ls /var/lib/weatherbot; systemctl is-active weatherbot.service'
   ```

Шаг 4, шаг 5 и проверка владельца — только после поручения о запуске.

## Шаги деплоя этапа 2

Выкатывает Watson после слова владельца: один деплой текущего `main` по процедуре «Deployment»
в `CLAUDE.md`. Коммиты после названного в поручении меняют только документы: `git diff --stat
<коммит> HEAD` должен показать одни `.md`.

Не начинать между 05:45 и 10:30 по Москве: уходят утренние прогнозы. Файл окружения до шага 5
не менять. В отчёте не должно быть ключей, адресов и Telegram ID. Пошло не по описанию —
остановиться и написать владельцу.

1. Состояние сервера. Продолжать, только если сервис active, а в available не меньше 250 МиБ:

   ```bash
   ssh "$deploy_host" 'free -m; systemctl is-active weatherbot.service; ls -d /home/opc/apps/weatherbot*; systemctl show weatherbot.service -p EnvironmentFiles -p DropInPaths -p TimeoutStopUSec'
   ```

2. Деплой. Локальный `npm run check` пропустить: хосту Watson не хватает памяти, его заменяет
   прогон в облачной сессии, 113 из 113. Прогон в staged-каталоге на сервере обязателен.
   Команде `ssh` дать не меньше 10 минут: сервис останавливается до трёх.
3. Сразу после запуска. В строке текущего файла ожидается mode 600, users и scenarios не меньше,
   чем в свежем снимке, `regular without hours` — 0. У снимка последнее число ненулевое. Если
   сценариев или users стало меньше — не откатывать, написать:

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
  const regular = scenarios.filter((s) => s.mode === 'regular');
  console.log(n, 'mode', (fs.statSync(dir + n).mode & 0o777).toString(8), 'users', users.length,
    'scenarios', scenarios.length, 'in setup', users.filter((u) => u.setup).length,
    'regular without hours', regular.filter((s) => !s.settings.outTime || !s.settings.days).length);
}
EOF
```

4. В ближайший будний день после 10:30 по Москве. `Open-Meteo failed` допустимо изредка: тогда
   отвечает MET Norway. Если таких строк больше, чем прогнозов, — написать владельцу:

   ```bash
   ssh "$deploy_host" 'systemctl is-active weatherbot.service; sudo -n journalctl -u weatherbot.service --since today --no-pager | grep -oE "status: [0-9]+|scheduled forecast failed|scheduled window missed|Weather provider [A-Za-z0-9. -]+ failed|DaData failed" | sort | uniq -c'
   ```

5. Если строки OpenRouter ещё не убраны при прошлом деплое — убрать, бот их не читает. Путь взять
   из `EnvironmentFiles` шага 1, остальное содержимое не выводить, сервис не перезапускать.
   Ожидается вывод `0`:

   ```bash
   ssh "$deploy_host" 'env_file=/ПУТЬ/ИЗ/ШАГА/1; sudo -n sed -i "/^OPENROUTER_/d" "$env_file"; sudo -n grep -c "^OPENROUTER_" "$env_file"'
   ```

Ключи WeatherAPI, Tomorrow.io, Meteosource и OpenWeather пока не трогать: при откате прежний
релиз их читает. Снимки `weatherbot.json.predeploy-*` не удалять.

Владельцу прислать выводы целиком, имена rollback-каталога и нового снимка. Документы и
коммиты не нужны.

**Откат** — по «Deployment» в `CLAUDE.md`, на каталог, который создал этот деплой. Хранилище не
откатывать: прежний релиз читает его с новыми полями, а изменения людей потерялись бы.

## Проверка владельца после деплоя

1. `/forecast`: вердикт первой строкой, ниже день и строки «туда» и «обратно»; внизу пометка,
   что часы — предположение. Днём остаётся только «обратно», после обратного выезда — следующий
   день поездок.
2. `/edit`: свои часы и дни; пометка исчезает. «Дождь» и «Холод» меняют вердикт.
3. «Регулярный»: пройти настройку, один из адресов отправить геопозицией.
4. Прогноз по расписанию приходит только о днях поездок.

После этого, по дополнению к [заданию](docs/decisions/2026-12-24-verdict-audit.md): стереть старые
адреса, заменить снимки копиями без адресов, убрать и отозвать ключи погоды. Затем этап 3, «Сторож
поездки». Без отзыва владельца не начинать ни то ни другое.
