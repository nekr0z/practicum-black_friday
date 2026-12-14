# «Мобильный мир» · шардирование коллекций магазина

| Коллекция | Шард-ключ | Запрос, который попадает на один шард | Цена выбора |
| --- | --- | --- | --- |
| `products` | `{ _id: "hashed" }` | Карточка товара и списание остатка по SKU | Поиск по категории и цене опрашивает все шарды. |
| `orders` | `{ user_id: "hashed" }` | История клиента и статус его заказа по паре `user_id`, `_id` | Для поиска только по номеру заказа `mongos` опрашивает все шарды. |
| `carts` | `{ owner_key: "hashed" }` | Активная корзина по идентификатору пользователя или гостевой сессии, дополненному ключом владельца | При входе гостевая и пользовательская корзины могут оказаться на разных шардах. |

## Схема документов

`order_item` и `cart_item` обозначают элементы вложенных массивов `items`. Оба хранят ссылку на `products._id`. Корзина хранит желаемое количество, а заказ фиксирует также цену на момент оформления.

```mermaid
erDiagram
    orders ||--|{ order_item : "содержит"
    carts ||--o{ cart_item : "содержит"
    products ||..o{ order_item : "товар заказа"
    products ||..o{ cart_item : "товар корзины"

    products {
        string _id PK "SKU товара"
        string name
        string category
        long price "копейки"
        object stock "код геозоны и остаток в штуках"
        object attributes "цвет, размер и другие свойства"
    }
    orders {
        uuid _id PK "номер заказа"
        string user_id
        date created_at
        array items
        string status
        long total "копейки"
        string geo_zone
    }
    order_item {
        string product_id FK
        int quantity
        long unit_price "копейки за единицу"
    }
    carts {
        uuid _id PK
        string owner_key
        string user_id "для пользователя"
        string session_id "для гостя"
        array items
        string status "active, ordered, abandoned"
        date created_at
        date updated_at
        date expires_at
    }
    cart_item {
        string product_id FK
        int quantity
    }
```

Сервис выдаёт корзине UUID и использует его как номер заказа при оформлении. Одна корзина даёт один заказ. Для `carts` и `orders` сервис отвечает за глобальную уникальность UUID. Индекс `_id` у этих коллекций проверяет уникальность в пределах шарда. Цены и суммы хранятся в целых копейках типа BSON `long`, время — в BSON `date`. Остатки целочисленные и могут равняться нулю. Каждая позиция корзины или заказа содержит один SKU и положительное целое количество. [Уникальные индексы в шардированной коллекции](https://www.mongodb.com/docs/v8.0/core/sharding-shard-key-indexes/)

## Почему выбраны эти ключи

**Товары.** SKU уникален и сохраняется при смене цены или категории. Хеш распределяет записи разных товаров по шардам даже при последовательной нумерации SKU. Все остатки одного SKU лежат в его документе. При покупке в Москве сервис меняет только `stock.MSK`. У товара сразу несколько геозон наличия, а остаток каждой зоны меняется при покупках. Индекс `{ category: 1, price: 1 }` помогает каждому шарду найти товары в заданном интервале и выдать их по цене. Диапазонный ключ по категории и цене помог бы каталогу, но при каждой смене цены менялся бы шард-ключ, а по одному SKU пришлось бы искать товар на нескольких шардах. Во время распродажи записи по одному особенно популярному SKU по-прежнему конкурируют за один документ.

**Заказы.** Покупателей много, а сервис знает `user_id` при создании заказа и чтении истории. Хеш клиента распределяет покупателей между шардами и сохраняет всю историю одного клиента на одном шарде. Индекс `{ user_id: 1, created_at: -1, _id: -1 }` отдаёт последние заказы в устойчивом порядке. Хеш номера заказа ускорил бы поиск по одному номеру, но рассредоточил бы историю клиента. Диапазон по времени направлял бы новые заказы в конец одного диапазона. У геозоны и статуса мало значений, причём число заказов по регионам различается. Геозона заказа определяет, откуда списать товары всех его категорий. Очень крупный клиент может создать повышенную нагрузку на свой шард.

**Корзины.** Сервис записывает ровно одно из полей `user_id` и `session_id` и выводит из него неизменяемую строку `owner_key`. Префикс `u:` обозначает пользователя, `s:` — сессию. Например, `u:42` и `s:42` принадлежат разным владельцам. При каждом чтении и изменении сервис добавляет этот ключ к исходному фильтру. Фильтр только по `user_id` или `session_id` и статусу опросил бы все шарды. Хеш распределяет оба типа владельцев по шардам. Один `user_id` собрал бы гостевые корзины под пустым ключом, а один `session_id` дал бы тот же эффект для покупателей. Хеш `_id` подходит для известной корзины, но при первом посещении клиент знает только свой идентификатор или сессию. При входе содержимое переносится в пользовательскую корзину, а гостевая переходит в `abandoned` с прежним владельцем. [Выбор шард-ключа](https://www.mongodb.com/docs/v8.0/core/sharding-choose-a-shard-key/) · [Маршрутизация запросов](https://www.mongodb.com/docs/v8.0/core/sharded-cluster-query-router/)

## Проверка на стенде

В каталоге `sharding-repl-cache` запустите стенд по его README и откройте `mongosh` через маршрутизатор. Примеры рассчитаны на пустую базу `shop_task7`. Блоки JavaScript выполняются по порядку в одной сессии. [Инструкция по запуску стенда](../sharding-repl-cache/README.md)

```sh
docker compose exec mongos mongosh shop_task7
```

### Шардирование и индексы

```javascript
const ns = db.getName();
sh.shardCollection(ns + ".products", { _id: "hashed" });
sh.shardCollection(ns + ".orders", { user_id: "hashed" });
sh.shardCollection(ns + ".carts", { owner_key: "hashed" });

db.products.createIndex({ category: 1, price: 1 });
db.orders.createIndex({ user_id: 1, created_at: -1, _id: -1 });
db.carts.createIndex({ owner_key: 1, status: 1 }, {
  unique: true, partialFilterExpression: { status: "active" }
});
db.carts.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 });
```

Для пустых коллекций `sh.shardCollection` создаёт индексы шард-ключей. Дополнительный обычный уникальный индекс разрешает каждому владельцу одну активную корзину и любое число закрытых. Для примера выбрано 30 дней хранения после изменения корзины. TTL удаляет документ фоново, поэтому рабочие запросы проверяют и `status`, и `expires_at`. [Индексы шард-ключа](https://www.mongodb.com/docs/v8.0/core/sharding-shard-key-indexes/) · [TTL-индексы](https://www.mongodb.com/docs/v8.0/core/index-ttl/)

### Товары и каталог

```javascript
db.products.insertMany([
  { _id: "phone-x", name: "Смартфон X", category: "Электроника",
    price: NumberLong("4299000"), stock: { MSK: 12, EKB: 50, KGD: 30 },
    attributes: { color: "чёрный", size: "6,1 дюйма" } },
  { _id: "book-7", name: "Атлас России", category: "Книги",
    price: NumberLong("75000"), stock: { MSK: 5, EKB: 3 },
    attributes: { size: "A5" } }
]);

db.products.findOne({ _id: "phone-x" });
db.products.find({ category: "Электроника", price: { $gte: 4000000, $lte: 4500000 } })
  .sort({ price: 1 });
```

### Создание, получение и изменение корзины

При первом посещении сервис создаёт пустую корзину. Перед созданием он освобождает место в уникальном индексе, если срок прежней активной корзины уже истёк. При одновременных запросах на создание оба используют один `owner_key`. Если один получает ошибку дубликата `E11000`, он повторно читает активную корзину этого владельца.

```javascript
const userId = "42", sessionId = "web-19";
const user = { user_id: userId, owner_key: "u:" + userId };
const guest = { session_id: sessionId, owner_key: "s:" + sessionId };
const expires = now => new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
const active = (owner, now = new Date()) => ({
  ...owner, status: "active", expires_at: { $gt: now }
});

function openCart(owner) {
  const now = new Date();
  db.carts.updateOne({ ...owner, status: "active", expires_at: { $lte: now } },
    { $set: { status: "abandoned", updated_at: now } });
  try {
    return db.carts.findOneAndUpdate(active(owner, now), {
      $setOnInsert: { _id: UUID(), items: [], created_at: now, updated_at: now, expires_at: expires(now) }
    }, { upsert: true, returnDocument: "after" });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const current = db.carts.findOne(active(owner));
    if (!current) throw error;
    return current;
  }
}

const guestCart = openCart(guest), userCart = openCart(user);
db.carts.findOne(active(guest));
db.carts.findOne(active(user));
```

Одна операция добавляет SKU или заменяет его количество. Она сохраняет остальные позиции, включая изменения параллельных запросов к другим товарам. Удаление выполняется через `$pull`.

```javascript
function setQuantity(owner, sku, quantity) {
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 2147483647)
    throw Error("Количество должно быть положительным Int32");
  const now = new Date();
  const others = { $filter: {
    input: "$items", as: "item", cond: { $ne: ["$$item.product_id", { $literal: sku }] }
  } };
  return db.carts.updateOne(active(owner, now), [{ $set: {
    items: { $concatArrays: [others, { $literal: [{ product_id: sku, quantity: Int32(quantity) }] }] },
    updated_at: now, expires_at: expires(now)
  } }]);
}

setQuantity(guest, "book-7", 2);
setQuantity(guest, "book-7", 1);
setQuantity(guest, "phone-x", 1);
setQuantity(user, "phone-x", 1);
setQuantity(user, "book-7", 1);
const editTime = new Date();
db.carts.updateOne(active(user, editTime), {
  $pull: { items: { product_id: "book-7" } },
  $set: { updated_at: editTime, expires_at: expires(editTime) }
});
```

### Слияние при входе

Сервис открывает пользовательскую корзину и передаёт в транзакцию идентификаторы обеих корзин. Для одинаковых SKU он складывает количества. Изменение пользовательской корзины и перевод гостевой в `abandoned` фиксируются вместе. Повтор с тем же идентификатором гостевой корзины сохраняет результат первого слияния. Если пользователь успел оформить целевую корзину, сервис открывает новую и повторяет слияние.

```javascript
const session = db.getMongo().startSession();
const tx = session.getDatabase(ns);
const options = { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } };

function mergeCarts(guestId, targetId) {
  return session.withTransaction(() => {
    const now = new Date();
    const sourceFilter = { ...active(guest, now), _id: guestId };
    const targetFilter = { ...active(user, now), _id: targetId };
    const source = tx.carts.findOne(sourceFilter);
    if (!source) return;
    const target = tx.carts.findOne(targetFilter);
    if (!target) throw Error("Откройте активную корзину пользователя");

    const totals = new Map();
    for (const item of [...target.items, ...source.items]) {
      const count = (totals.get(item.product_id) || 0) + Number(item.quantity);
      if (count > 2147483647) throw Error("Суммарное количество превышает Int32");
      totals.set(item.product_id, count);
    }
    const items = Array.from(totals, ([product_id, count]) => ({ product_id, quantity: Int32(count) }));
    const dates = { updated_at: now, expires_at: expires(now) };
    tx.carts.updateOne(targetFilter, { $set: { ...dates, items } });
    tx.carts.updateOne(sourceFilter, { $set: { ...dates, status: "abandoned" } });
  }, options);
}

mergeCarts(guestCart._id, userCart._id);
```

### Заказ и списание остатков

Одна транзакция списывает все позиции выбранной геозоны, создаёт заказ и переводит корзину в `ordered`. Код геозоны сервис берёт из справочника зон доставки. Для каждого SKU маршрутизатор находит один шард, а условие `$gte` и уменьшение остатка входят в одну запись. Цена берётся из того же документа товара. Если хотя бы одной позиции не хватает, исключение отменяет и предыдущие списания. Если товары, заказ и корзина лежат на разных шардах, к стоимости оформления добавляется межшардовая фиксация транзакции. При повторном оформлении той же корзины сервис возвращает существующий заказ. [Транзакции в шардированном кластере](https://www.mongodb.com/docs/v8.0/core/transactions/)

```javascript
function checkout(cartId, zone) {
  return session.withTransaction(() => {
    const orderKey = { _id: cartId, user_id: userId };
    const existing = tx.orders.findOne(orderKey);
    if (existing) return existing._id;
    const now = new Date();
    const cartFilter = { ...active(user, now), _id: cartId };
    const cart = tx.carts.findOne(cartFilter);
    if (!cart || !cart.items.length) throw Error("Нужна активная корзина с товарами");

    const stockField = "stock." + zone;
    const items = [];
    let total = 0n;
    for (const { product_id, quantity } of cart.items) {
      const product = tx.products.findOneAndUpdate(
        { _id: product_id, [stockField]: { $gte: quantity } },
        { $inc: { [stockField]: -Number(quantity) } },
        { projection: { price: 1 }, returnDocument: "before" }
      );
      if (!product) throw Error("Недостаточный остаток: " + product_id);
      items.push({ product_id, quantity, unit_price: product.price });
      total += BigInt(product.price.toString()) * BigInt(quantity);
    }
    if (total > 9223372036854775807n) throw Error("Сумма превышает BSON long");
    tx.orders.insertOne({ ...orderKey, created_at: now, items, status: "created",
      total: NumberLong(total.toString()), geo_zone: zone });
    tx.carts.updateOne(cartFilter, { $set: { status: "ordered", updated_at: now, expires_at: expires(now) } });
    return cartId;
  }, options);
}

const orderId = checkout(userCart._id, "MSK");
db.orders.find({ user_id: userId }).sort({ created_at: -1, _id: -1 }).limit(20);
db.orders.findOne({ user_id: userId, _id: orderId }, { status: 1, total: 1 });
db.products.findOne({ _id: "phone-x" }, { stock: 1 });
session.endSession();
```

В результате гостевая корзина получает статус `abandoned`, пользовательская корзина — `ordered`. Заказ в Москве содержит два смартфона и один атлас на **86 730 ₽** (`8673000` копеек). Остаток смартфонов в Москве снижается с 12 до 10, в Екатеринбурге остаётся 50, в Калининграде — 30.

На двух шардах MongoDB 8.0.40 проверены и повторные операции. Повтор слияния сохранил количество товаров, а повтор оформления вернул тот же заказ. В отдельной покупке на второй позиции запросили пять атласов при остатке четыре. Корзина осталась активной, число заказов и остаток первого товара сохранились.

### Проверка маршрутизации

Сравните имена шардов в планах запросов. У карточки, истории и каждой активной корзины будет по одному шарду. Для выборки по категории и цене на этом стенде будет два шарда.

```javascript
const shardNames = cursor => cursor.explain().queryPlanner.winningPlan.shards.map(s => s.shardName);
shardNames(db.products.find({ _id: "phone-x" }));
shardNames(db.orders.find({ user_id: userId }).sort({ created_at: -1, _id: -1 }));
shardNames(db.carts.find(active(guest)));
shardNames(db.carts.find(active(user)));
shardNames(db.products.find({ category: "Электроника", price: { $gte: 4000000, $lte: 4500000 } }));
```
