// Prints an Argon2id hash for ADMIN_PASSWORD_HASH. The password is read from stdin, so it never
// lands in shell history: `printf '%s' "$PW" | npm run -s hash-password -w @enshrinc/api`
import { hashPassword } from "./adminauth.ts";

let pw = "";
for await (const chunk of process.stdin) pw += chunk;
pw = pw.replace(/\r?\n$/, "");
if (pw.length < 12) { console.error("password: at least 12 characters"); process.exit(1); }
console.log(await hashPassword(pw));
