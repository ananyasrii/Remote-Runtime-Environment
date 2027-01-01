const { randomUUID } = require("crypto");
const express = require("express");
const db = require("./db");
const { executionQueue } = require("./queue");
const { rateLimit } = require("express-rate-limit");
const config = require("./config");

const submitLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: config.submitsPerMinute,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        status: "RATE_LIMITED",
        error: "Too many submissions. Try again in a minute."
    }
});
const app = express.Router();
const MAX_CODE_BYTES = 64 * 1024;

function validateSubmission({ code, problemId } = {}) {
    if (!Number.isSafeInteger(problemId) || problemId < 1) {
        return "problemId must be a positive whole number";
    }
    if (typeof code !== "string" || code.trim() === "") {
        return "code must be a non-empty string";
    }
    if (code.includes("\0")) {
        return "code must not contain NUL characters";
    }
    if (Buffer.byteLength(code) > MAX_CODE_BYTES) {
        return "code must be 64 KB or smaller";
    }
    return null;
}
app.get("/",async(req,res)=>{
    res.json({hi:1})
})
app.post("/execute", submitLimiter, async (req, res) => {
    try {
        const invalid = validateSubmission(req.body);
if (invalid) {
    return res.status(400).json({
        status: "INVALID_REQUEST",
        error: invalid
    });
}
const { code, problemId } = req.body;
if (await executionQueue.getWaitingCount() >= config.maxQueue) {
    return res.status(503).set("Retry-After", "30").json({
        status: "QUEUE_FULL",
        error: "The judge is busy. Try again soon."
    });
}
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
      const jobId = randomUUID();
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
        await executionQueue.add(
            "submission",
            {
                submissionId
            },
            {
                jobId,
                attempts: 3,
backoff: { type: "exponential", delay: 1000 },
                 removeOnComplete: 1000,
    removeOnFail: 5000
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
            error: "Internal server error"
        });
    }
});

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
                        completed_at,
                        compile_output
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
                    resultsResult.rows,
                compileOutput: submission.compile_output
            });


        } catch (error) {

            console.error(
                "Status Error:",
                error
            );

            res.status(500).json({
                status: "SERVER_ERROR",
                error: "Internal server error"
            });
        }
    }
);
module.exports = app;