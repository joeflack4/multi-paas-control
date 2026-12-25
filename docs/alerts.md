# Alerts

What is wrong right now, across clients. Made from the last answer of each node, the events that nodes send and what the public site says about payments. Making them asks no node.

The rules are in [`migrations/007_alerts.sql`](../migrations/007_alerts.sql), in the database, because the part that takes events in has no table. The words are in [`src/server/alerts.ts`](../src/server/alerts.ts).

## The kinds

| Kind | Opens when | Closes when |
|---|---|---|
| **Node down** | The last try got no answer, the node answered with a fault, Control can't read it (it refused the key, answered nonsense or isn't set up for Control), or a service is not healthy (its last answer, or a newer `service_unhealthy` event) | A newer answer or `service_healthy` leaves no service unhealthy, and no more services unknown than while it was open. "No answer" also closes when the node sends a signed event after that try, and "no answer", a fault or "can't read" when the node answers again |
| **Many failures** | At least 5 runs failed and at least a quarter of those of the last 24 hours (the node's counts), or it reported 5 failed runs in the last hour | A newer answer has under 3 failed, or under one in ten |
| **Limit near or reached** | Today's cost is at 80% of the node's own daily limit, or the node sent `limit_near` or `limit_reached` today for a daily limit. One for the node's limit, one for the limit for one company | A newer answer is below 80% (the node's limit only), or a new UTC day began |
| **Approval waits long** | A run had waited an hour or more when the node answered. It "may be waiting" when it had waited less then, or the node sent `run_waiting` an hour ago and nothing newer is known | A newer answer says that no run waits, or the oldest for under an hour, or the node reports that the run failed |
| **Payment failed** | The newest word of the site about a customer who is this client is `failed` | A newer word says `paid`, `trial` or `none`, or the customer is linked to another client, or the site had it deleted |

When a service was said to be unhealthy, and a newer answer names none but knows fewer than before, the alert stays as a warning: part of the node may be down. Services are only counted, as their names aren't kept: a service that was never known doesn't keep it open.

The limits for one run and the runs a minute make no alert: a run that they stop shows as a failure.

## Rules

- **One alert for one problem.** The database holds at most one open alert for each client, node, kind and limit.
- **It closes by itself,** and says when and why. A person can't close one.
- **Comes back:** within half an hour it's the same alert, which says how often it came back, and isn't seen any more. Later it's a new one. A new day's limit is always a new one.
- **Not knowing isn't over.** While a node can't be reached, nothing else about it closes, and the alert says that it can't be checked.
- **Not down:** a node whose connection the client switched off (its other alerts stay), and a client who is paused. A client who has ended has no alerts. Pausing agents makes no alert.
- **Order:** only a newer word closes one. A late or repeated event changes nothing that a newer answer or event said.
- **Seen:** helpers and owners can mark one as seen. It stays where it is, and the record says who. A warning that becomes a problem isn't seen any more.
- **Deleted:** when the site has what it sent deleted, the alert keeps only that it was closed, and the payment alerts of that client that had closed before go, also when none is open. The delete waits for nobody: if somebody is just marking the alert, it closes at the next look.
- **Numbers that make no sense** (below 0, or above a million million) count as not said.
- **Call view:** only that client's alerts are worked out and sent.
- **No text:** an alert holds numbers and known words only. No name of a service or an agent, and nothing that a user or a customer wrote.
- Closed ones show for 7 days, and are deleted after 90.

## How sure

| Shown | Means |
|---|---|
| Sure, as of the node's last answer | Control asked, and the node said so then |
| The node reported it itself | From an event. Control hasn't asked since |
| Likely: one try got no answer | It may be a network fault, or a node that is still waking up |
| May still wait | An approval: it began waiting, and nothing newer is known. A node sends nothing when a run is decided |
| The public site said so | A payment |

"Last word" on each alert is the time of the newest answer, event or payment that says it's so. It isn't the time of looking.

## When they're worked out

- As events and payments arrive.
- When a node's state is kept, such as after "Check now".
- When a page asks for them, because an approval becomes long only by waiting.

`checkAlerts` in `src/server/alerts.ts` works out all of them, one look at a time: all who ask during one share the next. There is no timer yet (issue 65), so while nobody uses Control nothing changes unless a node or the site sends something, and nothing is sent to anybody (issue 29). A node that stays quiet because it's down is only noticed when somebody asks it.

## When a check fails

A check that fails never undoes what was sent: the database keeps the event, payment or link, and says so in its log. A look goes on with the other nodes and clients, and the page names those that couldn't be checked, also when another is working on one just then. So no alert doesn't mean "all is well" for those.
