# «Мобильный мир» · стенд MongoDB и Redis

Для проверки заданий 1–6 используйте `sharding-repl-cache`. В этом каталоге Compose запускает один `pymongo-api`, Redis и кластер MongoDB. Приложение обращается к `mongos:27017`, который направляет запросы в два шарда. В каждом шарде три узла с данными. Метаданные кластера хранит `configSrv:27019` в наборе `configRS`. [Compose-файл стенда](sharding-repl-cache/compose.yaml)

**Итоговая схема заданий 1, 5 и 6.** В целевой архитектуре Traefik распределяет запросы между двумя экземплярами API, выбирая доступные по данным HashiCorp Consul. Узлы CDN в Москве, Екатеринбурге и Новосибирске загружают статику из S3-совместимого хранилища при промахе кеша.

![PNG](Task1/05-cdn.png)

## Запуск

Понадобятся Docker с командой `docker compose`, не менее 2 CPU и 4 ГБ ОЗУ. Порт приложения по умолчанию — `8080`. Если он занят, перед запуском выполните `export API_PORT=8083`.

Приложение запускается из образа `kazhem/pymongo_api:1.0.0`. Обработчик статуса дополняет JSON образа счётчиками документов и участников по шардам. [Обработчик статуса](sharding-repl-cache/shard_status.py)

Начните в корне репозитория и выполните команды в одном терминале. Корневой `compose.yaml` относится к исходному одноузловому стенду.

```sh
cd sharding-repl-cache
docker compose up -d
docker compose ps -a
docker compose logs mongo-init
```

В `docker compose ps -a` у API, Redis, `mongos`, `configSrv` и шести узлов шардов ожидается статус `Up`. После инициализации `mongo-init` показывает `Exited (0)`.

Сервис `mongo-init` настраивает наборы реплик, регистрирует оба шарда и заполняет `somedb.helloDoc`. На новых томах последняя строка журнала — `В somedb.helloDoc 1000 документов.` После успешного завершения инициализации и проверки Redis Compose запускает API. [Скрипт инициализации](sharding-repl-cache/scripts/init.js)

На локальной машине API доступен на порте `8080`, а Swagger — по пути `/docs`. Для виртуальной машины подставьте её IP вместо `localhost`. Если меняли `API_PORT`, используйте выбранный порт. [Приложение](http://localhost:8080/) · [Документация API](http://localhost:8080/docs)

## Проверка шардирования и репликации

```sh
api_url="http://localhost:${API_PORT:-8080}"
curl -fsS --retry 10 --retry-connrefused --retry-max-time 60 "$api_url/"
```

| Поле ответа `GET /` | Ожидаемый результат |
| --- | --- |
| `mongo_topology_type`, `mongo_db` | `Sharded`, `somedb` |
| `collections.helloDoc.documents_count` | 1000 документов на новых томах |
| `collections.helloDoc.documents_per_shard` | Оба шарда содержат документы. При проверке их было 492 на `shard1RS` и 508 на `shard2RS`. Сумма равна `documents_count`. |
| `replicas_per_shard`, `replica_count` | По 3 участника в `shard1RS` и `shard2RS`, всего 6 узлов с данными |
| `cache_enabled` | `true` |

Команда `docker compose config` показывает параметры запуска контейнеров, тома и адреса подключения приложения, включая `REDIS_URL=redis://redis:6379`. Проверьте ключ шардирования через `mongos` и фактические роли узлов в каждом наборе.

```sh
docker compose exec -T mongos mongosh --quiet --eval 'sh.status()'
for node in shard1-1 shard2-1; do
  docker compose exec -T "$node" mongosh --port 27018 --quiet --eval \
    'rs.status().members.map(m => ({host: m.name, role: m.stateStr, health: m.health}))'
done
```

У `somedb.helloDoc` должен быть ключ `{ name: 'hashed' }`. После выборов в каждом наборе один `PRIMARY` и два `SECONDARY`, у всех `health: 1`.

## Проверка кеша Redis

```sh
docker compose exec -T redis redis-cli ping
for n in 1 2 3; do
  curl -fsS -o /dev/null -w "Запрос $n  HTTP %{http_code}  %{time_total} с\n" \
    "$api_url/helloDoc/users" || break
done
docker compose exec -T redis redis-cli --scan --pattern 'api:cache:*'
```

Redis отвечает `PONG`. При пустом кеше первый запрос читает MongoDB и занимает около секунды. Второй и третий должны вернуть `HTTP 200` менее чем за 100 мс (0,100 с). Последняя команда показывает ключ кеша. Через 60 секунд ключ истекает, и замер можно повторить.

## Остановка

В каталоге `sharding-repl-cache` выполните `docker compose down`. Данные MongoDB сохраняются в именованных томах.

[Архитектурный документ по заданиям 7–10](ARCHITECTURE.md)