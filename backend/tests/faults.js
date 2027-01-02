const assert = require("node:assert");
const { execSync } = require("node:child_process");

const API = "http://localhost:4000";
const COUNT = 10;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const code = `#include <iostream>
int main(){ int a,b; std::cin>>a>>b; std::cout<<a+b; }`;

async function getResult(jobId) {
  const res = await fetch(`${API}/execute/${jobId}`);
  return res.json();
}

async function main() {
  const jobIds = [];
  for (let i = 0; i < COUNT; i++) {
    const res = await fetch(`${API}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ problemId: 1, code }),
    });
    assert.strictEqual(res.status, 200);
    jobIds.push((await res.json()).jobId);
  }

  
  while (true) {
    const results = await Promise.all(jobIds.map(getResult));
    if (results.some((r) => r.status === "RUNNING")) break;
    await sleep(50);
  }

  console.log("Killing the worker");
  execSync("docker kill judge-worker");
  await sleep(2000);
  execSync("docker start judge-worker");
  console.log("Worker started again, waiting for results");

  const deadline = Date.now() + 180 * 1000;
  let results;
  do {
    await sleep(1000);
    results = await Promise.all(jobIds.map(getResult));
  } while (results.some((r) => !r.completedAt) && Date.now() < deadline);

  for (const r of results) {
    const tests = r.results.map((t) => t.test_case_id);
    assert.strictEqual(r.status, "ACCEPTED", `${r.jobId} is ${r.status}`);
    assert.strictEqual(new Set(tests).size, tests.length, "duplicate results");
    assert.strictEqual(tests.length, 3);
  }
  console.log(`All ${COUNT} submissions finished, with no lost or duplicate results`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});