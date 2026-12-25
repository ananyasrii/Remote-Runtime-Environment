const { Queue } = require("bullmq");
const config = require("./config");

const redisConnection = config.redis;
const executionQueue = new Queue("execution", { connection: redisConnection });

module.exports = { redisConnection, executionQueue };