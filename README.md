# WeatherBot

Simple Telegram bot for motorcyclist weather notes.

The bot supports multiple scenarios per user:

- `/regular` - add a daily home/office/home commute forecast.
- `/planned` - add a daily forecast for a planned trip date and destination.

It stores user settings, address logs, and forecast messages in a local JSON file.
Addresses are stored in clear text by product decision.

## Run

```bash
BOT_TOKEN=123456:token npm start
```

## Commands

- `/intro` - explain how the bot works and how to configure it. The same
  introduction is shown automatically on a user's first private interaction.
- `/regular` - add a regular commute scenario.
- `/planned` - add a planned trip scenario.
- `/scenarios` - list configured scenarios.
- `/forecast` - send forecasts for all active scenarios immediately.
- `/forecast 2` - send a forecast for scenario 2.
- `/stop` - stop scheduled messages for all scenarios while keeping settings.
- `/stop 2` - stop scheduled messages for scenario 2.
- `/reset` - delete all scenarios and start over.

After a scenario is created, the bot immediately sends a preliminary forecast
and schedules the next refined forecast for the user's configured time on the
following day. Expired planned-trip scenarios are deleted automatically with a
notification.

## Data Sources

The bot can use production credentials when configured:

- DaData for Russian address geocoding (`DADATA_API_KEY`,
  `DADATA_SECRET_KEY`).
- WeatherAPI.com forecast API (`WEATHERAPI_KEY`).
- Tomorrow.io forecast API (`TOMORROW_API_KEY`).
- Meteosource forecast API (`METEOSOURCE_API_KEY`).
- OpenWeather One Call API 3.0 (`OPENWEATHER_API_KEY`) is supported by code,
  but is disabled on production until billing risk is acceptable.

Weather API responses are cached in memory for up to 5 minutes. The optional
`WEATHER_CACHE_TTL_MS` setting is capped at 300000 even if set higher.

The current no-key fallbacks are:

- Nominatim for Russian geocoding with a custom User-Agent. The MVP tries
  normalized Russian address variants and may fall back to a street/district
  point when an exact house is absent from OpenStreetMap data.
- Open-Meteo forecast API.
- MET Norway Locationforecast API.
- 7Timer civil forecast API.

Forecast facts and safety decisions are deterministic. If `OPENROUTER_API_KEY`
is configured, an LLM may lightly edit the final Telegram text under a strict
prompt; invalid or overbroad edits are discarded and the deterministic draft is
sent instead.

See [docs/credentials.md](docs/credentials.md) for the credential checklist and
[docs/weather-providers.md](docs/weather-providers.md) for provider notes.

## Usage report

`scripts/usage-report.mjs` prints an anonymous Russian summary of how people used the
bot: funnel, scenarios, forecasts, retention. It only reads the store and its
`predeploy-*` snapshots and prints no Telegram IDs, addresses, cities or messages. It has
no imports from `src/`, so it runs on the server without a deploy. `SERVER` is the SSH
alias of the Oracle host. The heap limit keeps the report from crowding the running bot:

```bash
scp scripts/usage-report.mjs "$SERVER:usage-report.mjs"
ssh "$SERVER" 'sudo -n "$(command -v node)" --max-old-space-size=128 "$HOME/usage-report.mjs" /var/lib/weatherbot'
ssh "$SERVER" 'rm "$HOME/usage-report.mjs"'
```

## Deploy

The service is deployed on the Oracle server from the `main` branch. Runtime
secrets are stored outside the repository in the systemd environment file.
