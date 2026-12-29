# Release rehearsal

The [video](https://github.com/locusipse/centurion-explorer/pull/27) follows one parent and four owned child runs. The first pair checks a schema and links. The links fixture fails deliberately. The parent collects both outcomes, asks for approval, and starts a second pair of checks that both pass.

The bundles use the manifest form of `"schema_version": 2`, so they need an engine that reads it; an earlier one refuses them, the published Centurion 0.4.0 among them, which has no `workflow rehearse` either. Each folder has a `rehearsal.json`, with which `centurion workflow rehearse <folder>` walks the bundle without running anything.

From the Explorer checkout, install the bundles into a fresh local database. Keep the daemon running in the first terminal.

```sh
export DEMO_DB="$PWD/rehearsal.db"
centurion-workflow --database "$DEMO_DB" bundle install examples/release-rehearsal
centurion-workflow --database "$DEMO_DB" serve
```

From the same directory in a second terminal, start the parent. Point Explorer at the absolute database path with `.sock` appended, as in the [local setup](../../docs/guides/run-locally.md).

```sh
export DEMO_DB="$PWD/rehearsal.db"
centurion-workflow --database "$DEMO_DB" run start review
centurion-workflow --database "$DEMO_DB" interaction list
```

Open **Workflow graph** on the parent. To reproduce the opening pause, use `run pause <parent-id>` and then `run resume <parent-id>` with the same CLI and database. Answer the launch prompt with `interaction answer <interaction-id> approve`.

Each child waits for its own start approval before running a 3.5-second timer. Use `interaction list` to find the next pending prompt. For the staggered finish, approve schema first and links after schema completes. Approve the parent's findings prompt to launch site and assets, then approve both children together. Open their individual graphs from the runs list to watch them beside the parent.

The completed parent records one initial pass, one initial failure and two successful verification checks.
