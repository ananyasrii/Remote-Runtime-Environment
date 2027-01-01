const express = require("express");
const config = require("./config");
const db = require("./db");
const routes = require("./routes");

const app = express();
app.use(express.json({ limit: "256kb" }));
app.use(routes);

app.use((error, req, res, next) => {
  const isClientError = error.status >= 400 && error.status < 500;
  if (!isClientError) console.error("Unhandled error:", error);
  res.status(isClientError ? error.status : 500).json({
    status: isClientError ? "INVALID_REQUEST" : "SERVER_ERROR",
    error: isClientError ? "Invalid or too large request body" : "Internal server error",
  });
});
db.query("SELECT NOW()")
  .then(() => console.log("PostgreSQL connected"))
  .catch((error) => console.error("PostgreSQL connection failed:", error));

app.listen(config.port, () => {
  console.log(`API running on port ${config.port}`);
});