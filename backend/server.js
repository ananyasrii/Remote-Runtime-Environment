const express = require("express");
require("dotenv").config();
const { Pool } = require("pg");

const db = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME
});
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const PORT = Number(process.env.PORT);
const app = express();
const { Queue, Worker } = require("bullmq");

const redisConnection = {
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT)
};

const executionQueue = new Queue("execution", {
    connection: redisConnection
});
async function startContainer(filepath) {
    return new Promise((resolve, reject) => {

        const containerName = `submission-${Date.now()}`;

        const container = spawn("docker", [
            "run",
            "-d",
            "--name",
            containerName,
             "--memory",
            "128m",
            "--cpus",
"0.5",
 "--pids-limit",
    "64",
      "--network",
    "none",

    "--cap-drop",
    "ALL",

    "--security-opt",
    "no-new-privileges",

            "-v",
           
            `${filepath}:/app/submission.cpp:ro`,
            "cpp-runtime",
            "sleep",
            "infinity"
        ]);

        let output = "";
        let error = "";

        container.stdout.on("data", (data) => {
            output += data.toString();
        });

        container.stderr.on("data", (data) => {
            error += data.toString();
        });

        container.on("close", (code) => {

            if (code !== 0) {
                reject(new Error(error));
                return;
            }
            resolve(containerName);
        });
    });
}
async function compileCode(containerName) {
    return new Promise((resolve) => {

        const compile = spawn("docker", [
            "exec",
            containerName,
            "g++",
            "submission.cpp",
            "-o",
            "program"
        ]);

        let error = "";

        compile.stderr.on("data", (data) => {
            error += data.toString();
        });

        compile.on("close", (code) => {

            if (code !== 0) {
                resolve({
                    success: false,
                    error
                });
                return;
            }

            resolve({
                success: true
            });
        });
    });
}
async function runTestCase(containerName, testCase) {

    const input = Buffer.from(testCase.input);

    return new Promise((resolve) => {

        let output = "";
        let error = "";
        let finished = false;

        const run = spawn("docker", [
            "exec",
            "-i",
            containerName,
            "timeout",
            "2s",
            "./program"
        ]);

        const timeout = setTimeout(async () => {

            if (finished) return;

            finished = true;

            // Kill the docker exec process from Node
            run.kill("SIGKILL");

            // Kill the submission container
            await cleanupContainer(containerName);

            resolve({
                code: null,
                actual: output.trim(),
               expected: testCase.expected_output.trim(),
                error,
                verdict: "TIME_LIMIT_EXCEEDED"
            });

        }, 2500);


        run.stdout.on("data", (data) => {
            output += data.toString();
        });


        run.stderr.on("data", (data) => {
            error += data.toString();
        });


        run.stdin.write(input);
        run.stdin.end();


        run.on("close", async (code) => {

            if (finished) return;

            finished = true;
            clearTimeout(timeout);

            const expected = testCase.expected_output.trim();

            const actual = output.trim();


            // timeout command returns 124 when it kills the program
            if (code === 124) {

                resolve({
                    code,
                    actual,
                    expected,
                    error,
                    verdict: "TIME_LIMIT_EXCEEDED"
                });

                return;
            }


            const oomKilled =
                await isContainerOOMKilled(containerName);


            if (oomKilled) {

                resolve({
                    code,
                    actual,
                    expected,
                    error,
                    verdict: "MEMORY_LIMIT_EXCEEDED"
                });

                return;
            }


            let verdict;

            if (code !== 0) {

                verdict = "RUNTIME_ERROR";

            } else if (actual !== expected) {

                verdict = "WRONG_ANSWER";

            } else {

                verdict = "ACCEPTED";
            }


            resolve({
                code,
                actual,
                expected,
                error,
                verdict
            });
        });
    });
}

async function isContainerOOMKilled(containerName) {

    return new Promise((resolve) => {

        const inspect = spawn("docker", [
            "inspect",
            containerName,
            "--format",
            "{{.State.OOMKilled}}"
        ]);

        let output = "";

        inspect.stdout.on("data", (data) => {
            output += data.toString();
        });

        inspect.on("close", () => {
            resolve(output.trim() === "true");
        });
    });
}
async function cleanupContainer(containerName) {
    return new Promise((resolve) => {

        const cleanup = spawn("docker", [
            "rm",
            "-f",
            containerName
        ]);

        cleanup.on("close", () => {
            resolve();
        });
    });
}
const executionWorker = new Worker(
    "execution",
    async (job) => {

        console.log(
            `Processing job ${job.id}`
        );

        const submissionId = job.data.submissionId;
        const submissionResult = await db.query(
    `SELECT
        id,
        problem_id,
        source_code
     FROM submissions
     WHERE id = $1`,
    [submissionId]
);
const problemId = submission.problem_id;
const problemResult = await db.query(
    `SELECT
        time_limit_ms,
        memory_limit_mb
     FROM problems
     WHERE id = $1`,
    [problemId]
);

if (problemResult.rows.length === 0) {
    throw new Error("Problem not found");
}

const problem = problemResult.rows[0];

if (submissionResult.rows.length === 0) {
    throw new Error("Submission not found");
}

const submission = submissionResult.rows[0];

const code = submission.source_code;


        const filename = `submission-${job.id}.cpp`;
        const filepath = path.join(
            process.cwd(),
            filename
        );

        let containerName;

        try {

            fs.writeFileSync(filepath, code);

            containerName =
                await startContainer(filepath);

            const compilation =
                await compileCode(containerName);

            if (!compilation.success) {

                return {
                    status: "COMPILATION_ERROR",
                    error: compilation.error
                };
            }

           const testCasesResult = await db.query(
    `SELECT
        id,
        input,
        expected_output
     FROM test_cases
     WHERE problem_id = $1
     ORDER BY id`,
    [problemId]
);

const testCases = testCasesResult.rows;

            const results = [];

            for (const testCase of testCases) {

                const result =
                    await runTestCase(
                        containerName,
                        testCase
                    );

                results.push(result);

                if (result.verdict !== "ACCEPTED") {
                    break;
                }
            }

            const failed = results.find(
                result =>
                    result.verdict !== "ACCEPTED"
            );

            if (failed) {

                return {
                    status: failed.verdict,
                    results
                };
            }

            return {
                status: "ACCEPTED",
                results
            };

        } finally {

            if (containerName) {
                await cleanupContainer(containerName);
            }

            if (fs.existsSync(filepath)) {
                fs.unlinkSync(filepath);
            }
        }
    },
    {
        connection: redisConnection,
        concurrency: 3
    }
);
app.use(express.json());
app.get("/", async (req, res) => {
    try {
        res.json({
            user: "alice",
        });
    } catch (error) {
        console.error("Route Error:", error.message);
        res.status(500).json({
            success: false,
            message: "Something went wrong on the server.",
        });
    }
});
app.post("/execute", async (req, res) => {

    try {

        const code = req.body.code;
        const problemId = 1;

        if (!code) {
            return res.status(400).json({
                status: "INVALID_REQUEST",
                error: "Code is required"
            });
        }

        // Generate our own ID so the same ID
        // is stored in PostgreSQL and BullMQ.
        const jobId = `submission-${Date.now()}`;

        // Create submission in PostgreSQL first.
        const submission = await db.query(
            `INSERT INTO submissions
                (job_id, problem_id, source_code, status)
             VALUES
                ($1, $2, $3, $4)
             RETURNING id`,
            [
                jobId,
                problemId,
                code,
                "QUEUED"
            ]
        );

        const submissionId = submission.rows[0].id;

        // Put only the database ID into Redis/BullMQ.
        await executionQueue.add(
            "submission",
            {
                submissionId
            },
            {
                jobId
            }
        );

        res.json({
            jobId,
            submissionId,
            status: "QUEUED"
        });

    } catch (error) {

        console.error("Execute Error:", error);

        res.status(500).json({
            status: "SERVER_ERROR",
            error: error.message
        });
    }
});
app.get("/jobs", async(req, res) => {
    const jobs = await executionQueue.getJobs([
        "waiting",
        "active",
        "completed",
        "failed",
        "delayed"
    ]);

    res.json(
        jobs.map(job => ({
            id: job.id,
            name: job.name,
            data: job.data,
            state: job.state,
            returnvalue: job.returnvalue,
            failedReason: job.failedReason
        }))
    );
});
app.get("/execute/:jobId", async (req, res) => {

    try {

        const job = await executionQueue.getJob(
            req.params.jobId
        );

        if (!job) {
            return res.status(404).json({
                status: "NOT_FOUND"
            });
        }

        const state = await job.getState();

        if (state === "completed") {

            return res.json({
                jobId: job.id,
                status: job.returnvalue.status,
                results: job.returnvalue.results,
                state
            });
        }

        if (state === "failed") {

            return res.json({
                jobId: job.id,
                status: "SERVER_ERROR",
                error: job.failedReason,
                state
            });
        }

        res.json({
            jobId: job.id,
            status: state.toUpperCase(),
            state
        });

    } catch (error) {

        res.status(500).json({
            status: "SERVER_ERROR",
            error: error.message
        });
    }
});
db.query("SELECT NOW()")
    .then(result => {
        console.log("PostgreSQL connected:", result.rows[0]);
    })
    .catch(error => {
        console.error("PostgreSQL connection failed:", error);
    });
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
