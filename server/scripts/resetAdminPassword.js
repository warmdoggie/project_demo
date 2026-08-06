require("../config/env");

const { resetDefaultAdminPassword } = require("../services/authService");
const { getPool } = require("../repositories/postgresRepository");

async function main() {
  const password = process.env.DEFAULT_ADMIN_PASSWORD || "";

  if (!password || password === "admin123") {
    throw new Error("Set DEFAULT_ADMIN_PASSWORD in .env to a non-default password before resetting.");
  }

  const user = await resetDefaultAdminPassword();
  console.log(`Reset password for ${user.email}`);
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => getPool().end().catch(() => undefined));
