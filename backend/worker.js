const { Worker } = require("bullmq");
const { redisConnection } = require("./queue");
const { judgeSubmission } = require("./judge");

const worker = new Worker("execution", judgeSubmission, {
  connection: redisConnection,
  concurrency: 3,
});

worker.on("ready", () => console.log("Worker waiting for jobs"));
worker.on("failed", (job, err) => console.error(`Job ${job?.id} failed:`, err.message));

async function shutdown() {
  console.log("Worker shutting down...");
  await worker.close();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);