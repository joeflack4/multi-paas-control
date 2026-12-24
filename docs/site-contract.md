# How the public site hands over requests

**Status: version 1.3, agreed with the site's session on 2026-12-24.** Control owns this contract. The site is open to everyone and Control can reach every client, so they're two services that share nothing but this.

Schemas: [`src/shared/site-contract.ts`](../src/shared/site-contract.ts). Signature cases: [`contract/site-passes.json`](../contract/site-passes.json).

## Rules

1. The site can hand over requests, and read the state of the ones it handed over. Nothing else.
2. A request starts nothing by itself. Joe looks at it and decides.
3. No card numbers, bank details, passwords or keys. The payment company holds the card, and the site sends only its ids.
4. Everything from the site is treated as written by a stranger.

5. Dates are ISO 8601 with an offset of at most 14 hours, between 2000 and 2100. Texts have no control characters and no characters that can't be seen (Unicode `Cf`: zero-width ones, soft hyphens, ones that turn the direction). Only `use` may have line breaks and tabs. Otherwise 422 `invalid`. So the site should take these out, or ask the customer to, before it sends. Some emoji hold a zero-width joiner too.

## Signing

The site has an Ed25519 key pair. Control has the public half. `Authorization: Bearer <JWT>`, `alg` is `EdDSA`, header has `kid`.

| Claim | Value |
|---|---|
| `iss`, `aud` | `multipaas-site`, `multipaas-control` |
| `iat`, `exp` | `exp` at most 60 seconds after `iat` |
| `jti` | Random, 32 hex characters. Used once |
| `use` | `request` or `state` |
| `method`, `path`, `body_sha256` | Exactly as sent. `path` includes the query |

Never sign in a browser. The site's server does it.

## Hand over a request

`POST /intake/v1/site/requests` (`use: request`), at most 32 KB:

| Field | |
|---|---|
| `request_id` | Made by the site: 32 random hex characters. Sending it again gives the first answer. With other contents: 409 |
| `kind` | `new_node`, also for a customer's first one. `new_customer` is somebody who signed up without asking for a node. `change_plan`, `cancel` |
| `customer_id` | The site's own lasting id for this customer. If Control doesn't know it, it's a new customer, whatever the `kind` |
| `company`, `contact_name`, `contact_email` | The first two may be `null`. `contact_email_verified` is `true` only if this person showed that the address is theirs, such as by opening a link that was sent only there |
| `plan` | The plan's id on the site |
| `payment` | `{"provider", "customer_ref", "subscription_ref", "status", "mode", "ends_at"}`, or `null`. `status` is `none`, `trial`, `paid` or `failed`. A first payment that isn't confirmed yet, or a plan that ended, is `none`. `mode` is `standin`, `test` or `live`: only `live` is real money. `ends_at` is when a cancelled plan ends, or `null` |
| `node` | For `new_node`, and if wanted for `new_customer`: `{"name", "region", "use", "expected_use", "sensitive_data"}`. `region` is `any`, `us`, `eu`, `uk`, `other` or `null`. `use` is up to 2,000 characters. `expected_use` is in runs a month: `trying`, `small` (up to 1,000), `medium` (up to 20,000), `large` (more) or `unsure`. `sensitive_data` is `none`, `personal`, `financial`, `health` or `unsure` |
| `terms_version` | The terms the customer accepted, or `null` |
| `created_at` | When the customer asked |

Answer: 201 (200 if it was sent before) with the state below.

## Read the state

`GET /intake/v1/site/requests/{request_id}` (`use: state`):

```json
{"request_id": "…", "state": "setting_up", "updated_at": "…", "message": "We're setting up your node.", "node_url": null}
```

- `state`: `received`, `in_review`, `needs_customer`, `setting_up`, `ready`, `declined`, `cancelled`.
- `message` is written for the customer. Joe's own notes never appear here.
- `node_url` is there only when `ready`, and always https.
- An unknown id gives 404. There is no list.
- Ask at most once a minute for each request.

## Changes of payment

The site sends `POST /intake/v1/site/payment` (`use: request`) with `event_id`, `customer_id`, `plan` (its id or `null`), `payment` and `at` when a payment starts, fails or ends, or the plan changes. Control shows it and alerts Joe. **It never switches a node off by itself.** An event older than the last one for that customer is kept, and doesn't change the shown state.

Answer: 201 with `{"event_id", "taken": true}`. The same `event_id` again gives 200 with the same answer, and changes nothing. With other contents: 409 `different`. A `customer_id` that Control doesn't know: 404 `not_found`, so send that customer's request first, then this again.

## Deleting

The site decides how long a customer's data is kept, and tells Control. `POST /intake/v1/site/delete` (`use: request`) with `delete_id` (32 random hex characters), `customer_id`, `request_id` (or `null` for everything of this customer) and `at`.

- **One request:** Control deletes what the customer typed in it and its payment details. Its id and state stay, so that the same `request_id` can't come again as something new. Reading its state then gives 404.
- **Everything:** all of that customer's requests, their contact details and payment events.
- **A customer who became a client** is Joe's business record by then: what came from the site is deleted, the client and its node stay, and Joe is told. Control never switches a node off because of this.
- Answer: 200 with `{"delete_id", "taken": true}`, also for a repeat, and also if there was nothing to delete.
- Control keeps a line in its record that something was deleted and when, without the data.
- **A safety net:** what the site never asks to delete, Control deletes 27 months after the site last sent anything about that customer, unless they are a client.

## Errors

`{"error", "code"}`: 401 `wrong_pass`, 404 `not_found`, 409 `different`, 413 `too_long`, 422 `invalid` with `fields`, 429 `too_many`. 429 comes for too many in a minute, and also above 1,000 new requests, 5,000 payments or 1,000 deletions a day (UTC), or above 100 requests or 1,000 payments for one customer. A repeat doesn't count. Send it again later, not at once. If Control can't be reached or answers 5xx, keep the request and send it again later with the same `request_id`.
