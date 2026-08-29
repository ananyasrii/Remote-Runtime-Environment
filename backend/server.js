const express = require("express");

const { spawn } = require("child_process");
const PORT = 4000;
const app = express();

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


    app.get("/execute", (req, res) => {

    const run = spawn("docker", [
        "run",
        "--rm",
        "-v",
        `${process.cwd()}/hello.cpp:/app/hello.cpp:ro`,
        "cpp-runtime",
        "bash",
        "-c",
        "g++ hello.cpp -o program && ./program"
    ]);

    let output = "";
    let error = "";

    run.stdout.on("data", (data) => {
        output += data.toString();
    });

    run.stderr.on("data", (data) => {
        error += data.toString();
    });

    run.on("close", (code) => {
        res.json({
            status: code === 0 ? "SUCCESS" : "RUNTIME_ERROR",
            output,
            error,
            exitCode: code
        });
    });
});


app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});