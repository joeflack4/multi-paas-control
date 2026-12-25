# Plan

MultiPaaS Control is Joe's private web app for looking after every MultiPaaS client and the node that runs for each. One person should be able to look after ten clients.

**Words**
- **Client:** a company that uses MultiPaaS.
- **Node:** the stack that runs for one client. Today that is one MultiPaaS service with its database. A node can hold more services later, so each node has a list of services.
- **Run:** one piece of work by an agent on a node.
- **Record:** the list of who did what. The app can add to it, and can't change it.

## Who uses it

| Role | May |
|---|---|
| Viewer | See clients, nodes, runs (without message text) and the record |
| Helper | The same, plus safe actions: stop a run, pause an agent, make a tool stricter, write notes. Approve or refuse a run only if the owner allowed it for this person |
| Owner (Joe) | Everything: limits, updates, keys, people, switching things back |

Seeing message text is a separate permission, for owners too. The server enforces all of this, not the page.

## The first two minutes of a call

A client says "the assistant is broken". The page of one node answers these from top to bottom, without another click:

| Question | Shown |
|---|---|
| Is it up? | Health of each service, when it was last seen, and "Check now" |
| Does the client's app reach it at all? | When the last run started, and requests that the node refused: wrong key, too many, not valid. A broken app looks like a quiet, healthy node |
| What changed? | One timeline: updates, limits, tools made stricter, pauses, connection changes |
| Which runs failed, and why? | Failures of the last 24 hours, grouped by reason, newest first |
| Or does it answer, but wrongly? | What is unusual against the week before: more refusals, more work that the app didn't confirm, more hand-overs, slower. Most complaints about an assistant are this, not a failure |
| Which run does the client mean? | They name a user and a time, not a run. Find by user, request id and time, shown in the client's time zone |
| What waits for a person? | Runs waiting for approval, and for how long |
| Is it a limit? | Today's cost against the limits, runs a minute |
| What can I do now? | Buttons for safe actions. Each says what will happen before it does |
| What do I tell them? | A summary without message text, ready to copy |

**"Find the fault"** runs a set of checks at once and lists what it found, worst first, each with the next step.

**Joe may be sharing his screen.** A call view shows one client only: no other client's name, node or alert appears anywhere while it's on.

**Without text, Joe can't see what the assistant said.** If that's needed, the page gives him the words to ask the client to allow it at their node, and notices when they have.

## What we take from other tools

- **[Replicated](https://docs.replicated.com/vendor/instance-insights-details)** (software that runs at the customer's): one page for each instance with version, health and last check-in. A support bundle without private data.
- **[Temporal](https://docs.temporal.io/web-ui)** (long-running jobs): one run step by step, and a reason that is kept with each reset.
- **[Heroku](https://devcenter.heroku.com/articles/releases)**: every deploy, setting and undo is a numbered release in one list. Going back is itself a new release.

## Pages

| Page | Holds |
|---|---|
| Home | What needs Joe: open alerts, waiting approvals, new requests, nodes that need a look |
| Nodes | One list: health, version, host, last deploy, cost today against limit, failures, connection |
| One node | Overview (above), Runs, Agents and tools, Limits and cost, Changes, Connection, Record |
| One run | Step by step, with each rule that applied. Text stays hidden until asked for |
| Clients, one client | Contacts, plan, notes, calls and fixes, open problems, its nodes |
| Alerts | On Home, and on the client's and node's pages: [alerts.md](alerts.md). No page for incidents yet |
| Requests | New customers and node requests from the public site |
| Setups | The checklist for a new node |
| Record | Who did what, everywhere, with filters |
| Settings | People, roles, passkeys, keys (never shown) |

## Data

Postgres. Main tables: `people`, `passkeys`, `sessions`, `clients` (with their time zone), `contacts`, `notes`, `calls`, `nodes`, `node_keys`, `node_snapshots` (the last answer of each node), `node_events`, `actions` (what was shown and confirmed), `record`, `alerts`, `site_requests`, `setups`, `setup_steps`, `changes`.

**Control never stores message text.** It passes through to the page and is gone.

## Connection to nodes

[node-protocol.md](node-protocol.md). In short:

- Control asks over HTTPS. Each request is signed, lasts at most one minute and names the person.
- Each node has its own key pair. The node only gets the public half, so a leaked node can't open anything.
- A client can switch the connection off at the node, fully or for changes only. Control then says so, and can't switch it on.
- **Sleeping nodes stay asleep.** Lists show the last known state and its age. A node is asked only when somebody opens it, presses "Check now" or confirms an action. Nodes report failures themselves, because they're awake when something fails.

## Public site

[site-contract.md](site-contract.md). The site hands over requests, signed. It can read only the state of its own requests.

## Security

| Danger | Answer |
|---|---|
| Someone gets Joe's password | There is none. Sign-in is with a passkey from the first version |
| Someone gets a lost passkey | A recovery ends the older passkeys and signs out everywhere. `revoke-passkeys` on the command line does it at once |
| Someone uses an open session | Sessions end after 12 hours, or 30 minutes without use. What an open page asks by itself doesn't count as use. A risky action, and each look at text, asks for the passkey again: one use opens that one thing, once, within 5 minutes. Signing in doesn't count |
| A stranger tries to block sign-in | Tries are counted for each address, and for each IPv6 /64 |
| A web page makes the browser act | Strict cookies, an origin check, a required header, a strict content policy |
| An action by mistake | Two steps: the server says what will happen, then the same person confirms within 5 minutes. If the node changed in between, it asks again |
| Someone hides what they did | The app's database user can only add to the record, and no other user can hold it up. Each line holds a hash of the one before. The node keeps its own record too. Refusals of signed-in people are written down, a few a minute for each |
| The database leaks | Node keys are encrypted with a key that isn't in the database |
| The app is taken over | It holds no cloud keys, and doesn't start with the database owner's address. Its database user can't make a person or a passkey: that takes a link from the command line. Whoever holds this user can still make a session for a person who is there. Hosting changes go through GitHub workflows. Clients can switch the connection off. The node never lets Control loosen a tool |
| Something from a node or the site attacks the app | Checked against a schema: sizes, how deep lists lie in each other, known values, dates between 2000 and 2100. What can't be kept counts as a bad answer, so a node can't freeze how it looks. A key that comes from outside is only looked up among our own ones. If a row or a part of a page still can't be shown, only that is missing, and the page says so |
| Words from a node or a customer pass as Control's | Control characters are refused, and the nine characters that reorder text are removed. Others that can't be seen stay, as many languages and emoji need them. The main protection: what a node or a customer wrote is a quotation, with whose it is, and can't end that quotation by itself |
| A node answers for another run or another node | An answer has to name what was asked for. Otherwise it's a bad answer |
| A node is slow or partly broken | One limit of 25 seconds for a whole preview, overview or "Find the fault". What wasn't reached is named as not checked, never as "nothing found". Lowering a limit and pausing need only the node's state and what is changed |
| Strangers send much, slowly, or many at once | The pass is checked before the body is read. Short limits for headers and body, and so many open requests and requests a minute for each address |
| A stolen key of the site or of a node fills the disk | So many requests, payments, deletions and events a day for each key, so many payments and requests for each customer, and events are kept 90 days and up to a number for each node. All numbers are in [`caps.ts`](../src/server/caps.ts), and the database counts them itself. Lists come in pages, and say when there is more |
| The part that is open to the internet is taken over | It runs apart, with no session, no key that opens a node, and a database user that has no table: only eight functions. It can't list customers. It could still make up events for a node, and requests or deletions for a customer whose id it saw, within the daily numbers, until its database password is changed |
| Someone stands between the app and its database | Outside development the database must prove who it is (TLS with `verify-full`). The local one trusts every program, and is for made-up data only |
| A node address points inside our network | HTTPS only, no private addresses, no redirects. Local addresses only in development |

**What the client's switch does, honestly:** it stops this app, and anyone who breaks into it. It doesn't stop the host: whoever runs the node's cloud project can still reach its database. Say it that way to clients. A client who wants more runs the node in their own account.

**More rules**
- **One client's assistants can be stopped by a helper. Everyone's can't.** What touches a whole node (pause or resume all, any limit) asks for the passkey each time, and so does each resume. After 5 changes by one person in 10 minutes, or the same kind of change at 3 nodes, each further one does too, and the preview says why.
- **Approving for a client is off unless the client allows it at the node,** like text. Control doesn't offer it unless the node says so. A refund is their business decision.
- **Nothing that a customer typed becomes an id, a file name, a command or a workflow input.** Joe chooses each node's id himself.
- **Updates:** Control opens a pull request that changes a client's file. Joe merges it on GitHub, with his sign-in there. Control can't merge or deploy.
- **Online:** node keys live in a key service that signs and never gives the key out, so a break-in can sign only while it lasts, and each signing is logged outside the app.
- **No language model in Control,** so text from a node can't steer anything. The summary for a client is made from counts and codes.

**Writes:** everything that reaches a node, a key, a person's rights or hosting takes the two steps. Notes, contacts and calls are saved at once, and are in the record too.

**Online later:** the addresses that nodes and the site send to are open to the internet, and the rest needn't be. So the app starts in two parts from one codebase. `CONTROL_PART` says which:

| Part | Answers | Its settings | Doesn't start with |
|---|---|---|---|
| `app` | Pages and `/api/`, for people, behind another gate. No `/intake/` | `CONTROL_ORIGIN`, `CONTROL_DATABASE_URL`, `CONTROL_KEY_ENCRYPTION_KEY`, `CONTROL_TRUSTED_PROXIES` | `CONTROL_INTAKE_DATABASE_URL`, the owner's address |
| `intake` | `/intake/v1/` and `/api/health` | `CONTROL_INTAKE_DATABASE_URL`, `CONTROL_TRUSTED_PROXIES` | `CONTROL_DATABASE_URL`, `CONTROL_KEY_ENCRYPTION_KEY`, the owner's address |
| `both` | All of it. For development, where it's the default | All of them | The owner's address, outside development |

`migrate` has to run before either starts: it also writes the numbers of `caps.ts` into the database.

## Where it runs

- **Now:** on Joe's computer, with a local Postgres and made-up nodes.
- **Later:** [hosting.md](hosting.md) compares ways to host client nodes, and says where Control itself should run.
- **Until it's online, Control is a tool for calls, not a watchman.** Nodes can't send events to a laptop, and nothing looks at them while it's shut. [Alerts](alerts.md) are worked out when something arrives or somebody looks. They reach Joe only when he opens the app, until a message goes to his phone (issue 29) and something wakes Control on a timer (issue 65).

## Stack

TypeScript everywhere. Express, Postgres with plain SQL, zod for every input. React with Vite. Vitest and Playwright. One package, one image.

- `src/shared`: types and schemas that both sides use
- `src/server`: the app's server
- `src/web`: the pages
- `src/standin`: made-up nodes that follow the protocol, for building and testing

## Order

1. **One thin slice:** sign in, list nodes, open one, see a run, stop it, see that in the record.
2. **The call:** overview, failures by reason, find the fault, agents and tools, limits, summary for the client.
3. **Clients:** contacts, notes, calls, open problems.
4. **A first security look at the core,** before more is built on it.
5. **Requests and setups:** what Joe needs to take a client quickly.
6. The real node side, once it's ready in MultiPaaS.
7. **A break-in test** by someone who didn't build it.
8. Online, after Joe's OK. Then **alerts** (built: [alerts.md](alerts.md)), with a message to his phone (not yet).
9. **Changes:** update or go back, with the difference shown first. Waits for client files and the deploy workflow in MultiPaaS.

Left for later on purpose, because one person with ten clients doesn't need them yet: a page for incidents (calls and alerts cover it), helpers and their roles beyond what the server already enforces, comparing one client's node with another's.

## Defaults we chose

- Passkeys instead of a password with a code: safer, and less work each day.
- Runs aren't copied into Control. It asks the node, and keeps only counts and events.
- "Retry" is decided by the node. It refuses when a change may already have been made.
- Times are shown in the viewer's own time zone, and kept in UTC.
