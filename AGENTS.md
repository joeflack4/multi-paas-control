# Working on MultiPaaS Control

Read `docs/plan.md` first. It says what each part is for, and the order.

- **Made-up data only.** Never name or describe a real client in code, issues, PRs or screenshots. No secrets anywhere, also not in logs.
- **`src/shared` is the contract** between server, pages and stand-in nodes. Change it on purpose, and in its own commit.
- **Every write is on record.** One that reaches a node, a key, a person's rights or hosting goes through the two steps (`actions`): show what will happen, then confirm.
- **The server decides** who may do what. A hidden button is not protection.
- **Text of a client's users** is never stored, logged or put in an error.
- Zod checks everything that comes in: from pages, nodes and the site. SQL uses parameters.
- Plain, short English, in the app and docs. Dark mode, and usable at 390 px.
- **Tests:** PRs run no checks on GitHub, to save Actions minutes (Joe, 2026-12-26). Run the tests that matter for your change on your own computer, then merge. GitHub runs them all on `main`: look at that run, and fix `main` first if it fails.
- Small PRs. Your local tests must pass. PRs that change something visible need a short demo video in `docs/media/pr/<branch>/`.
- No Claude or AI attribution in commits or PRs.

## Tickets
- When you start work on a GitHub issue, set its project board Status to "In Progress".
- When it is merged or closed, set its Status to "Done".
- Push your work and merge your own PRs once your local tests pass, unless Joe asked otherwise. Changes to sign-in, account deletion, secrets or personal data get a separate review by another agent before merging.
