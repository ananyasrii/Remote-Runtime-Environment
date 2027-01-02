const { randomUUID } = require("crypto");
const {spawn} = require("child_process");
const MAX_OUTPUT_BYTES = 64 * 1024; 
async function startContainer(memoryLimitMb) {
    return new Promise((resolve, reject) => {
        const containerName =
            `submission-${randomUUID()}`;
     const container = spawn("docker", [
    "run", "-d",
    "--name", containerName,
    "--label", "judge=1",
    "--label", `judge.started=${Date.now()}`,

    "--user", "65534:65534",
    "--read-only",
    "--tmpfs", "/box:rw,exec,nosuid,size=64m,mode=1777",
    "--tmpfs", "/tmp:rw,nosuid,size=16m,mode=1777",

    "--memory", `${memoryLimitMb}m`,
    "--memory-swap", `${memoryLimitMb}m`,
    "--cpus", "0.5",
    "--pids-limit", "64",
    "--ulimit", "nofile=64:64",

    "--network", "none",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",

    "cpp-runtime", "sleep", "infinity"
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
            "cat > /box/submission.cpp"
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
async function compileCode(containerName) {
    return new Promise((resolve) => {
        const compile = spawn("docker", [
            "exec", containerName,
"timeout", "-s", "KILL", "10s",
"g++", "-std=gnu++17","-O2", "submission.cpp", "-o", "program"
        ]);
        let error = "";
        compile.stderr.on("data", (data) => {
    if (error.length < 16 * 1024) error += data.toString();
});

compile.on("close", (code) => {
    if (code === 0) {
        resolve({ success: true });
        return;
    }
    const message = code === 137
        ? "Compilation timed out (10 s) or ran out of memory"
        : error;
    resolve({ success: false, error: message });
});
    });
}

async function runTestCase(
    containerName,
    testCase,
    timeLimitMs
) {

    const input =
        Buffer.from(testCase.input);

    return new Promise((resolve) => {

        let output = "";
        let outputBytes = 0;
let outputLimitHit = false;
        let error = "";
        let finished = false;

        const startTime = Date.now();
        const timeoutSeconds = timeLimitMs / 1000;
        const run = spawn("docker", [
            "exec",
            "-i",
            containerName,
            "timeout", "-k", "1", `${timeoutSeconds}s`, "./program"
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

        }, timeLimitMs + 2000);


        run.stdout.on("data", (data) => {
    outputBytes += data.length;
    if (outputBytes > MAX_OUTPUT_BYTES) {
        if (!outputLimitHit) {
            outputLimitHit = true;
            run.kill("SIGKILL");
        }
        return; 
    }
    output += data.toString();
});

run.stderr.on("data", (data) => {
    if (error.length < MAX_OUTPUT_BYTES) {
        error += data.toString();
    }
});
run.on("error", (err) => console.error("docker exec failed:", err));
run.stdin.on("error", () => {});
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

            if (outputLimitHit) {
    resolve({
        testCaseId: testCase.id,
        actual: "",
        expected,
        error,
        verdict: "OUTPUT_LIMIT_EXCEEDED",
        executionTimeMs
    });
    return;
}
            if (code === 124 || (code === 137 && executionTimeMs >= timeLimitMs)) {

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
async function setMemoryLimit(containerName, memoryLimitMb) {
    return new Promise((resolve, reject) => {
        const update = spawn("docker", [
            "update",
            "--memory", `${memoryLimitMb}m`,
            "--memory-swap", `${memoryLimitMb}m`,
            containerName
        ]);
        let error = "";
        update.stderr.on("data", (data) => { error += data.toString(); });
        update.on("close", (code) => {
            if (code === 0) resolve();
            else reject(new Error(error));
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
module.exports = {
  startContainer,
  copySourceToContainer,
  compileCode,
  runTestCase,
  cleanupContainer,
  setMemoryLimit
};