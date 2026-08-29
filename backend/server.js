
const express = require("express");
require("dotenv").config();

const { Pool } = require("pg");
const { spawn } = require("child_process");
const { Queue, Worker } = require("bullmq");

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT);


// ============================================================
// PostgreSQL
// ============================================================

const db = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME
});


// ============================================================
// Redis / BullMQ
// ============================================================

const redisConnection = {
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT)
};

const executionQueue = new Queue("execution", {
    connection: redisConnection
});


// ============================================================
// Start Docker Sandbox
// ============================================================

async function startContainer(memoryLimitMb) {

    return new Promise((resolve, reject) => {

        const containerName =
            `submission-${Date.now()}`;

        const container = spawn("docker", [
            "run",
            "-d",

            "--name",
            containerName,

            "--memory",
            `${memoryLimitMb}m`,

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

            "cpp-runtime",
            "sleep",
            "infinity"
        ]);

        let error = "";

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
async function copySourceToContainer(containerName, code) {

    return new Promise((resolve, reject) => {

        const copy = spawn("docker", [
            "exec",
            "-i",
            containerName,
            "sh",
            "-c",
            "cat > /app/submission.cpp"
        ]);

        let error = "";

        copy.stderr.on("data", (data) => {
            error += data.toString();
        });

        copy.on("close", (code) => {

            if (code !== 0) {
                reject(new Error(error));
                return;
            }

            resolve();
        });

        copy.stdin.write(code);
        copy.stdin.end();
    });
}


// ============================================================
// Compile Code
// ============================================================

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


// ============================================================
// Run One Test Case
// ============================================================

async function runTestCase(
    containerName,
    testCase,
    timeLimitMs
) {

    const input =
        Buffer.from(testCase.input);

    return new Promise((resolve) => {

        let output = "";
        let error = "";
        let finished = false;

        const startTime = Date.now();
const timeoutSeconds = timeLimitMs / 1000;
        const run = spawn("docker", [
            "exec",
            "-i",
            containerName,
            "timeout",
            `${timeoutSeconds}s`,
            "./program"
        ]);


        const timeout = setTimeout(async () => {

            if (finished) return;

            finished = true;

            run.kill("SIGKILL");

            resolve({
                testCaseId: testCase.id,
                actual: output.trim(),
                expected:
                    testCase.expected_output.trim(),
                error,
                verdict: "TIME_LIMIT_EXCEEDED",
                executionTimeMs:
                    Date.now() - startTime
            });

        }, timeLimitMs + 500);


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

            const executionTimeMs =
                Date.now() - startTime;

            const expected =
                testCase.expected_output.trim();

            const actual =
                output.trim();


            // timeout command returns 124
            if (code === 124) {

                resolve({
                    testCaseId: testCase.id,
                    actual,
                    expected,
                    error,
                    verdict: "TIME_LIMIT_EXCEEDED",
                    executionTimeMs
                });

                return;
            }


            const oomKilled =
                await isContainerOOMKilled(
                    containerName
                );


            if (oomKilled) {

                resolve({
                    testCaseId: testCase.id,
                    actual,
                    expected,
                    error,
                    verdict: "MEMORY_LIMIT_EXCEEDED",
                    executionTimeMs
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
                testCaseId: testCase.id,
                actual,
                expected,
                error,
                verdict,
                executionTimeMs
            });
        });
    });
}


// ============================================================
// Check Docker Memory Limit
// ============================================================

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

            resolve(
                output.trim() === "true"
            );
        });
    });
}


// ============================================================
// Cleanup Container
// ============================================================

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


// ============================================================
// BullMQ Worker
// ============================================================

const executionWorker = new Worker(
    "execution",

    async (job) => {

        console.log(
            `Processing job ${job.id}`
        );

        const submissionId =
            job.data.submissionId;

        
        let containerName = null;


        try {

            // ------------------------------------------------
            // Get submission
            // ------------------------------------------------

            const submissionResult =
                await db.query(
                    `SELECT
                        id,
                        problem_id,
                        source_code
                     FROM submissions
                     WHERE id = $1`,
                    [submissionId]
                );


            if (submissionResult.rows.length === 0) {
                throw new Error(
                    "Submission not found"
                );
            }


            // IMPORTANT:
            // Get the submission FIRST.
            const submission =
                submissionResult.rows[0];

            const code =
                submission.source_code;

            const problemId =
                submission.problem_id;


            // ------------------------------------------------
            // Get problem
            // ------------------------------------------------

            const problemResult =
                await db.query(
                    `SELECT
                        time_limit_ms,
                        memory_limit_mb
                     FROM problems
                     WHERE id = $1`,
                    [problemId]
                );


            if (problemResult.rows.length === 0) {
                throw new Error(
                    "Problem not found"
                );
            }


            const problem =
                problemResult.rows[0];


            // ------------------------------------------------
            // Mark submission RUNNING
            // ------------------------------------------------

            await db.query(
                `UPDATE submissions
                 SET status = $1
                 WHERE id = $2`,
                [
                    "RUNNING",
                    submissionId
                ]
            );


            // ------------------------------------------------
            // Get test cases
            // ------------------------------------------------

            const testCasesResult =
                await db.query(
                    `SELECT
                        id,
                        input,
                        expected_output
                     FROM test_cases
                     WHERE problem_id = $1
                     ORDER BY id`,
                    [problemId]
                );


            const testCases =
                testCasesResult.rows;


            if (testCases.length === 0) {
                throw new Error(
                    "No test cases found"
                );
            }


            // ------------------------------------------------
            // Create submission file
            // ------------------------------------------------

            


            // ------------------------------------------------
            // Start ONE container for submission
            // ------------------------------------------------

           containerName =
    await startContainer(
        problem.memory_limit_mb
    );

await copySourceToContainer(
    containerName,
    code
);
            // ------------------------------------------------
            // Compile
            // ------------------------------------------------

            const compilation =
                await compileCode(
                    containerName
                );


            if (!compilation.success) {

                await db.query(
                    `UPDATE submissions
                     SET
                        status = $1,
                        completed_at =
                            CURRENT_TIMESTAMP
                     WHERE id = $2`,
                    [
                        "COMPILATION_ERROR",
                        submissionId
                    ]
                );


                return {
                    status:
                        "COMPILATION_ERROR",
                    results: [],
                    error:
                        compilation.error
                };
            }


            // ------------------------------------------------
            // Execute test cases
            // ------------------------------------------------

            const results = [];

            const submissionStart =
                Date.now();


            for (const testCase of testCases) {

                const result =
                    await runTestCase(
                        containerName,
                        testCase,
                        problem.time_limit_ms
                    );


                results.push(result);


                // Persist result
                await db.query(
                    `INSERT INTO test_results
                        (
                            submission_id,
                            test_case_id,
                            verdict,
                            execution_time_ms
                        )
                     VALUES
                        ($1, $2, $3, $4)`,
                    [
                        submissionId,
                        result.testCaseId,
                        result.verdict,
                        result.executionTimeMs
                    ]
                );


                // Stop at first failure
                if (
                    result.verdict !==
                    "ACCEPTED"
                ) {
                    break;
                }
            }


            // ------------------------------------------------
            // Determine final verdict
            // ------------------------------------------------

            const failed =
                results.find(
                    result =>
                        result.verdict !==
                        "ACCEPTED"
                );


            const finalStatus =
                failed
                    ? failed.verdict
                    : "ACCEPTED";


            const totalExecutionTime =
                Date.now() -
                submissionStart;


            // ------------------------------------------------
            // Update submission
            // ------------------------------------------------

            await db.query(
                `UPDATE submissions
                 SET
                    status = $1,
                    execution_time_ms = $2,
                    completed_at =
                        CURRENT_TIMESTAMP
                 WHERE id = $3`,
                [
                    finalStatus,
                    totalExecutionTime,
                    submissionId
                ]
            );


            return {
                status: finalStatus,
                results
            };


        } catch (error) {

            console.error(
                `Worker error for job ${job.id}:`,
                error
            );


            await db.query(
                `UPDATE submissions
                 SET
                    status = $1,
                    completed_at =
                        CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [
                    "SERVER_ERROR",
                    submissionId
                ]
            );


            throw error;


        } finally {

            if (containerName) {
                await cleanupContainer(
                    containerName
                );
            }


          
        }
    },

    {
        connection: redisConnection,
        concurrency: 3
    }
);


// ============================================================
// Submit Code
// ============================================================

app.post("/execute", async (req, res) => {

    try {

        const code =
            req.body.code;

        const problemId =
            req.body.problemId;


        if (!code || !problemId) {

            return res.status(400).json({
                status: "INVALID_REQUEST",
                error:
                    "Code and problemId are required"
            });
        }


        // ------------------------------------------------
        // Verify problem exists
        // ------------------------------------------------

        const problem =
            await db.query(
                `SELECT id
                 FROM problems
                 WHERE id = $1`,
                [problemId]
            );


        if (problem.rows.length === 0) {

            return res.status(404).json({
                status:
                    "PROBLEM_NOT_FOUND"
            });
        }


        // ------------------------------------------------
        // Generate job ID
        // ------------------------------------------------

        const jobId =
            `submission-${Date.now()}`;


        // ------------------------------------------------
        // Create submission
        // ------------------------------------------------

        const submission =
            await db.query(
                `INSERT INTO submissions
                    (
                        job_id,
                        problem_id,
                        source_code,
                        status
                    )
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


        const submissionId =
            submission.rows[0].id;


        // ------------------------------------------------
        // Add BullMQ job
        // ------------------------------------------------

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
            problemId,
            status: "QUEUED"
        });


    } catch (error) {

        console.error(
            "Execute Error:",
            error
        );

        res.status(500).json({
            status: "SERVER_ERROR",
            error: error.message
        });
    }
});


// ============================================================
// Get All Jobs
// ============================================================

app.get("/jobs", async (req, res) => {

    try {

        const jobs =
            await executionQueue.getJobs([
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
                returnvalue:
                    job.returnvalue,
                failedReason:
                    job.failedReason
            }))
        );


    } catch (error) {

        res.status(500).json({
            status: "SERVER_ERROR",
            error: error.message
        });
    }
});


// ============================================================
// Get Submission Result
// ============================================================

app.get(
    "/execute/:jobId",
    async (req, res) => {

        try {

            const jobId =
                req.params.jobId;


            const submissionResult =
                await db.query(
                    `SELECT
                        id,
                        job_id,
                        problem_id,
                        status,
                        execution_time_ms,
                        memory_used_kb,
                        created_at,
                        completed_at
                     FROM submissions
                     WHERE job_id = $1`,
                    [jobId]
                );


            if (
                submissionResult.rows.length === 0
            ) {

                return res.status(404).json({
                    status: "NOT_FOUND"
                });
            }


            const submission =
                submissionResult.rows[0];


            const resultsResult =
                await db.query(
                    `SELECT
                        test_case_id,
                        verdict,
                        execution_time_ms,
                        created_at
                     FROM test_results
                     WHERE submission_id = $1
                     ORDER BY id`,
                    [submission.id]
                );


            res.json({
                jobId:
                    submission.job_id,

                submissionId:
                    submission.id,

                problemId:
                    submission.problem_id,

                status:
                    submission.status,

                executionTimeMs:
                    submission.execution_time_ms,

                memoryUsedKb:
                    submission.memory_used_kb,

                createdAt:
                    submission.created_at,

                completedAt:
                    submission.completed_at,

                results:
                    resultsResult.rows
            });


        } catch (error) {

            console.error(
                "Status Error:",
                error
            );

            res.status(500).json({
                status: "SERVER_ERROR",
                error: error.message
            });
        }
    }
);


// ============================================================
// Database Connection
// ============================================================

db.query("SELECT NOW()")
    .then(result => {

        console.log(
            "PostgreSQL connected:",
            result.rows[0]
        );

    })
    .catch(error => {

        console.error(
            "PostgreSQL connection failed:",
            error
        );
    });


// ============================================================
// Start Server
// ============================================================

app.listen(PORT, () => {

    console.log(
        `Server running on port ${PORT}`
    );
});

