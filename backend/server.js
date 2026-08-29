const express = require("express");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const PORT = 4000;
const app = express();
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

    const input = fs.readFileSync(testCase.input);

    return new Promise((resolve) => {

        let timedOut = false;
        let output = "";
        let error = "";

        const run = spawn("docker", [
            "exec",
            "-i",
            containerName,
            "./program"
        ]);

        const timeout = setTimeout(async () => {

            timedOut = true;

            await cleanupContainer(containerName);

        }, 2000);

        run.stdout.on("data", (data) => {
            output += data.toString();
        });

        run.stderr.on("data", (data) => {
            error += data.toString();
        });

        run.stdin.write(input);
        run.stdin.end();

        run.on("close", async (code) => {

            clearTimeout(timeout);

            if (timedOut) {
                resolve({
                    code: null,
                    actual: output.trim(),
                    expected: fs.readFileSync(
                        testCase.expected,
                        "utf8"
                    ).trim(),
                    error,
                    verdict: "TIME_LIMIT_EXCEEDED"
                });
                return;
            }
            const oomKilled = await isContainerOOMKilled(
        containerName
    );

    if (oomKilled) {

        resolve({
            code,
            actual: output.trim(),
            expected: fs.readFileSync(
                testCase.expected,
                "utf8"
            ).trim(),
            error,
            verdict: "MEMORY_LIMIT_EXCEEDED"
        });

        return;
    }
            const expected = fs.readFileSync(
                testCase.expected,
                "utf8"
            ).trim();

            const actual = output.trim();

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

    const code = req.body.code;

    const filename = `submission-${Date.now()}.cpp`;
    const filepath = path.join(process.cwd(), filename);

    let containerName;

    try {

        fs.writeFileSync(filepath, code);
        containerName = await startContainer(filepath);
        const compilation = await compileCode(containerName);

        if (!compilation.success) {

            return res.json({
                status: "COMPILATION_ERROR",
                error: compilation.error
            });
        }

        const testCases = [
            {
                input: "problems/sum/test1.in",
                expected: "problems/sum/test1.out"
            },
            {
                input: "problems/sum/test2.in",
                expected: "problems/sum/test2.out"
            },
            {
                input: "problems/sum/test3.in",
                expected: "problems/sum/test3.out"
            }
        ];

       const results = [];

for (const testCase of testCases) {

    const result = await runTestCase(
        containerName,
        testCase
    );

    results.push(result);

    if (result.verdict !== "ACCEPTED") {
        break;
    }
}

const failed = results.find(
    result => result.verdict !== "ACCEPTED"
);

if (failed) {

    return res.json({
        status: failed.verdict,
        results
    });
}

res.json({
    status: "ACCEPTED",
    results
});}

       catch (error) {

        res.status(500).json({
            status: "SERVER_ERROR",
            error: error.message
        });

    } finally {

        if (containerName) {
            await cleanupContainer(containerName);
        }

        if (fs.existsSync(filepath)) {
            fs.unlinkSync(filepath);
        }
    }
});


app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});