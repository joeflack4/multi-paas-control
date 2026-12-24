# How the public site hands over requests

**Status: version 1, 2026-12-23.** Control owns this contract. The site is open to everyone and Control can reach every client, so they're two services that share nothing but this.

Schemas: [`src/shared/site-contract.ts`](../src/shared/site-contract.ts). Signature cases: [`contract/site-passes.json`](../contract/site-passes.json).

## Rules

1. The site can hand over requests, and read the state of the ones it handed over. Nothing else.
2. A request starts nothing by itself. Joe looks at it and decides.
3. No card numbers, bank details, passwords or keys. The payment company holds the card, and the site sends only its ids.
4. Everything from the site is treated as written by a stranger.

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
| `kind` | `new_customer`, `new_node`, `change_plan` or `cancel` |
| `customer_id` | The site's own lasting id for this customer |
| `company`, `contact_name`, `contact_email` | `contact_email_verified` says whether the site checked it |
| `plan` | The plan's id on the site |
| `payment` | `{"provider", "customer_ref", "subscription_ref", "status"}`, or `null`. `status` is `none`, `trial`, `paid` or `failed` |
| `node` | For `new_node`, and if wanted for `new_customer`: `{"name", "region", "use", "sensitive_data"}`. `use` is up to 2,000 characters. `sensitive_data` is `none`, `personal`, `financial`, `health` or `unsure` |
| `terms_version` | The terms the customer accepted, or `null` |
| `created_at` | |

Answer: 201 (200 if it was sent before) with the state below.

## Read the state

`GET /intake/v1/site/requests/{request_id}` (`use: state`):

```json
{"request_id": "…", "state": "setting_up", "updated_at": "…", "message": "We're setting up your node.", "node_url": null}
```

- `state`: `received`, `in_review`, `needs_customer`, `setting_up`, `ready`, `declined`, `cancelled`.
- `message` is written for the customer. Joe's own notes never appear here.
- `node_url` is there only when `ready`.
- An unknown id gives 404. There is no list.
- Ask at most once a minute for each request.

## Changes of payment

The site sends `POST /intake/v1/site/payment` (`use: request`) with `event_id`, `customer_id`, `payment` and `at` when a payment starts, fails or ends. Control shows it and alerts Joe. **It never switches a node off by itself.** An event older than the last one for that customer is kept, and doesn't change the shown state.

## Errors

`{"error", "code"}`: 401 `wrong_pass`, 404 `not_found`, 409 `different`, 413 `too_long`, 422 `invalid` with `fields`, 429 `too_many`. If Control can't be reached or answers 5xx, keep the request and send it again later with the same `request_id`.
