# Задание 2. Шардирование MongoDB

`pymongo-api` подключается к маршрутизатору `mongos`. Два шарда хранят коллекцию `somedb.helloDoc`, а `configSrv` хранит карту распределения данных. У каждого шарда и сервера конфигурации по одному узлу. [Схема шардирования](../Task1/01-sharding.drawio)

## Запуск и инициализация

Compose запускает `kazhem/pymongo_api:1.0.0`. Ответ `GET /` дополнен статистикой по шардам. [Обработчик статуса](../sharding-repl-cache/shard_status.py)

Из корня репозитория перейдите в каталог проекта.

```sh
cd mongo-sharding
```

По умолчанию API слушает порт хоста `8080`. Если его занимает исходный стенд, перед запуском выполните `export API_PORT=8081`. Дальнейшие команды используют выбранный порт.

```sh
docker compose up -d
docker compose logs mongo-init
```

Compose запускает API после успешного завершения `mongo-init`. Инициализация состоит из трёх шагов. [Скрипт инициализации](scripts/init.js)

1. Создать наборы реплик `configRS` (`configSrv:27019`), `shard1RS` (`shard1-1:27018`) и `shard2RS` (`shard2-1:27018`). Дождаться выбора PRIMARY в каждом наборе.
2. Через `mongos:27017` зарегистрировать оба шарда командой `addShard`. Применить `shardCollection` к пустой `somedb.helloDoc` с ключом `{name: "hashed"}`. MongoDB создаёт хешированный индекс и распределяет начальные диапазоны между шардами. [Хешированное шардирование в MongoDB 8.0](https://www.mongodb.com/docs/v8.0/core/hashed-sharding/)
3. Через `mongos` записать 1000 пользователей с именами от `ly0` до `ly999`. Скрипт использует постоянные идентификаторы и `upsert`, поэтому повторный запуск добавляет только отсутствующие тестовые записи.

## Проверка

```sh
curl -fsS --retry 10 --retry-connrefused "http://localhost:${API_PORT:-8080}/"
```

В ответе `mongo_topology_type` имеет значение `Sharded`. В проверочном запуске API вернул в `collections.helloDoc` такие счётчики.

```json
{
  "documents_count": 1000,
  "documents_per_shard": { "shard1RS": 492, "shard2RS": 508 }
}
```

На пустых томах после инициализации каждый шард должен владеть частью документов, а сумма по шардам должна равняться общему числу — 1000.

Сверьте результат с прямым подсчётом на каждом узле.

```sh
docker compose exec -T shard1-1 mongosh --port 27018 --quiet --eval 'db.getSiblingDB("somedb").helloDoc.countDocuments({})'
docker compose exec -T shard2-1 mongosh --port 27018 --quiet --eval 'db.getSiblingDB("somedb").helloDoc.countDocuments({})'
```

Общий счётчик также доступен через `GET /helloDoc/count`, документация API — по пути `/docs`.
