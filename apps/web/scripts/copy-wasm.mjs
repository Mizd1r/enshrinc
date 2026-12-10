// Copies the SHRINCS WASM build (crates/shrincs-wasm) next to the app so the worker can stream it.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
const src = new URL("../../../target/wasm32-unknown-unknown/release/shrincs_wasm.wasm", import.meta.url);
const dst = new URL("../public/shrincs.wasm", import.meta.url);
if (!existsSync(src)) {
  console.error("shrincs_wasm.wasm not built: cargo build --release -p shrincs-wasm --target wasm32-unknown-unknown");
  process.exit(1);
}
mkdirSync(new URL("../public/", import.meta.url), { recursive: true });
copyFileSync(src, dst);
