const express = require("express");
const config = require("./config");
const db = require("./db");
const routes = require("./routes");

const app = express();
app.use(express.json());
app.use(routes);

db.query("SELECT NOW()")
  .then(() => console.log("PostgreSQL connected"))
  .catch((error) => console.error("PostgreSQL connection failed:", error));

app.listen(config.port, () => {
  console.log(`API running on port ${config.port}`);
});