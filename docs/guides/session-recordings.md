# Play a session recording

Set `EXPLORER_RECORDINGS_DIR` to the host-owned directory of retained casts for
the configured daemon and scope. The session producer or operator places each
finalized Impulsor asciicast v3 file there as
`<run_id>.<attempt_id>.<position>.cast`. These values come from the run and
its capability call. Explorer opens files read-only.

For Centurion’s Colours Claude print profile, use the run’s host evidence
directory directly. Explorer also recognizes its three task files
(`T-001.cast` through `T-003.cast`) when the attempt file is absent and the
session receipt identifies the same profile, task, filename and digest.
The current guarded headless profile retains metadata. Opening such a cast
shows that it contains no terminal output.

Open **Activity logs**, find the attempt and choose **Play terminal recording**.
The player supports pause, seeking and replay. A recording requires full
capture and a finished session call with a SHA-256 receipt. Missing files,
digest mismatches and recordings without output are explained on the player
page. The player receives terminal output and resize events only.

To reproduce the retry in Firefox, generate the [Centurion playback fixture](https://github.com/locusipse/centurion/blob/main/docs/impulsor.md#terminal-playback-fixture).
Use the same `CENTURION_PLAYBACK_FIXTURE` directory and the engine and Firefox
paths from the [browser suite](browser-acceptance-test.md), then run `npm run test:playback`.

