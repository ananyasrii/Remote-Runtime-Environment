const express = require("express");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const PORT = 4000;
const app = express();
async function runTestCase(filepath, testCase) {

    const input = fs.readFileSync(testCase.input);

    return new Promise((resolve) => {

        const run = spawn("docker", [
            "run",
            "--rm",
            "-i",
            "-v",
            `${filepath}:/app/submission.cpp:ro`,
            "cpp-runtime",
            "bash",
            "-c",
            "g++ submission.cpp -o program && ./program"
        ]);

        let output = "";
        let error = "";

        run.stdout.on("data", (data) => {
            output += data.toString();
        });

        run.stderr.on("data", (data) => {
            error += data.toString();
        });

        run.stdin.write(input);
        run.stdin.end();

        run.on("close", (code) => {

            const expected = fs.readFileSync(
                testCase.expected,
                "utf8"
            ).trim();

            const actual = output.trim();

            resolve({
                code,
                actual,
                expected,
                error
            });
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

    fs.writeFileSync(filepath, code);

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
            filepath,
            testCase
        );

        results.push(result);

        if (result.code !== 0) {
            break;
        }

        if (result.actual !== result.expected) {
            break;
        }
    }

    fs.unlinkSync(filepath);

    const failed = results.find(
        result =>
            result.code !== 0 ||
            result.actual !== result.expected
    );

    if (failed) {

        if (failed.code !== 0) {
            return res.json({
                status: "RUNTIME_ERROR",
                results
            });
        }

        return res.json({
            status: "WRONG_ANSWER",
            results
        });
    }

    res.json({
        status: "ACCEPTED",
        results
    });
});


app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});