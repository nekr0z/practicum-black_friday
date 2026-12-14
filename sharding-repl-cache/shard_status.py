"""Дополнительные счётчики шардов для API из образа kazhem/pymongo_api:1.0.0."""

from app import app, client, db, root


async def shard_status():
    status = await root()
    shards = status["shards"] or {}
    replicas = {
        name: len(hosts.split("/", 1)[-1].split(","))
        for name, hosts in shards.items()
    }
    status["replicas_per_shard"] = replicas
    status["replica_count"] = sum(replicas.values())

    if shards:
        collections = status["collections"]
        namespaces = [db[name].full_name for name in collections]
        distribution = client.admin.aggregate([
            {"$shardedDataDistribution": {}},
            {"$match": {"ns": {"$in": namespaces}}},
        ])
        async for stats in distribution:
            name = stats["ns"].split(".", 1)[1]
            counts = dict.fromkeys(shards, 0)
            for shard in stats["shards"]:
                counts[shard["shardName"]] = shard["numOwnedDocuments"]
            collections[name]["documents_per_shard"] = counts

    return status


# Сохраняем приложение, обработчики пользователей и инициализацию Redis из образа.
root_route = next(route for route in app.routes if getattr(route, "endpoint", None) is root)
app.routes.remove(root_route)
app.add_api_route("/", shard_status, methods=["GET"], name=root_route.name)
