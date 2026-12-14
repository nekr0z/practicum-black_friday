# «Мобильный мир» · выявление и устранение горячих шардов

В распродажу 70% запросов к товарам приходится на электронику. Для выбора меры важна **форма запроса**. В `products` ключ `{ _id: "hashed" }` распределяет SKU между `shard1RS` и `shard2RS`. Карточка и списание остатка по SKU обращаются к одному шарду. Выборка по `category` и диапазону `price` обращается к обоим даже при наличии индекса `{ category: 1, price: 1 }`. Поэтому начинаем с сопоставления доли запросов категории на API, числа операций на каждом шарде и времени ответа покупателю за один интервал. [Модель каталога](../Task7/README.md) · [Маршрутизация через mongos](https://www.mongodb.com/docs/v8.0/core/sharded-cluster-query-router/)

## Мониторинг и оповещения

Предлагаем собирать метрики каждые 30 секунд в Prometheus, показывать их на одной панели Grafana и передавать предупреждения через Alertmanager. На стенде чтение и запись идут на PRIMARY. Для счётчиков используем прирост за окно 5 минут с учётом перезапусков и смены PRIMARY. Репликацию и ресурсы смотрим отдельно по каждому узлу.

| Что измерять | Источник и единицы | Как использовать |
| --- | --- | --- |
| Операции `products` по шардам | `$collStats.latencyStats` через `mongos`, счётчики `reads.ops` и `writes.ops`. Для каждого вида операций `Rᵢ = Δopsᵢ / Δt`, операций/с | Доля шарда равна `Rᵢ / ΣR`. Сравниваем чтение и запись по отдельности. Один запрос каталога может дать чтение на каждом шарде. |
| Задержка и ошибки | На API — p95/p99 в мс по карточке, каталогу и оформлению, доля тайм-аутов и 5xx. На шарде — p95 чтения и записи по приросту корзин гистограммы `latencyStats` за то же окно | Устанавливаем, какая операция замедлилась и совпадает ли это с задержкой одного шарда. Границы гистограммы MongoDB заданы в мкс. |
| Насыщение узла | CPU относительно доступных ядер, задержка диска в мс и свободное место по данным ОС/контейнера. На `mongod` — занятые байты кеша WiredTiger, чтения страниц в кеш за секунду, длина очередей `queues.execution` и прирост `metrics.operation.writeConflicts` в секунду | Очередь чтения вместе с ростом задержки указывает на нехватку ресурсов. Рост конфликтов записи во время покупок — повод проверить, какие SKU одновременно списывают. |
| Отставание и доступность реплик | `replSetGetStatus` — роль, `health` и разница `optimeDate` между PRIMARY и каждой SECONDARY в секундах | Потеря PRIMARY или реплики вызывает отдельное оповещение. При растущем отставании на получателе откладываем новые миграции. |
| Объём и ход миграций | `$shardedDataDistribution` — `ownedSizeBytes`, `numOwnedDocuments` и отдельно `numOrphanedDocs`. `balancerStatus`, `balancerCollectionStatus` и события `moveChunk.commit` | Сверяем разницу в байтах, причину нарушения и время последнего переноса. Копии, ожидающие очистки на доноре, учитываются отдельно от принадлежащих ему документов. |
| Источник спроса | На API — запросы/с по категории и операции, доля попаданий в кеш. По выборке трассировок — самые частые SKU и доля каждого в обращениях к БД | Отличаем частый листинг от всплеска по нескольким карточкам. Категорию для обращения по SKU берём из контекста каталога. Идентификаторы SKU остаются в выборке трассировок, чтобы число рядов мониторинга было ограничено. |

**Стартовые пороги для двух шардов одинаковой мощности.** Предупреждение срабатывает, когда один шард обслуживает больше 65% чтений или записей 10 минут подряд при объёме от 300 операций этого вида за 5 минут. Если растут задержки и на горячем узле CPU выше 80% либо сохраняется очередь, дежурный получает вызов. Для первого прогона используем пороги p95 в 200 мс для каталога и 500 мс для оформления в течение 5 минут. Превышение порога API или рост тайм-аутов отслеживаем и при равных долях шардов. Пороги уточняем по обычному дню и нагрузочному тесту перед акцией. [Статистика коллекции](https://www.mongodb.com/docs/v8.0/reference/operator/aggregation/collstats/) · [Статистика узла](https://www.mongodb.com/docs/v8.0/reference/command/serverstatus/)

## Как подтвердить причину

Команды выполняются в `mongosh` через `mongos`. Для воспроизведения на локальном стенде используется новая база `shop_task8_demo` и пять карточек. При разборе инцидента снимки и планы запросов получают из рабочей коллекции. [Запуск стенда](../sharding-repl-cache/README.md)

```sh
cd sharding-repl-cache
docker compose exec mongos mongosh shop_task8_demo
```

```javascript
const ns = db.products.getFullName();
const admin = db.getSiblingDB("admin");
sh.shardCollection(ns, { _id: "hashed" });
db.products.createIndex({ category: 1, price: 1 });
for (const [sku, category, price] of [
  ["phone-x", "Электроника", 4299000], ["screen-1", "Электроника", 4199000],
  ["tv-4k", "Электроника", 4399000], ["book-7", "Книги", 75000], ["book-11", "Книги", 95000]
]) {
  db.products.updateOne({ _id: sku }, { $setOnInsert: { category, price: NumberLong(String(price)) } }, { upsert: true });
}
```

Снимите счётчики по коллекции дважды, чтобы получить прирост. Для проверки размещения сравните именно байты и документы во владении каждого шарда.

```javascript
const load = () => db.products.aggregate([
  { $collStats: { latencyStats: { histograms: true } } },
  { $project: { _id: 0, shard: 1, host: 1, reads: "$latencyStats.reads", writes: "$latencyStats.writes" } }
]).toArray();
const owned = name => admin.aggregate([
  { $shardedDataDistribution: {} }, { $match: { ns: name } }
]).toArray()[0].shards;

load();
owned(ns);
db.adminCommand({ balancerStatus: 1 });
db.adminCommand({ balancerCollectionStatus: ns });
```

Сопоставьте число шардов в плане, `totalKeysExamined`, `totalDocsExamined` и `nReturned`. Чтение большого числа документов ради короткой страницы оправдывает проверку индекса и сортировки на каждом шарде.

```javascript
const catalog = { category: "Электроника", price: { $gte: 4000000, $lte: 4500000 } };
function plan(cursor) {
  const p = cursor.explain("executionStats");
  const e = p.executionStats;
  return { shards: p.queryPlanner.winningPlan.shards.map(s => s.shardName),
    keys: e.totalKeysExamined, docs: e.totalDocsExamined, returned: e.nReturned };
}
plan(db.products.find({ _id: "phone-x" }));
plan(db.products.find(catalog).sort({ price: 1 }).limit(20));
```

Для проверки очередей и отставания реплик адреса берём из `listShards`. Подключение по имени набора находит текущий PRIMARY после перевыборов.

```javascript
for (const shard of db.adminCommand({ listShards: 1 }).shards) {
  const [rs, hosts] = shard.host.split("/");
  const node = new Mongo("mongodb://" + hosts + "/?replicaSet=" + rs).getDB("admin");
  const s = node.serverStatus(), members = node.runCommand({ replSetGetStatus: 1 }).members;
  const primary = members.find(m => m.stateStr === "PRIMARY");
  printjson({ shard: shard._id, primary: primary.name,
    readQueue: s.queues.execution.read.normalPriority.queueLength,
    writeQueue: s.queues.execution.write.normalPriority.queueLength,
    writeConflicts: s.metrics.operation.writeConflicts,
    replicas: members.map(m => ({ host: m.name, role: m.stateStr, health: m.health,
      lagSeconds: m.stateStr === "SECONDARY" ? (primary.optimeDate - m.optimeDate) / 1000 : null })) });
}
```

**Что показали 100 запросов.** В каждой серии 70 запросов относятся к электронике, ещё 30 поровну читают карточки двух книг на разных шардах. В изолированной тестовой коллекции из прироста `reads.ops` вычитаем вклад самого измерения по двум последовательным снимкам.

```javascript
const card = sku => db.products.findOne({ _id: sku });
const readOps = () => Object.fromEntries(load().map(r => [r.shard, Number(r.reads.ops)]));
function run100(electronics) {
  const control = readOps(), before = readOps();
  for (let i = 0; i < 70; i++) electronics(i);
  for (let i = 0; i < 30; i++) card(i % 2 ? "book-7" : "book-11");
  const after = readOps();
  return Object.fromEntries(Object.keys(after).map(shard => {
    const measurement = before[shard] - control[shard];
    return [shard, after[shard] - before[shard] - measurement];
  }));
}
run100(i => card(i % 2 ? "screen-1" : "phone-x"));
run100(() => card("phone-x"));
run100(() => db.products.find(catalog).sort({ price: 1 }).limit(20).toArray());
```

На локальном стенде MongoDB 8.0.40 получились следующие значения.

| Первые 70 запросов | Чтения на `shard1RS` | Чтения на `shard2RS` | Вывод |
| --- | ---: | ---: | --- |
| По 35 к `phone-x` и `screen-1` на разных шардах | 50 | 50 | Популярная категория совместима с равномерным распределением. |
| Все к `phone-x` | 85 | 15 | Один SKU концентрирует чтения. |
| Все к списку `catalog` | 85 | 85 | На 100 запросов приложения пришлось 170 обращений к шардам. |

## Как устранить дисбаланс

### 1. Дисбаланс объёма — автоматическая балансировка диапазонов

Для `products` используем штатный балансировщик. Он принимает решение о переносе диапазонов по объёму данных и ограничениям зон. `mode: "full"` означает, что он включён, а `inBalancerRound` показывает, идёт ли раунд сейчас. В MongoDB 8.0 перенос по объёму начинается при разнице от трёх размеров диапазона. Для стандартных 128 МиБ это 384 МиБ по одной коллекции. `balancerCompliant: true` может сопровождаться высокой нагрузкой на один SKU. Если разница сохраняется, проверяем `firstComplianceViolation`, разрешённые зоны, окно работы и ошибки миграции. [Балансировщик и порог миграции](https://www.mongodb.com/docs/v8.0/core/sharding-balancer-administration/) · [Состояние коллекции](https://www.mongodb.com/docs/v8.0/reference/command/balancercollectionstatus/)

```javascript
// После технических работ при выключенном балансировщике возобновляем его работу.
if (!sh.getBalancerState()) sh.startBalancer();
db.adminCommand({ configureCollectionBalancing: ns, enableBalancing: true });
db.getSiblingDB("config").changelog.find({ ns, what: "moveChunk.commit" },
  { _id: 0, time: 1, "details.from": 1, "details.to": 1 }).sort({ time: -1 }).limit(5);
```

**Воспроизводимая проверка по объёму.** В новой демонстрационной коллекции сначала запишем 1024 документа по 8 КиБ полезной нагрузки. При шардировании заполненной коллекции создаётся один начальный диапазон. Только для этой коллекции уменьшим размер диапазона до 1 МиБ, чтобы увидеть перенос на малом наборе данных. [Начальное размещение](https://www.mongodb.com/docs/v8.0/core/sharding-data-partitioning/) · [Настройки коллекции](https://www.mongodb.com/docs/v8.0/reference/command/configurecollectionbalancing/)

```javascript
const vol = db.volume_demo, volumeNs = vol.getFullName();
const payload = "x".repeat(8192);
vol.insertMany(Array.from({ length: 1024 }, (_, i) => ({ _id: "sku-" + i, payload })));
vol.createIndex({ _id: "hashed" });
sh.shardCollection(volumeNs, { _id: "hashed" });
owned(volumeNs);
db.adminCommand({ configureCollectionBalancing: volumeNs, chunkSize: 1, enableBalancing: true });
```

После раунда повторите `owned(volumeNs)` и `db.adminCommand({ balancerCollectionStatus: volumeNs })`. На стенде до включения порога все 1024 документа принадлежали `shard2RS`. После трёх автоматических миграций у `shard1RS` было 378 документов, у `shard2RS` — 646. Все 1024 документа сохранились, разница составила 2,10 МиБ при пороге 3 МиБ. В следующих прогонах конкретное размещение может отличаться.

### 2. Несколько горячих SKU на одном шарде — разнести часть спроса

Если объёмы близки, а разные популярные SKU случайно попали на один шард, предлагаем перед акцией назначать выбранному диапазону временную зону MongoDB. Внешний планировщик оценивает нагрузку по трассировкам. Для диапазона с `q` адресными чтениями в секунду он сравнивает ожидаемую нагрузку донора `Rд − q` и получателя `Rп + q`. При разной стоимости запросов учитывает также суммарное время их выполнения. Правило применяем, если максимум снижается, у получателя есть запас CPU и места на диске, а отставание реплик укладывается в обычный диапазон. Зона действует на часть хешей SKU. Штатный балансировщик сам переносит диапазон на подходящий шард. [Зоны для хешированного ключа](https://www.mongodb.com/docs/v8.0/core/zone-sharding/)

В примере по 35 запросов идут к `phone-x` и `tv-4k` на одном шарде. Остальные 30 по-прежнему поровну распределены между книгами. Для телевизора выделяем интервал `[h, h + 1)` в 64-битном пространстве хешей. В локальном примере получателем служит шард, на котором находится `screen-1`.

```javascript
const promo = i => card(i % 2 ? "tv-4k" : "phone-x");
run100(promo);
const targetOf = sku => plan(db.products.find({ _id: sku })).shards[0];
const recipient = targetOf("screen-1"), zone = db.getName() + "-promo-tv";
const h = convertShardKeyToHashed("tv-4k");
const lower = { _id: h }, upper = { _id: h.add(NumberLong("1")) };
sh.addShardToZone(recipient, zone);
sh.updateZoneKeyRange(ns, lower, upper, zone);
```

После раунда проверьте `targetOf("tv-4k")` и `targetOf("phone-x")` и повторите `run100(promo)`. На стенде телевизор перешёл на `shard2RS`, смартфон остался на `shard1RS`. При прежнем спросе распределение чтений изменилось с **85/15 до 50/50**. В эксплуатации планировщик проверяет действующие зоны, меняет один диапазон за раз и выдерживает 30 минут между изменениями. При ухудшении p95, росте очередей или лага он останавливает новые назначения. После акции снимаем ограничение. Дальнейшее размещение снова определяет балансировщик. [Снятие диапазона с зоны](https://www.mongodb.com/docs/v8.0/reference/method/sh.removerangefromzone/)

```javascript
sh.removeRangeFromZone(ns, lower, upper);
sh.removeShardFromZone(recipient, zone);
```

### 3. Один горячий документ или повторяющийся листинг — сократить нагрузку

| Что видно в метриках | Действие | Как проверить результат |
| --- | --- | --- |
| Читают одну карточку или одну страницу категории | Добавить кеширование каталога в Redis, который на стенде уже используется для `/{collection_name}/users`. Для списка ключ включает категорию, ценовой фильтр, сортировку и страницу. Для карточки — SKU. Популярные страницы прогреть до акции, задать короткий TTL с разбросом и объединять одновременные промахи. Изменение товара инвалидирует затронутые записи. | При прежнем числе запросов к API растёт доля попаданий, падают чтения `products` и p95. Цену и остаток при оформлении проверяет MongoDB. |
| Конфликты при списании одного SKU | Перенос документа меняет владельца, все записи по этому SKU продолжат сходиться к нему. Если конфликт остаётся узким местом, выделить остатки в документы по SKU и складу. Если узким местом останется один склад, разделить его доступный запас на квоты. Например, для документов `inventory` использовать `_id` из SKU, склада и номера квоты и шард-ключ `{ _id: "hashed" }`. Сумма квот равна доступному остатку склада. Списание использует условие `остаток ≥ количество` и атомарное уменьшение в транзакции заказа. | Под исходной нагрузкой снижаются конфликты и p95 оформления. Параллельные покупки сохраняют неотрицательные остатки, повтор заказа сохраняет прежний результат. |
| Обе PRIMARY насыщены даже после настройки индекса и кеша | Заранее добавить шард с собственным набором реплик. После регистрации штатный балансировщик распределяет подходящие диапазоны на новый шард. Если на фактической старой коллекции ключом оказалась одна `category`, спланировать `reshardCollection` на `{ _id: "hashed" }` по модели задания 7. | Повторить профиль распродажи. Сверить запас CPU и диска, p95/p99 API, ошибки и отставание реплик до и после при сопоставимом числе запросов. |

Перед следующей акцией прогоняем все три профиля спроса из таблицы и сценарий конкурентного списания одного SKU. Инцидент считаем закрытым, когда при сопоставимом трафике p95 возвращается в целевой диапазон, доля ошибок приходит к обычному уровню, очереди и отставание реплик стабильны не менее 10 минут.
