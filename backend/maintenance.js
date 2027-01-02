const { execFile } = require("child_process");
const { promisify } = require("util");
const db = require("./db");
const { executionQueue } = require("./queue");
const run = promisify(execFile);
const MAX_SANDBOX_AGE_MS = 10 * 60 * 1000;
async function removeOldSandboxes() {
  const { stdout } = await run("docker", [
    "ps", "-a",
    "--filter", "label=judge=1",
    "--format", '{{.Names}} {{.Label "judge.started"}}',
  ]);
  for (const line of stdout.split("\n").filter(Boolean)) {
    const [name, started] = line.split(" ");
    if (Date.now() - Number(started) > MAX_SANDBOX_AGE_MS) {
      console.log(`Removing old sandbox ${name}`);
      await run("docker", ["rm", "-f", name]);
    }
  }
}
async function failLostSubmissions() {
  const { rows } = await db.query(
    `SELECT id, job_id FROM submissions
     WHERE completed_at IS NULL
       AND created_at < CURRENT_TIMESTAMP - INTERVAL '5 minutes'`
  );
  for (const { id, job_id } of rows) {
    const state = await executionQueue.getJobState(job_id);
    if (!["unknown", "failed", "completed"].includes(state)) continue;

    console.log(`Submission ${id} has no active job, marking SERVER_ERROR`);
    await db.query(
      `UPDATE submissions
       SET status = 'SERVER_ERROR', completed_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND completed_at IS NULL`,
      [id]
    );
  }
}
async function runMaintenance() {
  try {
    await removeOldSandboxes();
    await failLostSubmissions();
  } catch (error) {
    console.error("Maintenance failed:", error.message);
  }
}
module.exports = { runMaintenance };