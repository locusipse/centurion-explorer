import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "../test/acceptance/explorer.mjs";
import { query } from "../dist/engine.js";
import { manifest } from "../test/manifest.mjs";

test(
  "D3 preserves a linked event through a daemon outage and completion",
  { timeout: 90000 },
  async () => {
    await withExplorer(
      async ({ dir, cli, page, origin, socket, stopDaemon, startDaemon }) => {
        const script = join(dir, "review.lua");
        await writeFile(
          script,
          'workflow.complete(workflow.interact("approval",[[{"version":1,"type":"approval","prompt":"Publish the report?"}]]))',
        );
        const { id } = await cli("script", "run", script);
        const waitForText = (selector, text) =>
          page.waitForFunction(
            (selector, text) =>
              document
                .querySelector("#host")
                ?.shadowRoot?.querySelector(selector)
                ?.textContent.includes(text),
            {},
            selector,
            text,
          );
        const checkSelection = async () => {
          assert.equal(
            new URLSearchParams(new URL(page.url()).hash.slice(1)).get("event"),
            "1",
          );
          assert.deepEqual(
            await page.evaluate(() =>
              Array.from(
                document
                  .querySelector("#host")
                  .shadowRoot.querySelectorAll(
                    "#content .event[aria-current=true]",
                  ),
                (row) => row.dataset.act,
              ),
            ),
            ["event:1"],
          );
        };
        await page.goto(origin);
        await page.waitForFunction(() =>
          document.querySelector("#host")?.shadowRoot?.querySelector(".review"),
        );
        assert.equal(
          await page.evaluate(
            () =>
              document
                .querySelector("#host")
                .shadowRoot.querySelector(".review a").pathname,
          ),
          "/runs",
        );
        await page.goto(origin + "/prototype#ref=" + id + "&event=1");
        await waitForText("#head", "Waiting user");
        await waitForText("#content .event.exact", "");
        await checkSelection();
        const { interactions } = await query(socket, "local", "run.get", {
          run_id: id,
        });
        await stopDaemon();
        await waitForText(".connection", "Stale");
        await checkSelection();
        await startDaemon();
        await cli("interaction", "answer", interactions[0].id, "approve");
        await waitForText("#head", "Completed");
        await waitForText(".connection", "Live");
        await checkSelection();
        await page.reload();
        await waitForText("#content .event.exact", "");
        await checkSelection();
      },
    );
  },
);

async function prepareBranch({ dir, cli }) {
  const bundle = join(dir, "branch");
  await mkdir(bundle);
  await writeFile(
    join(bundle, "bundle.json"),
    JSON.stringify(manifest({
      name: "branch",
      version: 1,
      entry: "main.lua",
      lua_version: "5.5",
      engine_version: "lua-5.5-v7",
      authorized_principals: ["local"],
      input_contract: {
        schema_version: 1,
        additional_properties: false,
        required: { fail: "boolean" },
      },
    })),
  );
  await writeFile(
    join(bundle, "main.lua"),
    `
    if json.decode(workflow.input()).fail then
      return workflow.fail([[{"code":"failed_check"}]])
    end
    return workflow.complete("{}")
  `,
  );
  await cli("bundle", "install", bundle);
}

test(
  "D3 opens both siblings of a mixed fan-out and returns to the selected group",
  { timeout: 90000 },
  async () => {
    await withExplorer(async ({ dir, cli, page, origin, socket }) => {
      const script = join(dir, "fan.lua");
      await writeFile(
        script,
        `
      workflow.children("lanes", {
        workflow="branch@1", concurrency=2, on_failure="collect_all",
        items={
          {key="pass",input=[[{"fail":false}]]},
          {key="fail",input=[[{"fail":true}]]}
        }
      })
      return workflow.complete("{}")
    `,
      );
      const { id } = await cli(
        "script",
        "run",
        script,
        "--engine-version",
        "lua-5.5-v7",
      );
      await page.goto(origin + "/#ref=" + id);
      const waitFor = (selector) =>
        page.waitForFunction(
          (selector) =>
            !!document
              .querySelector("#host")
              ?.shadowRoot?.querySelector(selector),
          {},
          selector,
        );
      const click = async (selector) => {
        const element = await page.waitForSelector("#host >>> " + selector);
        await element.click();
      };
      await waitFor(".card.child.Failed");
      await waitFor(".card.child.Completed");
      await click(".card.children");
      const group = page.url();
      assert.ok(new URLSearchParams(new URL(group).hash.slice(1)).get("sel"));
      const { runs } = await query(socket, "local", "run.list", {});
      for (const status of ["Failed", "Completed"]) {
        const child = runs.find(
          (run) =>
            run.parent_run_id === id && run.status === status.toLowerCase(),
        );
        assert.ok(child, status);
        await click(".card.child." + status);
        await page.waitForFunction(
          (id) => new URLSearchParams(location.hash.slice(1)).get("ref") === id,
          {},
          child.id,
        );
        await page.goBack();
        await waitFor(".card.child." + status);
        assert.equal(page.url(), group);
      }
    }, prepareBranch);
  },
);
