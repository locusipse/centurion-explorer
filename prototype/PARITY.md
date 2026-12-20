# Explorer prototype parity review

The local D3 prototype covers the 19 workflows from the original Explorer review. Some workflows still open the standard viewer for specialist tools. Keep the standard routes available alongside `/prototype`. The prototype requires `EXPLORER_PROTOTYPE=1` and is excluded from hosted mode.

## Run investigation

| Workflow | Where to start | What to verify |
| --- | --- | --- |
| Open a run by ID | Run history → Open ID | An off-page ID opens the requested run. An unavailable ID remains in the URL with an error. |
| Trace parallel work | Graph → child card | Both successful and failed siblings show their own status and duration. Back restores the selected parent group. |
| Inspect a failed call | Inspector → Attempts | Choose an attempt and call. Input and Output show the retained payload or explain the capture policy. Follow the recorded event. |
| Share an event | Timeline → Copy link | Reload selects the exact sequence, including events outside the first page. Run-wide events have no invented stage owner. |
| Recognize live and waiting states | Run heading and connection indicator | The run status stays distinct from a stale connection. Recovery and completion preserve the selected event. |
| Work through a failure list | Filter runs → Failed | Page through matches and narrow the current page. Back restores query, scroll, selection and camera. |
| Jump to a stage | Search workspace or the stage list | Cmd/Ctrl K searches loaded runs and stages, including from Overview. Use Open ID for an unloaded run. |
| Read multiline prompts | Inspector → Input | Switch between readable text, formatted content and the recorded representation when available. |
| Inspect installed Lua | Lua or Workflows → Source & contract | Read versioned source and modules alongside the input contract. |
| Navigate the graph | Graph toolbar and stage list | Fit, zoom and select stages. The outline stays available when cards are outside the viewport. |
| Understand execution order | Timeline or Stage walkthrough | Timeline uses recorded events. The walkthrough steps at a fixed interval. Use recording playback for captured media. |
| Start from the dashboard | Overview | Counts span discovery pages. Follow a failure into its event. |
| Compare executions | Compare | Choose a baseline across pages. Unavailable explicit baselines stay unavailable. |
| Investigate files and changes | Workspace | Inspect files, snapshots, changes and spec revisions. Full workspace opens the standard viewer. |
| Follow retained documents | Inspector → Documents | Check the retained bytes and follow the producing stage where recorded. |
| Review process evidence | Evidence | Scope to an activity and call. Logs, output following, recording playback, artifact downloads and terminal sessions use existing endpoints. |
| Manage bundles and versions | Workflows | Compare installed versions, contracts and modules. Full catalog and version run history open standard pages. |
| Handle optional operations | Decisions, Workspace and Evaluations | Grants and configured services control actions. Review gate answers, steering, spec review and evaluation launches before confirmation. |
| Use the keyboard and small layouts | Skip to main content or toggle a panel | In run history use arrows, Home and End. Enter opens the focused run. Escape dismisses compact panels. Check the tablet inspector and phone drawer. |

## Evaluation comparisons

Compare two saved revisions, select the exact graded runs, then open a check. Copy link retains the stage and check names and both report IDs. Swap preserves the check and reverses added versus removed. Back to comparison restores the changed-only filter. A missing side can still be inspected. A stale or incomplete target must never select an unrelated check.

## Reproduce the checks

Build the server and install the prototype dependencies as described in [Setup](README.md). From the repository root run the following commands.

```sh
npm test
npm --prefix prototype test
CENTURION_WORKFLOW=/path/to/centurion-workflow FIREFOX_BIN=/path/to/firefox npm --prefix prototype run test:acceptance
```

The server suite checks routing, data and permissions. The prototype suite exercises the built bundle with fixtures, including paging, payload omissions, stale responses, comparison edge cases and browser history. The two prototype Firefox scenarios use disposable daemon databases and the v7 workflow engine. One follows a waiting run through disconnect, restart, completion and reload. The other opens both children of a mixed parallel group and returns to the selected group after each visit. Neither requires a paid evaluation.

Run the [standard viewer acceptance suite](../docs/guides/browser-acceptance-test.md) separately. Its results cover the existing routes. For visual review, check desktop, tablet and 320-pixel layouts with real reports. Include a missing check, swap, settings, reload, keyboard search and a run waiting for input. Browser viewport checks do not establish physical device or assistive technology compatibility.
