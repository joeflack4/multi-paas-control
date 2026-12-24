# How Control talks to a node

**Status: agreed, and built on both sides.** The node's own copy, with what a MultiPaaS node does and doesn't have, is [docs/control-protocol.md in MultiPaaS](https://github.com/joeflack4/MultiPaaS/blob/main/docs/control-protocol.md). Both repos run the same signature cases. This copy also holds what only the made-up nodes have so far, such as `view`.

Schemas: [`src/shared/node-protocol.ts`](../src/shared/node-protocol.ts). Signature cases that both sides run: [`contract/control-passes.json`](../contract/control-passes.json).

## Rules

1. Control asks the node over HTTPS, under `/control/v1/`. The node may send events to Control.
2. Each node has its own keys. One leaked key opens one node.
3. Every request names the person behind it. The node writes down each change and each look at text, with that name.
4. **The client can switch it off at the node.** No request from Control can switch it on, and there is no address for it.
5. Control can never make a tool looser than the agents file, or raise a limit above the ceiling set at the node.
6. No message text in any answer or event, except from the one address that is for it.
7. Names are one line; longer words, such as a reason or a detail, may have line breaks and tabs. Neither has other control characters or half characters. Dates are between 2000 and 2100, with an offset of at most 14 hours. Lists and objects lie at most 64 deep in each other. An answer about one run has that run's `id`, and the state has the node's own id. Otherwise Control takes the whole answer as one that makes no sense.
8. Unknown fields in an answer are ignored. Unknown fields in a request body are refused.
9. Control removes characters that reorder text.

## Keys

- **Control to node:** an Ed25519 key pair for each node. Control keeps the private half. The node has only the public half, in a setting, as a list so that keys can be changed without a gap: `AGENTS_CONTROL_PUBLIC_KEYS` = `{"<kid>": "<base64url of 32 bytes>"}`.
- **Node to Control (events):** another pair, the other way round. The node keeps the private half.
- Other settings: `AGENTS_CONTROL_NODE` (the node's id, for `aud`), `AGENTS_CONTROL_URL`, and `AGENTS_CONTROL_EVENT_KEY` = `{"kid", "key"}`, the 32 private bytes as base64url.
- No list set means no connection: every `/control/` address answers 404.

## The pass

`Authorization: Bearer <JWT>`, `alg` is `EdDSA`, header has `kid`.

| Claim | Value |
|---|---|
| `iss` | `multipaas-control` |
| `aud` | The node's id, such as `acme-main` |
| `sub`, `name` | The person: a lasting id, and the name to show |
| `iat`, `exp` | `exp` is at most 60 seconds after `iat` |
| `jti` | Random, 32 hex characters |
| `use` | `read`, `text` or `change` |
| `method`, `path` | Exactly as sent. `path` includes the query, such as `/control/v1/runs?status=failed` |
| `body_sha256` | SHA-256 of the body as sent, in hex. Of nothing, if there is no body |
| `reason` | Why, 3 to 300 characters. Needed for `text` and `change` |

**The node checks,** in this order, and answers 401 with `wrong_pass` if any fails, without saying which:
1. `kid` is known, the signature is right, `alg` is `EdDSA`
2. `iss`, `aud`, `exp` (no leeway), `iat` at most 30 seconds ahead, `exp - iat` at most 60
3. `method`, `path` and `body_sha256` match the request
4. `use` is the one that the address needs, and `reason` is there if needed
5. `jti` wasn't used before. Needed for `text` and `change`

Then, in this order: `switched_off`, `unsupported`, then `changes_off` or `text_off`. An unknown address gets `unsupported` with any right pass, whatever its `use`.

## What the client allows

Set at the node by the client: `connection` is `full`, `read` or `off`, and two more switches, `text` and `decisions`, each `true` or `false`. `text_until`, if the node has it, is when `text` goes off again by itself. A node starts as its deployment says (`AGENTS_CONTROL_CONNECTION`), and that is `off` if nothing is said. `text` and `decisions` start as `false`. After that, only an owner at the client changes it, in the node's own dashboard.

| State | Answer |
|---|---|
| `off` | Every address: 403 `switched_off`, with `since`. Nothing else is told |
| `read` | Changes: 403 `changes_off` |
| `text: false` | Text: 403 `text_off` |
| `decisions: false` | Approving or refusing a run: 403 `decisions_off`. It's the client's business decision, such as a refund |

## Errors

`{"error": "words for a person", "code": "..."}`

| Status | `code` | |
|---|---|---|
| 401 | `wrong_pass` | |
| 403 | `switched_off`, `changes_off`, `text_off`, `decisions_off` | The client's choice |
| 404 | `not_found` | |
| 404 | `unsupported` | This node's version doesn't have it. Control hides the button |
| 409 | `changed` | The state isn't what `expected` said |
| 409 | `maybe_done` | A retry could repeat a change |
| 409 | `wrong_state` | Such as stopping a run that ended |
| 409 | `paused` | A retry or a decision while its agent is paused |
| 403 | `paused_by_client` | Control can't resume what the client paused |
| 422 | `looser`, `above_ceiling`, `invalid` | |
| 429 | `too_many` | A retry above `runs_per_minute`, or more requests than the node wants to answer |
| 503 | `node_fault` | Such as no database. A node that is down answers whatever its host does |

## Read (`use: read`)

| Address | Gives |
|---|---|
| `GET /status` | Everything for the list and the top of the page, in one answer: version, services with health, connection, `can` (what this version supports), pauses, counts, cost today and limits. Also, if the node counts them: `last_run_at`, and `app_refused_24h`, the requests of the client's app that it refused (`wrong_key`, `too_many`, `invalid`) |
| `GET /agents` | Agents, versions, pauses, and each tool with `file_mode` and `mode` (what holds now) |
| `GET /limits` | Each limit: `value`, `file_value`, `ceiling`, and use now |
| `GET /runs` | Short lines, newest first. Filters: `status`, `agent`, `org`, `reason_code`, `user`, `request_id`, `since` (inclusive), `until` (not inclusive), `limit` (50, at most 100), `cursor`. An unknown filter: 422 |
| `GET /runs/{id}` | One run with its steps, **without text** |
| `GET /metrics?from&to&bucket=hour\|day` | Runs by status, cost, tokens, time taken, tool failures, and `unconfirmed`: done, but the app's own check didn't agree |
| `GET /changes?cursor` | What changed at the node, newest first: started, version, limits, tools, pauses, connection. With who |
| `GET /view` | What the client's own people see in their node's dashboard: `parts`, each with `id`, `name`, `shown` (what holds) and `file_shown` (what the deployment says), and who changed it last. In `can` as `view` |
| `GET /check` | The node tests itself: database, model provider (without a paid call), the app's tools address, clock |

**Without text** means: `message`, `answer`, the model's words, tool arguments and results, evidence details, and a run's own `reason` are left out. The reason that a person writes for a pause or a change isn't text in this sense, and is shown. In their place is their length, such as `"message_chars": 212`. What stays: ids, tool names, statuses, rules, times, tokens, cost and `reason_code`.

- **Who:** `by` is a name to show. `via` says from where: `client`, `control` or `node`. The node also keeps the person's id from the pass.
- **Days** are in UTC, also for cost limits.
- **`stopping`** is true while a run was asked to stop and hasn't yet. Its status stays `running`.
- **Refused runs** have the status `done` and the outcome `refused`. `reason_code` is null.

In each point of `GET /metrics`, three numbers count some of the runs in `done`. All are whole numbers and may be left out:

| Field | Counts | Left out |
|---|---|---|
| `unconfirmed` | Done, but the app's own check didn't agree. A MultiPaaS node sends 0, as this can't happen there | If no agent has a check |
| `handed_over` | The outcome is neither a success for that agent nor `refused` | If the node doesn't count it |
| `refused_claims` | The agent said it was done and the app's check disagreed at least once, whatever the final outcome. Runs, not disagreements. Failed and stopped runs aren't counted | If no agent has a check |

Beside `points` there may be `complete_from`, a UTC time. It's there only if the node left out its oldest runs (more than 20,000 in the range). Points before that time are too low. It may be later than the last point: then no point is whole.

`handed_over`, `refused_claims` and `complete_from` were added later. A node without them is still a right one.

`reason_code` groups failures: `cost_limit_run`, `cost_limit_day`, `cost_limit_company`, `too_many_steps`, `model_unreachable`, `model_error`, `tool_failed`, `tool_unsure`, `check_failed`, `cut_off`, `stopped_by_person`, `paused`, `refused`, `other`.

## Text (`use: text`)

`POST /runs/{id}/text`, body `{}`: the texts of one run. A POST, so that it's never cached or repeated by accident. One run each time, there is no list. The node writes down each look.

## Changes (`use: change`)

Every body has `action_id` (made by Control). Sending the same one again with the same address and body gives the first answer, and does nothing. With another address or body: 422 `invalid`. Only a change that was made is remembered, so after an error the same `action_id` may be tried again. `expected` is what the person saw: if it's no longer so, 409 `changed`.

| Address | Body, besides `action_id` |
|---|---|
| `POST /runs/{id}/stop` | |
| `POST /runs/{id}/decision` | `approval_id`, `approve` |
| `POST /runs/{id}/retry` | Starts a new run from the same message, only if the old one `failed` or was `stopped` and no change was made or may have been made. Gives the new run's id |
| `POST /pause`, `POST /resume` | `agent`, or `null` for all. Working runs stop before their next step. A new run is made and ends at once. Both are `stopped` with the `reason_code` `paused`. Waiting ones keep waiting, and a decision gets 409 `paused`. **Control can resume only what Control paused** |
| `PUT /agents/{agent}/tools/{tool}` | `mode`: `ask`, `off`, or `null` for what the file says. `expected` |
| `PUT /view` | `parts`: ids to `true`, `false`, or `null` for what the file says. Only the named parts change, all or none. `expected`: the same ids, with the `shown` that the person saw. Other ids in the two: 422 `invalid`. The result has `parts` with what holds now. The client's people can't change this at the node |
| `PUT /limits/{name}` | `value`, or `null` for what the file says. At most `ceiling`. `expected` |

Each answers `{"ok": true, "action_id", "result": {...}}`.

**Approving for a client:** the person is Joe, not the client's user. The node keeps `via: control`, with the person's name and id.

## Events (node to Control)

`POST <control>/intake/v1/node-events`, signed by the node with the same kind of pass: `iss` is the node's id, `aud` is `multipaas-control`, `use` is `event`, no `sub`, `name` or `reason`.

```json
{"events": [{"id": "…32 hex…", "at": "2026-12-23T10:00:00.000Z", "type": "run_failed", "data": {"run": "…", "agent": "support", "reason_code": "model_unreachable"}}]}
```

- Types: `started` (version), `run_failed`, `run_waiting`, `limit_near` (80%), `limit_reached`, `service_unhealthy`, `service_healthy`, `connection_changed`, `changed` (as in `GET /changes`).
- `data` for each type, with nothing that is text:

| Type | `data` |
|---|---|
| `started` | `version`, `commit` |
| `run_failed` | `run`, `agent`, `reason_code` |
| `run_waiting` | `run`, `agent`, `tool` |
| `limit_near`, `limit_reached` | `limit`, `used`, `value`. For `usd_per_day` and `usd_per_day_per_company`, once a day each |
| `service_unhealthy`, `service_healthy` | `service`, `detail` |
| `connection_changed` | `mode`. No `changed` beside it |
| `changed` | The line of `GET /changes`, without `at` |

- At most 100 events and 64 KB. Control ignores an `id` it has. It takes up to 20,000 new ones a day for each key (then 429 until the next day, UTC), and keeps them 90 days, up to 20,000 for each node. A `data` with a value that isn't in the table, such as an unknown `mode`, is refused with 422; an unknown `reason_code` counts as `other`. Events are a hint: Control never acts on a node because of one.
- Answer: 200 with `{"taken", "refused"}`, how many were new and how many came while the connection was off. If all were refused for that, 403 `switched_off`. Otherwise the errors of the [site's contract](site-contract.md#errors). An event that is refused shouldn't be sent again.
- Control keeps only the fields named above, and drops others.
- With `connection: off`, the node sends one last `connection_changed`, then nothing.
- If Control can't be reached, the node drops events after a few tries. It never holds up a run.

## Versions

`GET /status` has `protocol: 1`. New fields and addresses may be added to 1. `can` tells Control which it has.

## Changed since proposal 1

- `via` beside `by`: in pauses, steps and changes. `stopping` on runs. `next` on changes.
- New codes: `wrong_state`, `paused`, `paused_by_client`, `node_fault`.
- Control can't resume a pause that the client made.
- An `action_id` used again for something else is refused. Errors aren't remembered.
- Said clearly: the order of refusals, UTC days, defaults for `GET /runs`, what refused runs look like.
- After a fresh look, 2026-12-24: the `decisions` switch, `text_until`, finding runs by `user` and `request_id`, `last_run_at`, `app_refused_24h` and `unconfirmed`. All may be missing at a node, and missing means no or not known.
- Added on 2026-12-24, asked for by Joe: `view`, what a client sees in their own dashboard, such as cost. Nothing that Control gets is reduced by it.
- Agreed with the MultiPaaS session: a pause stops working runs before their next step, and a node's connection is off unless its deployment says otherwise.
