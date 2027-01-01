const test = require("node:test");
const assert = require("node:assert");

const API = "http://localhost:4000";


async function submit(code, problemId = 1) {
  const res = await fetch(`${API}/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ problemId, code }),
  });
  return { httpStatus: res.status, body: await res.json() };
}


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
    expected: "OUTPUT_LIMIT_EXCEEDED", 
  },
  {
  name: "bits/stdc++.h",
  code: `#include <bits/stdc++.h>
using namespace std;
int main(){ int a,b; cin>>a>>b; cout<<a+b; }`,
  expected: "ACCEPTED",
},
];

for (const c of cases) {
  test(`${c.name} gives ${c.expected}`, async () => {
    const { body } = await submit(c.code);
    const result = await waitForResult(body.jobId);
    assert.strictEqual(result.status, c.expected);
  });
}

const badRequests = [
  { name: "text problemId", code: "int main(){}", problemId: "abc" },
  { name: "empty code", code: "   ", problemId: 1 },
  { name: "code over 64 KB", code: "x".repeat(65 * 1024), problemId: 1 },
];

for (const b of badRequests) {
  test(`${b.name} gives 400`, async () => {
    const { httpStatus, body } = await submit(b.code, b.problemId);
    assert.strictEqual(httpStatus, 400);
    assert.strictEqual(body.status, "INVALID_REQUEST");
  });
}