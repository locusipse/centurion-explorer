# Follow process output

On an activity log, select **Follow process output** for an attempt whose worker publishes approved lines. Configure the producer's private evidence directory through the same local or tenant setting used for recordings. The pane follows stdout and stderr, shows withheld lines and keeps the most recent 128 rows. Refresh the logs page to discover a newly opened feed. [Worker publication contract](https://github.com/locusipse/products/blob/main/centurion/adrs/centurion-0079-publish-approved-attempt-output.md)

Set `CENTURION_HOST_TESTS` to the Centurion host test binary and `FIREFOX_BIN` to Firefox. Run `npm run test:output` to watch a real process publish stdout before it exits, report an error on stderr and retry in a separate attempt.

