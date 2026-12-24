# MultiPaaS Control

Joe's private app for looking after MultiPaaS clients and the node that runs for each.

**Status:** being built. [Plan](docs/plan.md) · [How it talks to nodes](docs/node-protocol.md) · [How the public site hands over requests](docs/site-contract.md) · [Board](https://jf4.dev/multipaas-control-board)

## Start it

```sh
npm ci
npm run dev                                   # Database, made-up nodes, server and pages, at http://localhost:4300
CONTROL_DEV=1 npm run control -- setup-link   # The link for the first owner. Open it and make a passkey
```

`npm run control` lists what else the command line can do, such as a link for an owner who lost their passkey. Settings are in [.env.example](.env.example).

Checks: `npm test`, `npm run typecheck`, `npm run e2e` (pages with made-up answers) and `npm run e2e:real` (pages, server and made-up nodes together).
