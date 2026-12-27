const db = require("./db");
const {
  startContainer,
  copySourceToContainer,
  compileCode,
  runTestCase,
  cleanupContainer,
} = require("./sandbox");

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
            const submission =
                submissionResult.rows[0];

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
            containerName =
                await startContainer(
                    problem.memory_limit_mb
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
}

module.exports = { judgeSubmission };