# Alerts

What is wrong right now, across clients. Made from the last answer of each node, the events that nodes send and what the public site says about payments. Making them asks no node.

The rules are in [`migrations/007_alerts.sql`](../migrations/007_alerts.sql), in the database, because the part that takes events in has no table. The words are in [`src/server/alerts.ts`](../src/server/alerts.ts).

## The kinds

| Kind | Opens when | Closes when |
|---|---|---|
| **Node down** | The last try got no answer, or the node answered with a fault, or a service is not healthy (its last answer, or a newer `service_unhealthy` event) | A newer answer has all services healthy, or the node sent `service_healthy` |
| **Many failures** | At least 5 runs failed and at least a quarter of those of the last 24 hours (the node's counts), or it reported 5 failed runs in the last hour | A newer answer has under 3 failed, or under one in ten |
| **Limit near or reached** | Today's cost is at 80% of the node's own daily limit, or the node sent `limit_near` or `limit_reached` today for a daily limit. One for the node's limit, one for the limit for one company | A newer answer is below 80% (the node's limit only), or a new UTC day began |
| **Approval waits long** | A run has waited an hour or more (the node's answer), or it sent `run_waiting` an hour ago and nothing newer is known | A newer answer says that no run waits, or the oldest for under an hour |
| **Payment failed** | The newest word of the site about a customer who is this client is `failed` | A newer word says `paid`, `trial` or `none` |

The limits for one run and the runs a minute make no alert: a run that they stop shows as a failure.

## Rules

- **One alert for one problem.** The database holds at most one open alert for each client, node, kind and limit.
- **It closes by itself,** and says when and why. A person can't close one.
- **Comes back:** within half an hour it's the same alert, which says how often it came back. Later it's a new one. A new day's limit is always a new one.
- **Not knowing isn't over.** While a node can't be reached, nothing else about it closes, and the alert says that it can't be checked.
- **Not down:** a node whose connection the client switched off (its other alerts stay), and a client who is paused. A client who has ended has no alerts. Pausing agents makes no alert.
- **Order:** only a newer word closes one. A late or repeated event changes nothing that a newer answer or event said.
- **Seen:** helpers and owners can mark one as seen. It stays where it is, and the record says who.
- **Call view:** only that client's alerts are sent.
- **No text:** an alert holds numbers and known words only. No name of a service or an agent, and nothing that a user or a customer wrote.
- Closed ones show for 7 days, and are deleted after 90.

## How sure

| Shown | Means |
|---|---|
| Sure, as of the node's last answer | Control asked, and the node said so then |
| The node reported it itself | From an event. Control hasn't asked since |
| Likely: one try got no answer | It may be a network fault, or a node that is still waking up |
| The public site said so | A payment |

"Last word" on each alert is the time of the newest answer, event or payment that says it's so. It isn't the time of looking.

## When they're worked out

- As events and payments arrive.
- When a node's state is kept, such as after "Check now".
- When a page asks for them, because an approval becomes long only by waiting.

`checkAlerts` in `src/server/alerts.ts` works out all of them. There is no timer yet (issue 65), so while nobody uses Control nothing changes unless a node or the site sends something, and nothing is sent to anybody (issue 29). A node that stays quiet because it's down is only noticed when somebody asks it.
