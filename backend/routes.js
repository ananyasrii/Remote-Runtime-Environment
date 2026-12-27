const { randomUUID } = require("crypto");
const express = require("express");
const db = require("./db");
const { executionQueue } = require("./queue");

const app = express.Router();

app.get("/",async(req,res)=>{
    res.json({hi:1})
})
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
            error: "Internal server error"
        });
    }
});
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
module.exports = app;