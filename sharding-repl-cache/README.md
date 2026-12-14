# Задание 4. Кеширование запросов к MongoDB

Коллекция `somedb.helloDoc` распределена между двумя шардами по хешу поля `name`. В каждом шарде один PRIMARY и два SECONDARY. Для `GET /{collection_name}/users` приложение сначала читает Redis. При промахе оно запрашивает список через `mongos` и сохраняет ответ в кеше на 60 секунд. [Схема с Redis](../Task1/03-caching.drawio)

## Запуск

Compose запускает `kazhem/pymongo_api:1.0.0`. Ответ `GET /` дополнен статистикой по шардам. [Обработчик статуса](shard_status.py)

Из корня репозитория перейдите в каталог проекта.

```sh
cd sharding-repl-cache
```

По умолчанию API доступен на порте `8080`. Для параллельной работы со стендами предыдущих заданий перед запуском выполните `export API_PORT=8083`.

```sh
docker compose up -d
docker compose logs mongo-init
docker compose exec -T redis redis-cli ping
```

Redis должен ответить `PONG`. Приложение получает адрес `redis://redis:6379` через переменную окружения `REDIS_URL`.

## Инициализация MongoDB

Compose запускает `mongo-init` один раз при старте стенда и поднимает API после успешной инициализации. [Скрипт инициализации](scripts/init.js)

1. Скрипт инициализирует набор `configRS` с одним сервером метаданных `configSrv:27019`.
2. Для `shard1RS` он дожидается готовности `shard1-1`, `shard1-2` и `shard1-3` на порте `27018`, затем передаёт все три адреса в `replSetInitiate`. Для `shard2RS` он выполняет те же действия с `shard2-1`, `shard2-2` и `shard2-3`. Каждый набор выбирает свой PRIMARY.
3. Через `mongos:27017` скрипт регистрирует оба набора командой `addShard`, шардирует `somedb.helloDoc` с ключом `{name: "hashed"}` и записывает 1000 пользователей. При повторном запуске он использует существующие наборы и добавляет только отсутствующие тестовые записи.

## Проверка данных и репликации

```sh
curl -fsS --retry 10 --retry-connrefused "http://localhost:${API_PORT:-8080}/"
```

В ответе `mongo_topology_type` должен быть `Sharded`. В `collections.helloDoc` поле `documents_count` показывает число документов, а `documents_per_shard` — распределение между шардами. На новых томах оба шарда содержат данные и в сумме дают 1000 документов.

Поле `replicas_per_shard` показывает число настроенных участников каждого шарда, включая PRIMARY. Приложение получает список узлов от `mongos` командой `listShards`. Поле `replica_count` суммирует участников двух шардов. [Команда listShards](https://www.mongodb.com/docs/v8.0/reference/command/listshards/)

При запуске на новых томах API вернул такие счётчики.

```json
{
  "cache_enabled": true,
  "collections": {
    "helloDoc": {
      "documents_count": 1000,
      "documents_per_shard": { "shard1RS": 492, "shard2RS": 508 }
    }
  },
  "replicas_per_shard": { "shard1RS": 3, "shard2RS": 3 },
  "replica_count": 6
}
```

Проверьте фактические роли и состояние участников обоих наборов.

```sh
docker compose exec -T shard1-1 mongosh --port 27018 --quiet --eval 'rs.status().members.map(m => ({host: m.name, role: m.stateStr, health: m.health}))'
docker compose exec -T shard2-1 mongosh --port 27018 --quiet --eval 'rs.status().members.map(m => ({host: m.name, role: m.stateStr, health: m.health}))'
```

После синхронизации каждый набор показывает один PRIMARY и два SECONDARY с `health: 1`. Текущие роли могут измениться после новых выборов.

## Скорость повторных запросов

Запустите серию сразу после инициализации или после истечения 60-секундного TTL. Каждый вызов скачивает полный ответ. `time_total` показывает время в секундах.

```sh
url="http://localhost:${API_PORT:-8080}/helloDoc/users"
for n in $(seq 1 11); do
  curl -fsS -o /dev/null -w "Запрос $n  HTTP %{http_code}  %{time_total} с\n" "$url" || break
done
docker compose exec -T redis redis-cli --scan --pattern 'api:cache:*'
```

На пустом кеше первый запрос включает секундную задержку из обработчика и чтение MongoDB. Начиная со второго запроса ожидаются HTTP 200 и время меньше 100 мс (0,100 с). Последняя команда показывает ключ кеша, пока действует TTL.

На стенде с образом `kazhem/pymongo_api:1.0.0` первый запрос занял 1015,8 мс. Десять повторов вернули тот же список из 1000 пользователей за 3,2–5,9 мс. Ключ Redis получил TTL 60 секунд.
