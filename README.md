# Remote Runtime Environment

[![CI](https://github.com/ananyasrii/remote-runtime-environment/actions/workflows/ci.yml/badge.svg)](https://github.com/ananyasrii/remote-runtime-environment/actions/workflows/ci.yml)

A backend judge for C++ submissions, similar to the engine behind a competitive programming site.

You send it C++ code over HTTP. It compiles and runs the code inside a locked-down Docker container, checks the output against test cases, and saves the verdict in PostgreSQL.

**Stack:** Node.js, Express, BullMQ, Redis, PostgreSQL, Docker, GCC 14.2

## Contents

- [How it works](#how-it-works)
- [Running the project](#running-the-project)
- [API](#api)
- [Verdicts](#verdicts)
- [Sandbox security](#sandbox-security)
- [Database](#database)
- [Project structure](#project-structure)
- [Design decisions](#design-decisions)
- [Testing](#testing)
- [Limitations](#limitations)
- [Future work](#future-work)

## How it works

```text
              Client
                |
                | HTTP
                v
          +-----------+    save submission    +------------+
          |    API    | --------------------> | PostgreSQL |
          +-----------+                       +------------+
                |                                ^      |
                | add job                results |      | code, limits,
                v                                |      v test cases
          +-----------+       take job        +------------+
          |   Redis   | --------------------> |   Worker   |
          |  (BullMQ) |                       +------------+
          +-----------+                             |
                                                    | create, run, remove
                                                    v
                                              +------------+
                                              |   Docker   |
                                              |   sandbox  |
                                              +------------+
```

1. The client sends code to `POST /execute`.
2. The API saves the submission with status `QUEUED`, adds a job to the queue, and replies immediately with a `jobId`.
3. The worker takes the job, marks the submission `RUNNING`, and loads the code, limits and test cases from PostgreSQL.
4. The worker starts a new sandbox container and compiles the code once.
5. It runs the program against each test case in order and stops at the first failure.
6. It saves the verdict and removes the container.
7. The client reads the result from `GET /execute/:jobId`.

The API and the worker are separate processes, so a slow or stuck submission does not block incoming requests.

## Running the project

**You need:** Docker with Docker Compose.

### 1. Clone the repository

```bash
git clone https://github.com/ananyasrii/remote-runtime-environment.git
cd remote-runtime-environment/backend
```

Run all the remaining commands from `backend/`.

### 2. Create the environment files

These files are not committed, because they contain a password. Create both of them.

`.env.docker` is read by the API and worker containers:

```env
PORT=4000
DB_HOST=postgres
DB_PORT=5432
DB_USER=judge
DB_PASSWORD=change-me
DB_NAME=judge
REDIS_HOST=redis
REDIS_PORT=6379
```

`.env` is read by Docker Compose to set up PostgreSQL, and by Node.js when you run it outside Docker:

```env
PORT=4000
DB_HOST=localhost
DB_PORT=5432
DB_USER=judge
DB_PASSWORD=change-me
DB_NAME=judge
REDIS_HOST=localhost
REDIS_PORT=6379
```

`DB_USER`, `DB_PASSWORD` and `DB_NAME` must be the same in both files.

### 3. Start everything

```bash
docker compose up --build -d
docker compose ps -a
```

This starts PostgreSQL, Redis, the API and the worker. It also builds the `cpp-runtime` image used for sandboxes. The `cpp-runtime` service is expected to show as exited, because it only exists to build that image.

### 4. Create the tables and sample problem

Do this once, on a fresh database:

```bash
docker compose exec -T postgres psql -U judge -d judge < schema.sql
docker compose exec -T postgres psql -U judge -d judge < seed.sql
```

The seed adds one problem, "Sum": read two integers and print their sum. It has three test cases.

### 5. Send a submission

```bash
curl -X POST http://localhost:4000/execute \
  -H "Content-Type: application/json" \
  -d '{"problemId": 1, "code": "#include <iostream>\nint main(){int a,b;std::cin>>a>>b;std::cout<<a+b;}"}'
```

Copy the `jobId` from the reply and use it to fetch the result:

```bash
curl http://localhost:4000/execute/<jobId>
```

### Useful commands

```bash
docker compose logs -f api worker   # follow the logs
docker compose down                 # stop, keep the data
docker compose down -v              # stop and delete the data
```

## API

| Method | Path              | Purpose                                 |
| ------ | ----------------- | --------------------------------------- |
| `POST` | `/execute`        | Submit code for a problem               |
| `GET`  | `/execute/:jobId` | Get the status and result               |
| `GET`  | `/jobs`           | List queue jobs, for debugging only     |

### `POST /execute`

Request:

```json
{
  "problemId": 1,
  "code": "#include <iostream>\nint main(){ ... }"
}
```

Response:

```json
{
  "jobId": "submission-1766730000000",
  "submissionId": "1",
  "problemId": 1,
  "status": "QUEUED"
}
```

| Error               | HTTP status | Cause                             |
| ------------------- | ----------- | --------------------------------- |
| `INVALID_REQUEST`   | 400         | `code` or `problemId` is missing  |
| `PROBLEM_NOT_FOUND` | 404         | No problem has that ID            |
| `SERVER_ERROR`      | 500         | The API hit an unexpected error   |

### `GET /execute/:jobId`

Response:

```json
{
  "jobId": "submission-1766730000000",
  "submissionId": "1",
  "problemId": "1",
  "status": "ACCEPTED",
  "executionTimeMs": 210,
  "memoryUsedKb": null,
  "createdAt": "2026-12-26T06:30:00.000Z",
  "completedAt": "2026-12-26T06:30:03.000Z",
  "results": [
    {
      "test_case_id": "1",
      "verdict": "ACCEPTED",
      "execution_time_ms": 68,
      "created_at": "2026-12-26T06:30:02.000Z"
    }
  ]
}
```

`results` has one entry for each test that ran; the example is shortened to one. An unknown `jobId` returns 404 with status `NOT_FOUND`.

## Verdicts

A submission is `QUEUED`, then `RUNNING`, and ends with one of these:

| Verdict                 | Meaning                                                 |
| ----------------------- | ------------------------------------------------------- |
| `ACCEPTED`              | Every test case passed                                  |
| `WRONG_ANSWER`          | The program ran, but its output did not match           |
| `COMPILATION_ERROR`     | The code did not compile, so no tests ran               |
| `RUNTIME_ERROR`         | The program crashed or exited with a non-zero code      |
| `TIME_LIMIT_EXCEEDED`   | The program ran longer than the problem's time limit    |
| `MEMORY_LIMIT_EXCEEDED` | Docker reported that the sandbox ran out of memory      |
| `SERVER_ERROR`          | The judge itself failed, not the submitted code         |

Spaces and newlines at the start and end of the output are ignored. Everything else must match exactly.

## Sandbox security

Submitted code is untrusted, so each submission gets its own container with these limits:

| Docker option                      | What it does                                         |
| ---------------------------------- | ---------------------------------------------------- |
| `--network none`                   | No network access                                    |
| `--memory <problem limit>`         | Caps memory, using the problem's `memory_limit_mb`   |
| `--cpus 0.5`                       | Caps CPU at half a core                              |
| `--pids-limit 64`                  | Limits processes, which stops fork bombs             |
| `--cap-drop ALL`                   | Removes all Linux capabilities                       |
| `--security-opt no-new-privileges` | Stops a process from gaining extra privileges        |

Each test run is also stopped after the problem's `time_limit_ms`.

**The Docker socket.** The worker creates containers, so it needs access to the host's Docker socket. That access is powerful: whoever controls the socket effectively controls the host. Only the worker gets it. The API and the sandboxes do not.

PostgreSQL, Redis and the API are published on `127.0.0.1` only, so other machines cannot reach them directly.

## Database

| Table          | Stores                                                          |
| -------------- | --------------------------------------------------------------- |
| `problems`     | Title, description, time limit and memory limit                 |
| `test_cases`   | Input and expected output for each problem                      |
| `submissions`  | Source code, status and timing for each submission              |
| `test_results` | The verdict and time for each test that ran                     |

- A problem has many test cases and many submissions.
- A submission has many test results, one for each test that ran.
- The columns used to look up test cases, submissions and results are indexed.

The full definition is in [`schema.sql`](backend/schema.sql). Adding a problem only needs new database rows, not new code.

## Project structure

```text
.
├── .github/workflows/ci.yml   # runs the tests on every push
├── README.md
└── backend/
    ├── api.js                 # starts the HTTP server
    ├── routes.js              # API endpoints
    ├── worker.js              # takes jobs from the queue
    ├── judge.js               # judges one submission from start to finish
    ├── sandbox.js             # Docker commands: create, compile, run, remove
    ├── queue.js               # BullMQ and Redis connection
    ├── db.js                  # PostgreSQL connection
    ├── config.js              # reads and checks environment variables
    ├── schema.sql             # tables and indexes
    ├── seed.sql               # sample problem
    ├── tests/                 # automated tests
    ├── Dockerfile             # C++ sandbox image
    ├── Dockerfile.backend     # API and worker image
    └── docker-compose.yml     # runs all the services
```

## Design decisions

**A queue instead of running code inside the request.** Compiling and running code can take seconds. With a queue, the API replies immediately and bursts of submissions wait in Redis. The worker runs up to three jobs at a time.

**Separate API and worker processes.** Each can be restarted or scaled without the other, and only the worker needs Docker access.

**PostgreSQL as the source of truth.** Redis only holds jobs. Submissions and results stay in PostgreSQL even if the queue is cleared.

**One container per submission, not per test.** Submissions are isolated from each other, but the code is compiled only once and no time is spent starting a container for every test.

**Stop at the first failed test.** The verdict is already decided, so running more tests would waste time.

**A pinned compiler.** The sandbox uses `gcc:14.2.0-bookworm` rather than `latest`, so the compiler does not change unexpectedly.

## Testing

```bash
pnpm install
pnpm test
```

GitHub Actions runs the same commands on every push and pull request. The automated suite is currently only a placeholder that proves the CI setup works.

These cases have been tested manually: accepted, wrong answer, compilation error, runtime error, infinite loop and excessive memory use.

## Limitations

- C++ is the only supported language.
- There are no automated tests of the judge yet.
- Compilation has no time limit.
- There is no authentication or rate limiting, and `GET /jobs` is open to anyone who can reach the API.
- `memoryUsedKb` is always `null`, because memory use is not measured.
- Containers share the host's kernel. A public service would need stronger isolation, such as microVMs or dedicated machines.

## Future work

- Automated tests for every verdict
- A time limit for compilation
- Authentication and rate limiting
- Memory measurement
- More languages, such as Python and Java
- Monitoring and metrics
