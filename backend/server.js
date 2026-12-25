const express = require("express");
const { judgeSubmission } = require("./judge");
const config = require("./config");
const db = require("./db");
const { redisConnection, executionQueue } = require("./queue");
const PORT = config.port;
const { Worker } = require("bullmq")
const app = express();
app.use(express.json());
const routes = require("./routes");
app.use(routes);
const {
  startContainer,
  copySourceToContainer,
  compileCode,
  runTestCase,
  cleanupContainer,
} = require("./sandbox");
const executionWorker = new Worker(
    "execution",judgeSubmission,
    {
        connection: redisConnection,
        concurrency: 3
    }
);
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




app.listen(PORT, () => {

    console.log(
        `Server running on port ${PORT}`
    );
});

