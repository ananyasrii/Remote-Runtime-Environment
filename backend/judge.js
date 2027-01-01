const db = require("./db");
const { UnrecoverableError } = require("bullmq");
const {
  startContainer,
  copySourceToContainer,
  compileCode,
  runTestCase,
  cleanupContainer,
    setMemoryLimit
} = require("./sandbox");
const COMPILE_MEMORY_MB = 512;
async function judgeSubmission(job) {
 
        console.log(
            `Processing job ${job.id}`
        );

        const submissionId =
            job.data.submissionId;


        let containerName = null;


        try {

            const submissionResult =
                await db.query(
                    `SELECT
                        id,
                        problem_id,
                        source_code, 
                        completed_at,
                     FROM submissions
                     WHERE id = $1`,
                    [submissionId]
                );


            if (submissionResult.rows.length === 0) {
                throw new Error(
                    "Submission not found"
                );
            }
            const submission =
                submissionResult.rows[0];
            if (submission.completed_at) return;
            const code =
                submission.source_code;

            const problemId =
                submission.problem_id;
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
            await db.query(
                `UPDATE submissions
                 SET status = $1
                 WHERE id = $2`,
                [
                    "RUNNING",
                    submissionId
                ]
            );
           
await db.query(
    `DELETE FROM test_results WHERE submission_id = $1`,
    [submissionId]
);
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
           containerName = await startContainer(
    Math.max(COMPILE_MEMORY_MB, problem.memory_limit_mb)
);
            await copySourceToContainer(
                containerName,
                code
            );
            const compilation =
                await compileCode(
                    containerName
                );
            if (!compilation.success) {

                await db.query(
    `UPDATE submissions
     SET status = $1,
         compile_output = $2,
         completed_at = CURRENT_TIMESTAMP
     WHERE id = $3`,
    ["COMPILATION_ERROR", compilation.error, submissionId]
);


                return {
                    status:
                        "COMPILATION_ERROR",
                    results: [],
                    error:
                        compilation.error
                };
            }
            await setMemoryLimit(containerName, problem.memory_limit_mb);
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
                await db.query(
                    `INSERT INTO test_results
    (submission_id, test_case_id, verdict, execution_time_ms)
VALUES ($1, $2, $3, $4)
ON CONFLICT (submission_id, test_case_id) DO UPDATE
SET verdict = EXCLUDED.verdict,
    execution_time_ms = EXCLUDED.execution_time_ms`,
                    [
                        submissionId,
                        result.testCaseId,
                        result.verdict,
                        result.executionTimeMs
                    ]
                );

                if (
                    result.verdict !==
                    "ACCEPTED"
                ) {
                    break;
                }
            }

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
    results: results.map((r) => ({
        testCaseId: r.testCaseId,
        verdict: r.verdict,
        executionTimeMs: r.executionTimeMs,
    })),
};

        } catch (error) {

            const lastAttempt =
    error instanceof UnrecoverableError ||
    job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

if (lastAttempt) {
    await db.query(
        `UPDATE submissions
         SET status = 'SERVER_ERROR', completed_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [submissionId]
    );
} else {
    await db.query(
        `UPDATE submissions SET status = 'QUEUED' WHERE id = $1`,
        [submissionId]
    );
}
        } finally {
            if (containerName) {
                await cleanupContainer(
                    containerName
                );
            }
        }
}

module.exports = { judgeSubmission };