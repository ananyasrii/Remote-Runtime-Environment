const test = require("node:test");
const assert = require("node:assert");

const API = "http://localhost:4000";

// Same as: curl -X POST localhost:4000/execute -d '{...}'
async function submit(code, problemId = 1) {
  const res = await fetch(`${API}/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ problemId, code }),
  });
  return { httpStatus: res.status, body: await res.json() };
}

// Same as: curl localhost:4000/execute/<jobId>, again and again until it's done
async function waitForResult(jobId) {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${API}/execute/${jobId}`);
    const body = await res.json();
    if (body.status !== "QUEUED" && body.status !== "RUNNING") return body;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("No result after 30 seconds. Is the worker running?");
}

const cases = [
  {
    name: "correct code",
    code: `#include <iostream>
int main(){ int a,b; std::cin>>a>>b; std::cout<<a+b; }`,
    expected: "ACCEPTED",
  },
  {
    name: "wrong answer",
    code: `#include <iostream>
int main(){ std::cout<<-1; }`,
    expected: "WRONG_ANSWER",
  },
  {
    name: "compile error",
    code: `int main(){ return }`,
    expected: "COMPILATION_ERROR",
  },
  {
    name: "crash",
    code: `int main(){ int* p = nullptr; *p = 1; }`,
    expected: "RUNTIME_ERROR",
  },
  {
    name: "infinite loop",
    code: `int main(){ while(1); }`,
    expected: "TIME_LIMIT_EXCEEDED",
  },
  {
    name: "memory bomb",
    code: `#include <vector>
int main(){ std::vector<char> v; while(1) v.resize(v.size()+(1<<20), 1); }`,
    expected: "MEMORY_LIMIT_EXCEEDED",
  },
  {
    name: "fork bomb",
    code: `#include <unistd.h>
int main(){ while(1) fork(); }`,
    expected: "TIME_LIMIT_EXCEEDED",
  },
  {
    name: "ignore SIGTERM",
    code: `#include <csignal>
int main(){ signal(SIGTERM, SIG_IGN); while(1); }`,
    expected: "TIME_LIMIT_EXCEEDED",
  },
  {
    name: "output flood",
    code: `#include <cstdio>
int main(){ while(1) puts("x"); }`,
    expected: "TIME_LIMIT_EXCEEDED", // change to OUTPUT_LIMIT_EXCEEDED after Step 3
  },
];

for (const c of cases) {
  test(`${c.name} gives ${c.expected}`, async () => {
    const { body } = await submit(c.code);
    const result = await waitForResult(body.jobId);
    assert.strictEqual(result.status, c.expected);
  });
}

test("a bad problemId does not show database errors", async () => {
  const { httpStatus, body } = await submit("int main(){}", "abc");
  assert.strictEqual(httpStatus, 500);
  assert.doesNotMatch(body.error, /bigint|syntax/);
});