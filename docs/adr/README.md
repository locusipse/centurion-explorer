# Architecture decision references

Explorer consumes the engine's [shared daemon protocol](https://github.com/locusipse/centurion-engine/blob/master/docs/adr/0014-shared-engine-daemon.md). The decision to give the TUI and web page a shared source of run events belongs to [Centurion ADR-0070](https://github.com/locusipse/centurion/blob/main/docs/adr/0070-one-run-event-stream-with-two-clients.md). The [Explorer architecture](../architecture.md) describes the implementation for the first local release.
