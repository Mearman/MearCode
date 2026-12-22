# Contributing

MearCode is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code) (upstream). It is not affiliated with, endorsed by or maintained by T3 Tools, Inc., and upstream's contribution rules do not apply to this repository.

## Reporting

Report bugs and suggest features in [MearCode's issues](https://github.com/Mearman/MearCode/issues), not upstream's. Say whether upstream T3 Code has the same bug, if you checked. Report a vulnerability privately, as [SECURITY.md](./SECURITY.md) describes.

## Pull requests

The README says how to [keep a change portable](./README.md#keeping-changes-portable) between this fork and upstream and how to [fix a bug](./README.md#fixing-bugs). In short: one standalone change per pull request, and a bug fix says whether upstream has the bug.

<a id="one-problem"></a>

- Fix one problem, with every change it needs across contracts, server, clients, tests and docs.
- Use a conventional commit title, such as `fix(web): new threads no longer spike CPU`.
- Say what was wrong, what you changed and how you checked it. UI changes need before and after screenshots.
- If an agent wrote the change, name the model and harness.
- Run `vp run check:changed` before you push. CI runs the full suite.

## Offering a change upstream

Upstream contributions are made from [Mearman/t3code](https://github.com/Mearman/t3code), on a branch that starts from upstream's `main`, and follow [upstream's contribution rules](https://github.com/pingdotgg/t3code/blob/main/CONTRIBUTING.md).

## Setup

See the [development runbook](docs/operations/00_development.md#first-checkout).
