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
There are two project boards. This repo is public, so choose the place for each issue before you write it:

| Board | For | Issues are in |
|---|---|---|
| [jf4.dev/multipaas-control-board](https://jf4.dev/multipaas-control-board) (project 30) | Features, bugs and ideas. Everybody can read the issues | `joeflack4/multi-paas-control` |
| [jf4.dev/multipaas-control-private-board](https://jf4.dev/multipaas-control-private-board) (project 38) | Open security weaknesses, and accounts, hosting and client setup | [`joeflack4/multi-paas-control-private`](https://github.com/joeflack4/multi-paas-control-private) |

- When unsure, use the private one: an issue can move from there to here by writing it again, but what was public stays known.
- Write every issue, PR, commit and log here as public text. Addresses, account names and the list of what is weak in the online demo are in the private repo's `docs/online-demo.md`.
- When a weakness is fixed, say so here without the details that would help somebody else's attack.
- When you start work on a GitHub issue, set its project board Status to "In Progress".
- When it is merged or closed, set its Status to "Done".
- Push your work and merge your own PRs once your local tests pass, unless Joe asked otherwise. Changes to sign-in, account deletion, secrets or personal data get a separate review by another agent before merging.
