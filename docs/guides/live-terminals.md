# Watch a live terminal

Set `EXPLORER_TERMINAL_SOCKET` to the absolute path of the private Centurion
terminal feed. Use the engine daemon and scope that own the runs in that
feed. Open **Live terminals** on a run page, pick an activity attempt, and
watch the current screen. Leaving the pane leaves the session running.

Explorer shows withheld or unavailable screens as status. If the session
ends, the pane uses the recorded attempt outcome and only links to playback
when a verified recording contains terminal output. Reloading the pane
resolves that same attempt. If a private Colours runtime has closed, reopen
its run socket with [Colours inspection](https://github.com/locusipse/centurion/blob/main/docs/guides/watch-a-run.md#watch-a-live-terminal). The browser cannot choose a socket, type into the terminal,
or answer a prompt.

