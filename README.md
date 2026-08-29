# Remote Runtime Environment

A backend-only remote code execution system designed for a speed-coding environment.

The system accepts C++ submissions, processes them asynchronously through a queue, compiles and executes them inside an isolated Docker sandbox, evaluates them against problem test cases, and stores the results in PostgreSQL.

The design focuses on four things:

* safe execution of untrusted code
* deterministic results
* asynchronous and scalable execution
* reproducible infrastructure

---

## Overview

A participant submits source code for a problem. The API stores the submission in PostgreSQL and places a job in a Redis-backed BullMQ queue.

A worker consumes the job, retrieves the submission and problem configuration from PostgreSQL, creates an isolated Docker container, compiles the code, executes the test cases, stores the results, and removes the execution container.

The API remains responsive because code execution does not happen inside the HTTP request.

```text
Participant
     |
     v
+-------------+
| Express API |
+------+------+ 
       |
       +--------------------+
       |                    |
       v                    v
+--------------+     +--------------+
| PostgreSQL   |     | Redis/BullMQ |
+--------------+     +------+-------+
                              |
                              v
                       +-------------+
                       |   Worker    |
                       +------+------+
                              |
                              v
                       +-------------+
                       |    Docker   |
                       |   Sandbox   |
                       +------+------+
                              |
                              v
                    Compile + Execute
                              |
                              v
                       PostgreSQL
```

---

## System Architecture

The system is divided into independent responsibilities.

```text
                         +-------------------+
                         |       Client      |
                         +---------+---------+
                                   |
                                   | HTTP
                                   v
                         +-------------------+
                         |   Express API     |
                         +----+---------+----+
                              |         |
                       DB     |         | Queue job
                              |         |
                              v         v
                     +-----------+   +-----------+
                     | PostgreSQL|   | Redis     |
                     +-----------+   | / BullMQ  |
                                    +-----+-----+
                                          |
                                          v
                                    +-----------+
                                    |  Worker   |
                                    +-----+-----+
                                          |
                                          v
                                    +-----------+
                                    |  Docker   |
                                    |  Sandbox  |
                                    +-----+-----+
                                          |
                                          v
                                    +-----------+
                                    |   GCC     |
                                    +-----+-----+
                                          |
                                          v
                                    Test Cases
                                          |
                                          v
                                    PostgreSQL
```

### Data Flow

```text
POST /execute
      |
      v
Validate problem
      |
      v
Create submission in PostgreSQL
      |
      v
Add submissionId to BullMQ
      |
      v
Worker receives job
      |
      v
Read submission from PostgreSQL
      |
      v
Read problem configuration
      |
      v
Read test cases
      |
      v
Create sandbox
      |
      v
Compile source code
      |
      v
Execute test cases
      |
      v
Store test_results
      |
      v
Update submission status
      |
      v
GET /execute/:jobId
```

---

## Submission Lifecycle

```text
                    +---------+
                    | QUEUED  |
                    +----+----+
                         |
                         v
                    +---------+
                    | RUNNING |
                    +----+----+
                         |
          +--------------+--------------+
          |              |              |
          v              v              v
      ACCEPTED     WRONG_ANSWER   RUNTIME_ERROR
                         |
          +--------------+--------------+
          |
          v
  Other terminal states:
  COMPILATION_ERROR
  TIME_LIMIT_EXCEEDED
  MEMORY_LIMIT_EXCEEDED
  SERVER_ERROR
```

A submission is persistent in PostgreSQL regardless of whether execution succeeds or fails.

---

## Why Execution Is Asynchronous

Compilation and execution are potentially expensive operations. A participant can also submit an infinite loop or a program that consumes excessive memory.

Executing code directly inside the HTTP request would keep the API process busy and reduce its ability to handle new submissions.

Instead, the API only creates the job:

```text
Client
  |
  | POST /execute
  v
API
  |
  | create submission
  v
PostgreSQL
  |
  | submissionId
  v
BullMQ
  |
  v
Worker
```

The API can then return immediately:

```json
{
  "jobId": "submission-...",
  "submissionId": "1",
  "problemId": "1",
  "status": "QUEUED"
}
```

The client can later retrieve the result using:

```http
GET /execute/:jobId
```

---

## Queue and Worker Architecture

BullMQ uses Redis as the queue backend.

The current worker is configured with:

```js
concurrency: 3
```

This allows one worker process to execute multiple jobs concurrently.

The architecture can also be expanded to multiple worker processes:

```text
                       Redis
                         |
             +-----------+-----------+
             |           |           |
             v           v           v
         Worker 1    Worker 2    Worker 3
             |           |           |
             v           v           v
          Sandbox     Sandbox     Sandbox
```

This makes the execution layer independently scalable from the API.

A burst of submissions can wait in Redis instead of overwhelming the API process.

---

# Execution Sandbox

Every submission receives its own Docker container.

The same container is reused across all test cases for that submission.

```text
Submission
    |
    v
+-----------------------+
| Docker Sandbox        |
|                       |
| submission.cpp        |
| compiled program      |
|                       |
| Test 1                |
| Test 2                |
| Test 3                |
+-----------------------+
    |
    v
Destroyed
```

The program is compiled once and then executed against the test cases sequentially.

This is more efficient than creating a new container and compiling the program for every test case.

---

## Docker Security Controls

Submitted code is treated as untrusted.

The sandbox is created with:

```text
--memory <problem memory limit>
--cpus 0.5
--pids-limit 64
--network none
--cap-drop ALL
--security-opt no-new-privileges
```

```text
                 Untrusted Submission
                         |
                         v
                +------------------+
                | Docker Sandbox  |
                +------------------+
                  |      |      |
                  |      |      |
                  v      v      v
                CPU    Memory   PIDs
               limit    limit   limit
                  |
                  +---- Network disabled
                  |
                  +---- Capabilities dropped
                  |
                  +---- No privilege escalation
```

### Network Isolation

The container uses:

```text
--network none
```

so submitted programs cannot make network requests.

```text
Submitted Program
       |
       v
Docker Sandbox
       |
       X
   Internet
```

### Capability Restrictions

All Linux capabilities are removed:

```text
--cap-drop ALL
```

and privilege escalation is disabled:

```text
--security-opt no-new-privileges
```

This reduces the privileges available to the submitted process.

### Process Limits

The container uses:

```text
--pids-limit 64
```

to restrict process/thread creation.

This prevents a submission from creating an unrestricted number of processes.

---

# Time Limits

Each problem contains its own execution limit:

```text
time_limit_ms
```

The worker uses this configuration when executing the program.

```text
             Start Program
                   |
                   v
          +-----------------+
          | Time Limit      |
          +--------+--------+
                   |
            +------+------+
            |             |
          within        exceeds
            |             |
            v             v
         Continue    TIME_LIMIT_EXCEEDED
```

An additional small Node.js-side grace period accounts for process/command overhead.

---

# Memory Limits

Each problem also specifies:

```text
memory_limit_mb
```

Docker enforces the memory limit at the container level.

```text
Program
   |
   v
Docker memory limit
   |
   +---- within limit → continue
   |
   +---- OOM killed → MEMORY_LIMIT_EXCEEDED
```

The worker checks Docker's `OOMKilled` state to distinguish memory-limit failures from normal runtime errors.

---

# Compilation

Compilation occurs before test execution.

```text
                 Source Code
                      |
                      v
                 +---------+
                 |   GCC   |
                 +----+----+
                      |
              +-------+-------+
              |               |
           success          failure
              |               |
              v               v
          executable    COMPILATION_ERROR
```

The C++ runtime image uses a pinned compiler:

```dockerfile
FROM gcc:14.2.0-bookworm
```

Pinning the compiler image avoids relying on the changing `latest` tag.

---

# Test Case Evaluation

Test cases are stored in PostgreSQL:

```text
test_cases
-----------
id
problem_id
input
expected_output
is_hidden
created_at
```

For each test case:

```text
Input
  |
  v
Program
  |
  v
Actual Output
  |
  v
Compare with expected_output
  |
  +---- equal ----> ACCEPTED
  |
  +---- different -> WRONG_ANSWER
```

Test execution stops at the first failed test.

For example:

```text
Test 1 → ACCEPTED
Test 2 → WRONG_ANSWER
Test 3 → not executed
```

This avoids unnecessary execution.

---

# Verdicts

The runtime currently produces the following verdicts.

| Verdict                 | Meaning                                           |
| ----------------------- | ------------------------------------------------- |
| `ACCEPTED`              | All executed tests passed                         |
| `WRONG_ANSWER`          | Program ran but output was incorrect              |
| `COMPILATION_ERROR`     | GCC could not compile the submission              |
| `RUNTIME_ERROR`         | Program terminated unexpectedly                   |
| `TIME_LIMIT_EXCEEDED`   | Program exceeded the configured time limit        |
| `MEMORY_LIMIT_EXCEEDED` | Sandbox was OOM-killed                            |
| `SERVER_ERROR`          | Unexpected infrastructure/worker/database failure |

---

# Database Design

PostgreSQL contains four main tables:

```text
+-------------+
|  problems   |
+------+------+
       |
       +------------------+
       |                  |
       v                  v
+-------------+    +-------------+
| test_cases  |    | submissions |
+------+------+    +------+------+
       |                  |
       |                  v
       |           +-------------+
       +---------->|test_results |
                   +-------------+
```

## `problems`

Stores problem information and runtime limits.

```text
id
title
description
time_limit_ms
memory_limit_mb
created_at
```

## `test_cases`

Stores inputs and expected outputs.

```text
id
problem_id
input
expected_output
is_hidden
created_at
```

## `submissions`

Stores participant submissions.

```text
id
job_id
problem_id
source_code
status
execution_time_ms
memory_used_kb
created_at
completed_at
```

## `test_results`

Stores the result of each executed test.

```text
id
submission_id
test_case_id
verdict
execution_time_ms
created_at
```

---

# Database Optimization

Indexes are created for the main execution lookups:

```sql
CREATE INDEX idx_test_cases_problem_id
ON test_cases(problem_id);

CREATE INDEX idx_submissions_problem_id
ON submissions(problem_id);

CREATE INDEX idx_test_results_submission_id
ON test_results(submission_id);
```

These indexes support the worker's most common queries:

```sql
SELECT ...
FROM test_cases
WHERE problem_id = $1;
```

and:

```sql
SELECT ...
FROM test_results
WHERE submission_id = $1;
```

Foreign keys also enforce the relationships between problems, test cases, submissions and results.

---

# Persistent State vs Queue State

PostgreSQL is the persistent source of truth.

Redis/BullMQ is used for job scheduling.

```text
                  PostgreSQL
                Persistent State
                      |
       +--------------+--------------+
       |              |              |
    Problems       Submissions    Results

                    Redis
                 Queue State
                     |
                     v
                   Jobs
```

Important submission data is therefore not dependent on a BullMQ job remaining in Redis.

---

# Handling Edge Cases

### Empty Code

The API rejects a submission without source code:

```text
INVALID_REQUEST
```

### Invalid Problem

The API checks whether the requested problem exists.

```text
PROBLEM_NOT_FOUND
```

No submission is created for a nonexistent problem.

### Compilation Failure

Compilation errors stop execution before any test cases run.

```text
COMPILATION_ERROR
```

### Runtime Crash

A non-zero process exit that is not identified as a timeout or OOM is reported as:

```text
RUNTIME_ERROR
```

### Infinite Loop

The execution timeout prevents a program from running indefinitely.

```text
TIME_LIMIT_EXCEEDED
```

### Memory Overflow

Docker enforces the configured memory limit and the worker checks whether the container was OOM-killed.

```text
MEMORY_LIMIT_EXCEEDED
```

### Excessive Process Creation

The sandbox is limited to 64 processes.

### Network Access

The sandbox has no network interface.

### First Failed Test

Remaining tests are skipped after the first failure to avoid unnecessary execution.

### Worker Failure

Unexpected infrastructure errors update the submission as:

```text
SERVER_ERROR
```

and the worker cleanup path still attempts to remove the execution container.

### Container Accumulation

Execution containers are removed after completion or failure.

---

# Access Control and Trust Boundaries

The project does not currently implement participant authentication.

The important security boundary in this version is between the **trusted infrastructure** and the **untrusted submitted program**.

```text
+--------------------------------------+
| Trusted Infrastructure               |
|                                      |
| Express                             |
| Worker                              |
| PostgreSQL                          |
| Redis                               |
| Docker daemon                       |
+-------------------+------------------+
                    |
                    | creates sandbox
                    v
+--------------------------------------+
| Untrusted Submission                 |
|                                      |
| participant C++ program              |
+--------------------------------------+
```

The submitted program is not given direct access to:

* PostgreSQL
* Redis
* the Docker socket
* the host network
* arbitrary host filesystem locations
* unrestricted Linux capabilities

Authentication and authorization can be added later if the event requires participant accounts or organizer roles.

---

# Docker Socket Boundary

In the containerized backend deployment, the trusted backend worker requires access to the host Docker daemon because it dynamically creates sandbox containers.

```text
Backend Worker
      |
      | Docker socket
      v
Docker Daemon
      |
      v
Submission Sandbox
```

The Docker socket is **not** mounted into the submission sandbox.

This is a deliberate trust boundary.

A production multi-tenant judge would require a stronger isolation model, such as dedicated execution hosts or microVM-based sandboxing.

---

# Deterministic Execution

The same program and same problem data should produce the same verdict.

Determinism is supported by:

* fixed test cases
* fixed expected outputs
* pinned compiler image
* fixed resource limits
* network isolation
* sequential test execution
* persistent problem configuration

```text
Same Source
     +
Same Problem
     +
Same Test Data
     +
Same Compiler
     +
Same Limits
     |
     v
Same Verdict
```

The runtime does not depend on external network services during program execution.

---

# Scalability

The system is designed so the execution layer can scale independently.

```text
                 Redis
                   |
        +----------+----------+
        |          |          |
        v          v          v
     Worker 1   Worker 2   Worker 3
        |          |          |
        v          v          v
     Sandbox    Sandbox    Sandbox
```

The API does not execute submitted code itself.

This creates a natural scaling boundary:

```text
API scaling
     ≠
Worker scaling
```

More API instances can handle more requests, while more workers increase execution capacity.

Redis absorbs bursts of submissions.

PostgreSQL remains the persistent data store.

---

# Efficiency

Several design decisions reduce unnecessary work.

### Compile Once

A submission is compiled once and the resulting executable is reused.

```text
Source
  |
Compile once
  |
Executable
  |
+---- Test 1
+---- Test 2
+---- Test 3
```

### One Sandbox Per Submission

A single container is reused across that submission's test cases.

### Stop on First Failure

Remaining tests are skipped after a failing test.

### Asynchronous Execution

The API does not spend the request lifetime compiling or running user code.

### Indexed Database Queries

Foreign-key lookup paths used during execution are indexed.

---

# Cost

The stack uses open-source components:

* Node.js
* Express
* PostgreSQL
* Redis
* BullMQ
* Docker
* GCC

No paid execution API or managed judge service is required.

The current demonstration runs the containerized system on the existing Docker host and uses a temporary HTTPS tunnel to make the API externally reachable.

This keeps the demonstration infrastructure cost at **$0**.

The temporary tunnel is intended for demonstration/testing rather than production hosting.

---

# Reproducibility

The project is defined through source-controlled configuration.

Important infrastructure files:

```text
Dockerfile
Dockerfile.backend
docker-compose.yml
schema.sql
seed.sql
package.json
pnpm-lock.yaml
.env.docker
```

### Runtime Image

```dockerfile
FROM gcc:14.2.0-bookworm
```

### Docker Compose

The Compose environment contains:

```text
backend
postgres
redis
```

### Database

The database structure is defined by:

```text
schema.sql
```

Initial sample data is defined by:

```text
seed.sql
```

### Environment Separation

Local execution uses:

```env
DB_HOST=localhost
REDIS_HOST=localhost
```

Docker Compose uses:

```env
DB_HOST=postgres
REDIS_HOST=redis
```

This allows the application to move between local and containerized environments without changing application logic.

---

# Project Structure

```text
backend/
├── server.js
├── Dockerfile
├── Dockerfile.backend
├── docker-compose.yml
├── schema.sql
├── seed.sql
├── package.json
├── pnpm-lock.yaml
├── .env
├── .env.docker
└── ...
```

`Dockerfile` defines the C++ execution environment.

`Dockerfile.backend` defines the Node.js backend/worker environment.

`docker-compose.yml` defines PostgreSQL, Redis and the backend service.

---

# Running the Project

## 1. Build the C++ runtime

```bash
docker build -t cpp-runtime .
```

Verify:

```bash
docker run --rm cpp-runtime g++ --version
```

The runtime uses GCC 14.2.0.

## 2. Start PostgreSQL, Redis and the backend

```bash
docker compose up --build -d
```

Check:

```bash
docker compose ps
```

## 3. Initialize the database

For a fresh database:

```bash
docker compose exec -T postgres psql -U judge -d judge < schema.sql
docker compose exec -T postgres psql -U judge -d judge < seed.sql
```

## 4. Check backend logs

```bash
docker compose logs backend
```

The backend should report successful PostgreSQL connectivity and listen on port `4000`.

---

# API

## Submit a program

```http
POST /execute
Content-Type: application/json
```

Example:

```json
{
  "problemId": 1,
  "code": "#include <iostream>\nusing namespace std;\nint main(){int a,b;cin>>a>>b;cout<<a+b;}"
}
```

The API returns:

```json
{
  "jobId": "submission-...",
  "submissionId": "1",
  "problemId": "1",
  "status": "QUEUED"
}
```

## Retrieve a submission

```http
GET /execute/:jobId
```

Example:

```json
{
  "jobId": "submission-...",
  "submissionId": "1",
  "problemId": "1",
  "status": "ACCEPTED",
  "executionTimeMs": 92,
  "memoryUsedKb": null,
  "results": [
    {
      "test_case_id": "1",
      "verdict": "ACCEPTED",
      "execution_time_ms": 68
    }
  ]
}
```

## Inspect queue jobs

```http
GET /jobs
```

This endpoint is primarily for development and debugging.

---

# Current Problem

The repository currently seeds one problem:

```text
Sum
```

Description:

```text
Read two integers and print their sum.
```

The seeded test cases are:

```text
2 3   → 5
3 7   → 10
70 85 → 155
```

The schema supports an arbitrary number of problems and test cases.

Adding another problem requires database data rather than new execution code.

---

# Development Decisions

Several implementation choices were made specifically for this workload.

### PostgreSQL instead of file-based test cases

Problems and test cases belong to persistent application state, so they are stored relationally.

### BullMQ instead of direct child-process execution from the API

Execution can be long-running and unpredictable, so a queue separates requests from execution.

### Docker instead of running code directly on the host

Submitted programs are untrusted and require resource and network restrictions.

### One container per submission

This avoids repeatedly creating containers for individual test cases while still isolating submissions from one another.

### Pinned compiler image

A fixed compiler version improves reproducibility.

### Data-driven problem configuration

Time limits, memory limits and test cases are stored in PostgreSQL rather than being embedded in application code.

---

# Problems Encountered

## Synchronous execution would block the API

**Problem:** Arbitrary programs may take significant time to run.

**Solution:** Redis/BullMQ moves execution to workers.

---

## Infinite loops

**Problem:** A program could never terminate.

**Solution:** Per-problem execution timeout.

---

## Memory overflow

**Problem:** A program could allocate excessive memory.

**Solution:** Docker memory limits + OOM detection.

---

## Excessive processes

**Problem:** A program could spawn many processes.

**Solution:** PID limit of 64.

---

## Network access

**Problem:** Submitted code could attempt external communication.

**Solution:** `--network none`.

---

## Privilege escalation

**Problem:** Submitted code should not receive unnecessary Linux privileges.

**Solution:**

```text
--cap-drop ALL
--security-opt no-new-privileges
```

---

## Compiler reproducibility

**Problem:** `gcc:latest` could change over time.

**Solution:**

```text
gcc:14.2.0-bookworm
```

---

## Container accumulation

**Problem:** Completed submission containers could consume storage.

**Solution:** Containers are forcefully removed during cleanup.

---

## API and execution coupling

**Problem:** The API would become a bottleneck if it directly executed every submission.

**Solution:** BullMQ separates request handling from execution.

---

# Limitations

The project intentionally prioritizes a working core.

Current limitations include:

* C++ is the only implemented language.
* One problem is currently seeded.
* Participant authentication is not implemented.
* `memory_used_kb` is currently not populated with measured runtime memory.
* The current public demonstration uses a temporary HTTPS tunnel.
* The backend requires Docker daemon access to create submission sandboxes.
* The sandbox model is designed for the project rather than hardened production multi-tenancy.
* the current public demo uses a temporary HTTPS tunnel to your running Docker host, rather than public hosting.

These limitations are understood design trade-offs rather than hidden assumptions.

---

# Future Extensions

The architecture can be extended with:

* Java, Python and other runtime images
* participant authentication
* rate limiting
* submission history
* runtime memory measurement
* worker autoscaling
* monitoring and metrics
* stronger sandboxing with microVMs
* dedicated execution hosts
* production cloud deployment

The existing API, queue and database model can remain largely unchanged while adding these capabilities.

---

# Demonstrated Scenarios

The implementation has been tested with:

```text
Correct program
    → ACCEPTED

Incorrect output
    → WRONG_ANSWER

Invalid C++
    → COMPILATION_ERROR

Infinite loop
    → TIME_LIMIT_EXCEEDED

Excessive memory
    → MEMORY_LIMIT_EXCEEDED

Program crash
    → RUNTIME_ERROR
```

Database persistence is also verified through:

```text
submissions
test_results
```

---

# Deployment

The application and supporting services are containerized using Docker Compose.

The execution architecture on the Docker host is:

```text
                 Docker Host
                     |
       +-------------+-------------+
       |             |             |
       v             v             v
   Backend         Redis       PostgreSQL
       |
       | Docker daemon
       v
+-------------------------+
| Submission Sandbox      |
|                         |
| C++ source              |
| GCC                     |
| Test execution          |
+-------------------------+
```

For the current zero-cost demonstration, the Dockerized application runs on the local Docker host and is exposed through a temporary HTTPS tunnel.

This provides external API access for demonstration without requiring a paid cloud service.

A production deployment would move the same Docker/Compose architecture to a Linux Docker host or equivalent infrastructure.

---

# Design Summary

The final system can be summarized as:

```text
Participant
     |
     v
  Express
     |
     +------> PostgreSQL
     |
     +------> Redis/BullMQ
                 |
                 v
               Worker
                 |
                 v
          Docker Sandbox
                 |
          +------+------+
          |             |
       Compile       Execute
                        |
                  Test Cases
                        |
                        v
                   PostgreSQL
```

The architecture deliberately separates:

```text
HTTP request handling
        ≠
job scheduling
        ≠
code execution
        ≠
persistent storage
```

This provides a scalable foundation for a remote runtime environment while keeping the implementation reproducible, efficient and understandable.
