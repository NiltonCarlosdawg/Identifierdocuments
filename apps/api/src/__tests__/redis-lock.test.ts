/**
 * scripts/redis.sh não pode deixar o redis-server (daemon) com o watchdog.lock de quem o chamou.
 * A 30/11/2026 o Redis arrancado pelo deploy ficou com o lock: o run.sh deixou de vigiar a API
 * e os deploys falharam com "watchdog ocupado há mais de 3 minutos".
 */
import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const app = mkdtempSync(join(tmpdir(), "docid-redislock-"));
const bin = join(app, "bin");
mkdirSync(join(app, "scripts"), { recursive: true });
mkdirSync(bin);
copyFileSync(join(import.meta.dir, "..", "..", "scripts", "redis.sh"), join(app, "scripts", "redis.sh"));
// redis-server falso: deixa um processo em segundo plano (como o daemon) e marca "a correr".
writeFileSync(join(bin, "redis-server"), `#!/bin/bash
d=$(dirname "$1"); nohup sleep 30 >/dev/null 2>&1 & echo $! > "$d/fake.pid"; touch "$d/up"`);
writeFileSync(join(bin, "redis-cli"), `#!/bin/bash
[ -f "$(dirname "$2")/up" ] && echo PONG`);
chmodSync(join(bin, "redis-server"), 0o755);
chmodSync(join(bin, "redis-cli"), 0o755);

afterAll(async () => {
  await Bun.spawn(["bash", "-c", `kill $(cat ${join(app, "redis", "fake.pid")}) 2>/dev/null; true`]).exited;
  rmSync(app, { recursive: true, force: true });
});

test("o daemon arrancado com o watchdog.lock aberto não fica com o lock", async () => {
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, REDIS_URL: join(app, "redis", "redis.sock"), REDIS_PASSWORD: "teste" };
  // Como o run.sh e o deploy-server.sh: lock no fd 9, depois redis.sh ensure.
  const run = Bun.spawn(["bash", "-c", `cd ${app} && exec 9>watchdog.lock && flock -n 9 && bash scripts/redis.sh ensure && echo arrancou`], { env, stdout: "pipe" });
  expect(await run.exited).toBe(0);
  expect(await new Response(run.stdout).text()).toContain("arrancou");
  // O "daemon" continua a correr, mas o lock tem de estar livre.
  const free = Bun.spawn(["bash", "-c", `cd ${app} && flock -n watchdog.lock -c "echo livre"`], { stdout: "pipe" });
  await free.exited;
  expect((await new Response(free.stdout).text()).trim()).toBe("livre");
});
