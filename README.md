# MultiPaaS Control

Manages MultiPaaS clients and nodes.

**Live:** https://jf4.dev/multipaas-control, with made-up clients and nodes only. The first visit after a quiet spell is slower. [How it's online, and how to switch it off](docs/going-online.md).

**Status:** works, for demos. [Plan](docs/plan.md) · [How it talks to nodes](docs/node-protocol.md) · [How the public site hands over requests](docs/site-contract.md) · [Issues](https://github.com/joeflack4/multi-paas-control/issues)

**For Joe:** the [board](https://jf4.dev/multipaas-control-board), and the [private board](https://jf4.dev/multipaas-control-private-board) with its [private repo](https://github.com/joeflack4/multi-paas-control-private) for security, accounts and hosting.

## Start it

```sh
npm ci
npm run dev                                   # Database, made-up nodes, server and pages, at http://localhost:4300
CONTROL_DEV=1 npm run control -- setup-link   # The link for the first owner. Open it and make a passkey
```

`npm run control` lists what else the command line can do, such as a link for an owner who lost their passkey, or ending all passkeys of a person at once. Settings are in [.env.example](.env.example).

**The local database is for development only.** The Postgres that `npm run dev` starts asks nobody for a password, so every program on your computer can read and change it. Keep only made-up data in it. Outside development, Control starts only with a database that proves who it is (`sslmode=verify-full`), and without the owner's database address.

**Requests from the public site** come in at `/intake/v1/`, on the server's own port: `http://localhost:4301` in development. `npm run demo:site-request` hands over a made-up one. For the real site on this computer:

```sh
CONTROL_DEV=1 npm run control -- add-site-key <kid> <public key>   # Both are printed by `npm run control:key` in the site's repo
```

Then start the site with `CONTROL_URL=http://localhost:4301`. The made-up nodes send their events there too (`STANDIN_EVENTS=0` turns that off).

The made-up nodes have helpers for trying things, such as a node that is down, at `/_test/<node>/`. They need no pass, so they are off unless you start with `STANDIN_TEST_HELPERS=1`.

**Online:** [going-online.md](docs/going-online.md) puts a demo with made-up data on Cloud Run.

Checks: `npm test`, `npm run typecheck`, `npm run e2e` (pages with made-up answers) and `npm run e2e:real` (pages, server and made-up nodes together).

**Two parts:** `CONTROL_PART=app` serves the pages, `CONTROL_PART=intake` only what the site and the nodes send to. In development one server is both. Which settings each needs is in [the plan](docs/plan.md#security).

## Licence

[GNU General Public License, version 3](LICENSE). You may use, change and share this, and what you share must stay under the same licence.
