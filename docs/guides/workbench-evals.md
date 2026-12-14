# Run local Workbench evals

Set `EXPLORER_EVAL_WORKBENCH` to the absolute path of the Workbench
checkout and `EXPLORER_EVAL_STORE` to its absolute evidence store path.
Set `EXPLORER_EVAL_CENTURION` when the Centurion binary is outside the
server's path. Use Python 3.12 or newer. Keep the usual Centurion socket
configuration to open run history from eval results.

Open **Evals** to select registered evidence, edit settings, save a
revision, and run the grade, workflow replay, or a new document-handoff
workflow. Use **Compare eval runs**
to select a baseline and candidate. Results retain their configuration
revision and per-check evidence. This controls the local Workbench runner.
It is available in local Explorer with the explicit configuration above.
[Set up Workbench evidence](https://github.com/locusipse/product-workbench#open-evals-in-explorer)

When Workbench has a prepared live submission registered, choose it under
**Live evals**. Review the execution profile, both submission digests, the
estimate, and the budget, then press **Launch live eval**. Workbench runs the eval
in the background. Reopen the job from **Live job history** to inspect its
state, recorded run IDs, and final checks. Finished jobs appear in run
comparisons. A walkthrough verified in the eval is available for download.
