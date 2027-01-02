const { Worker } = require("bullmq");
const { redisConnection } = require("./queue");
const { judgeSubmission } = require("./judge");
const { runMaintenance } = require("./maintenance");
const worker = new Worker("execution", judgeSubmission, {
  connection: redisConnection,
  concurrency: 3,
});

worker.on("ready", () => console.log("Worker waiting for jobs"));
worker.on("error", (err) => console.error("Worker error:", err.message));
worker.on("stalled", (jobId) => console.warn(`Job ${jobId} stalled, running it again`));
worker.on("failed", (job, err) => console.error(`Job ${job?.id} failed:`, err.message));
runMaintenance();
const maintenanceTimer = setInterval(runMaintenance, 60 * 1000);
async function shutdown() {
  clearInterval(maintenanceTimer);
  console.log("Worker shutting down...");
  await worker.close();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);