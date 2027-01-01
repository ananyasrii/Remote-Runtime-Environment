require("dotenv").config();

function need(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }
  return value;
}

module.exports = {
  port: Number(need("PORT")),
  submitsPerMinute: Number(process.env.SUBMITS_PER_MINUTE || 30),
maxQueue: Number(process.env.MAX_QUEUE || 100),
  db: {
    host: need("DB_HOST"),
    port: Number(need("DB_PORT")),
    user: need("DB_USER"),
    password: need("DB_PASSWORD"),
    database: need("DB_NAME"),
  },
  redis: {
    host: need("REDIS_HOST"),
    port: Number(need("REDIS_PORT")),
  },
};