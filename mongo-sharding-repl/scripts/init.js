const configServer = {
  _id: "configRS",
  configsvr: true,
  members: [{ _id: 0, host: "configSrv:27019" }],
};
const shards = [
  {
    _id: "shard1RS",
    members: [
      { _id: 0, host: "shard1-1:27018" },
      { _id: 1, host: "shard1-2:27018" },
      { _id: 2, host: "shard1-3:27018" },
    ],
  },
  {
    _id: "shard2RS",
    members: [
      { _id: 0, host: "shard2-1:27018" },
      { _id: 1, host: "shard2-2:27018" },
      { _id: 2, host: "shard2-3:27018" },
    ],
  },
];

function memberHosts(replicaSet) {
  return replicaSet.members.map(member => member.host).join(",");
}

function waitForAdmin(host, options = "") {
  const uri = `mongodb://${host}/?serverSelectionTimeoutMS=2000${options}`;
  const deadline = Date.now() + 60000;
  while (true) {
    try {
      const admin = new Mongo(uri).getDB("admin");
      admin.runCommand({ ping: 1 });
      return admin;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      sleep(500);
    }
  }
}

for (const replicaSet of [configServer, ...shards]) {
  const host = replicaSet.members[0].host;
  const admin = waitForAdmin(host, "&directConnection=true");
  if (!admin.runCommand({ hello: 1 }).setName) {
    for (const member of replicaSet.members.slice(1)) {
      waitForAdmin(member.host, "&directConnection=true");
    }
    admin.runCommand({ replSetInitiate: replicaSet });
  }
  // Подключение по имени набора дожидается выбора PRIMARY.
  waitForAdmin(memberHosts(replicaSet), "&replicaSet=" + replicaSet._id);
}

const admin = waitForAdmin("mongos:27017");
for (const shard of shards) {
  admin.runCommand({ addShard: `${shard._id}/${memberHosts(shard)}` });
}
admin.runCommand({ shardCollection: "somedb.helloDoc", key: { name: "hashed" } });

const users = admin.getSiblingDB("somedb").helloDoc;
const operations = Array.from({ length: 1000 }, (_, age) => ({
  updateOne: {
    filter: { _id: `seed-${age}`, name: `ly${age}` },
    update: { $setOnInsert: { age } },
    upsert: true,
  },
}));
users.bulkWrite(operations, { ordered: false });
print("В somedb.helloDoc " + users.countDocuments({}) + " документов.");
