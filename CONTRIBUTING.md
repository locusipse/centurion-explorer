# Contributing to centurion-explorer

Create a branch from the latest `main`. Keep each pull request focused on one change. Include the steps to reproduce a bug and a regression test when possible.

Use Node.js 22 or later. Run `npm ci` and `npm test`. To check the gates against a released Centurion too, set `EXPLORER_TEST_CENTURION_RELEASE` to the `bin` directory of Centurion 0.4.0; without it that test is skipped. To rehearse the example bundles, set `EXPLORER_TEST_CENTURION_MANIFEST` to a `centurion` that has `workflow rehearse`. For run browsing, follow the [browser acceptance guide](docs/guides/browser-acceptance-test.md).

Run `git diff --check`, sign off your commits with `git commit -s` and describe the checks you ran in your pull request. Use synthetic examples and remove personal paths, run data and credentials from logs and screenshots.

For a suspected security issue, contact the maintainers privately before sharing details in a public issue.
