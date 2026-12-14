# Задание 3. Репликация шардов MongoDB

Коллекция `somedb.helloDoc` распределена между двумя шардами по хешу поля `name`. В каждом шарде три узла с отдельными томами. Один узел принимает запись как PRIMARY, два SECONDARY копируют данные своего шарда. Если PRIMARY недоступен, оставшиеся два узла могут выбрать новый. [Схема репликации](../Task1/02-replication.drawio)

## Запуск

Compose запускает `kazhem/pymongo_api:1.0.0`. Ответ `GET /` дополнен статистикой по шардам. [Обработчик статуса](../sharding-repl-cache/shard_status.py)

Из корня репозитория перейдите в каталог проекта.

```sh
cd mongo-sharding-repl
```

По умолчанию API доступен на порте `8080`. Для параллельной работы со стендами предыдущих заданий перед запуском выполните `export API_PORT=8082`.

```sh
docker compose up -d
docker compose logs mongo-init
```

## Как настраивается репликация

Compose запускает `mongo-init` один раз при старте стенда и поднимает API после успешной инициализации. [Скрипт инициализации](scripts/init.js)

1. Скрипт инициализирует набор `configRS` с одним сервером метаданных `configSrv:27019`.
2. Для `shard1RS` он дожидается готовности `shard1-1`, `shard1-2` и `shard1-3` на порте `27018`, затем передаёт все три адреса в `replSetInitiate`. Для `shard2RS` он выполняет те же действия с `shard2-1`, `shard2-2` и `shard2-3`. Каждый набор выбирает свой PRIMARY.
3. Через `mongos:27017` скрипт регистрирует оба набора командой `addShard`, шардирует `somedb.helloDoc` с ключом `{name: "hashed"}` и записывает 1000 пользователей. При повторном запуске он использует существующие наборы и добавляет только отсутствующие тестовые записи.

## Проверка

```sh
curl -fsS --retry 10 --retry-connrefused "http://localhost:${API_PORT:-8080}/"
```

В ответе `mongo_topology_type` должен быть `Sharded`. В `collections.helloDoc` поле `documents_count` показывает число документов, а `documents_per_shard` — распределение между шардами. На новых томах оба шарда содержат данные и в сумме дают 1000 документов.

Поле `replicas_per_shard` показывает число настроенных участников каждого шарда, включая PRIMARY. Приложение получает список узлов от `mongos` командой `listShards`. Поле `replica_count` суммирует участников двух шардов. [Команда listShards](https://www.mongodb.com/docs/v8.0/reference/command/listshards/)

При запуске на новых томах API вернул такие счётчики.

```json
{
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
