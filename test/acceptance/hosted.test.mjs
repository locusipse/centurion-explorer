import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { withExplorer } from "./explorer.mjs";

test(
  "hosted reads bind signed reviewers to their daemon on every request",
  { timeout: 90000 },
  () =>
    withExplorer(async (alpha) =>
      withExplorer(async (beta) => {
        const keys = await generateKeyPair("ES256");
        const key = { ...(await exportJWK(keys.publicKey)), kid: "fixture" };
        const host = "review.example.test",
          issuer = "https://identity.example.test",
          audience = "explorer-test";
        const policy = {
          origin: "https://" + host,
          issuer,
          audience,
          jwks: { keys: [key] },
          tenants: [alpha, beta].map(({ socket }, i) => ({
            id: String(i),
            socket,
            members: [{ subject: "viewer-" + i, scope: "local" }],
          })),
        };
        const path = join(alpha.dir, "hosted.json");
        await writeFile(path, JSON.stringify(policy));
        const script = join(alpha.dir, "result.lua");
        await writeFile(
          script,
          'workflow.complete([[{"outcome":"private-alpha-result"}]])',
        );
        const { id } = await alpha.cli(
          "script",
          "run",
          script,
          "--engine-version",
          "lua-5.5-v7",
        );
        const portProbe = createServer().listen(0, "127.0.0.1");
        await once(portProbe, "listening");
        const port = portProbe.address().port;
        await new Promise((resolve) => portProbe.close(resolve));
        const server = spawn(process.execPath, ["dist/server.js"], {
          env: {
            ...process.env,
            PORT: String(port),
            EXPLORER_HOSTED_CONFIG: path,
          },
          stdio: "ignore",
        });
        const token = (subject, aud = audience, expiry = "2m") =>
          new SignJWT({})
            .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: "fixture" })
            .setIssuer(issuer)
            .setAudience(aud)
            .setSubject(subject)
            .setIssuedAt()
            .setExpirationTime(expiry)
            .sign(keys.privateKey);
        const read = (route, jwt) =>
          new Promise((resolve, reject) => {
            get(
              {
                hostname: "127.0.0.1",
                port,
                path: route,
                headers: {
                  host,
                  ...(jwt ? { authorization: "Bearer " + jwt } : {}),
                },
              },
              (response) => {
                let body = "";
                response.setEncoding("utf8");
                response.on("data", (chunk) => (body += chunk));
                response.on("end", () =>
                  resolve({
                    status: response.statusCode,
                    text: async () => body,
                  }),
                );
              },
            ).on("error", reject);
          });
        try {
          for (let i = 0; i < 100; i++) {
            try {
              await read("/runs");
              break;
            } catch {
              await sleep(40);
            }
          }
          const one = await token("viewer-0"),
            two = await token("viewer-1");
          assert.match(await (await read("/", one)).text(), /data-standalone/);
          for (const route of ["/", "/prototype.js", "/prototype/data", "/prototype/workflows"]) {
            assert.equal((await read(route)).status, 401);
          }
          const workspace = "/prototype/data?ref=" + id;
          assert.ok(JSON.parse(await (await read(workspace, one)).text()).data.some(run => run.source === id));
          assert.ok(!(await (await read(workspace, two)).text()).includes(id));
          assert.equal((await read("/prototype/decisions?run="+id,two)).status,404);
          assert.equal((await read("/prototype/evaluations",one)).status,404);
          for (const bad of [
            undefined,
            await token("stranger"),
            await token("viewer-0", "other"),
            await token("viewer-0", audience, 1),
          ]) {
            assert.equal((await read("/runs", bad)).status, 401);
          }
          await alpha.page.goto(alpha.origin + "/runs/" + id);
          await alpha.page.waitForSelector('#overview [data-state="completed"]');
          assert.match(
            await (await read("/runs/" + id, one)).text(),
            /private-alpha-result/,
          );
          for (const route of [
            "/runs/" + id,
            "/runs/" + id + "/logs",
            "/compare?left=" + id + "&right=" + id,
          ]) {
            const res = await read(route, two);
            assert.equal(res.status, 404);
            assert.ok(!(await res.text()).includes("private-alpha-result"));
          }
          assert.match(
            await (await read("/runs/" + id + "/events", two)).text(),
            /not_found/,
          );
          policy.tenants[0].members = [];
          await writeFile(path, JSON.stringify(policy));
          assert.equal(
            (await read("/runs/" + id + "/events", one)).status,
            401,
          );
        } finally {
          const done = once(server, "exit");
          server.kill();
          await done;
        }
      }),
    ),
);
