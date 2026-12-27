# Putting Control online

Two ways. **The MVP** (below) is a demo with made-up data, on an existing Google project and a free database. **[Later, for real clients](#later-for-real-clients)** is the proper setup: a project of its own and Google's sign-in gate.

Of this, only the Neon project exists yet. The containers are checked on every push to `main` that changes more than docs ([image.yml](../.github/workflows/image.yml)), with a Postgres of our own. The commands for Google and Neon **have not been run**, except `setup-online.sh --dry-run`.

## The MVP

| What | Where |
|---|---|
| `multipaas-control` | For people (`CONTROL_PART=app`): `https://multipaas-control-358109219573.us-central1.run.app`. Cloud Run, project `portfolio-demos-517703`, region `us-central1`. Open to the internet: the app's passkey sign-in is the gate |
| `multipaas-control-intake` | For nodes and the public site (`CONTROL_PART=intake`): `https://multipaas-control-intake-358109219573.us-central1.run.app`. They send to `/intake/v1/` there. Takes signed passes only |
| `multipaas-control-demo-nodes` | The seven made-up nodes: `https://multipaas-control-demo-nodes-358109219573.us-central1.run.app`. It refuses everything without a pass signed by Control |
| Database | A free Neon project, `multipaas-control`, database `neondb`, owner `neondb_owner` |

The first two are one image. All run from 0 instances with 512 Mi: at most 1, and 2 for the intake, with 20 requests at once. The intake has its own identity, which can read its database address and nothing else: it has no key of any node. **Made-up data only.** Nothing here may hold a real client.

The names are repository variables. [setup-online.sh](../scripts/setup-online.sh) sets them, with these defaults, and [deploy.yml](../.github/workflows/deploy.yml) reads them.

### In order

All by the **coordinator**, from a fresh `main` of this repository with `npm ci` done, on the owner's computer (`gcloud` and `gh` signed in, `jq` installed). **Joe** has step 8 only.

No secret is printed or put into a command's arguments. They go through files that only you can read, in one folder:

```sh
umask 077
D=~/.multipaas-control-online && mkdir -p "$D"
var() { gh variable get "$1" --repo joeflack4/multi-paas-control; }    # Reads a repository variable
```

The steps use `$D`, `var` and, from step 2, `$OWNER`: in a new shell, run these lines and step 2 again.

**1. Google and GitHub (coordinator).** Look first, then do it. It makes the four identities (three that run, one that deploys), the image repository, four empty secrets, the three services (with Google's "hello" page for now), the sign-in for GitHub, the rights and the repository variables. Running it again changes only what is missing.

```sh
scripts/setup-online.sh --dry-run
scripts/setup-online.sh
```

**2. The database (coordinator).** The Neon project `multipaas-control` exists. Its owner's address is in the Keychain. It is read into a shell variable, never into a file or onto the screen, and set to the direct host (no `-pooler`) and to `sslmode=verify-full`:

```sh
OWNER="$(security find-generic-password -s multipaas-control-neon-url -w)"
OWNER="${OWNER%%\?*}?sslmode=verify-full"
OWNER="${OWNER/-pooler./.}"
```

To make such a project again: `npx neonctl auth`, then `npx neonctl projects create --name multipaas-control`, with the answer sent straight into a file of mode 600 (it holds the password), and from there into the Keychain.

**3. Tables, and the passwords of the app's two users (coordinator).**

```sh
CONTROL_OWNER_DATABASE_URL="$OWNER" npm run control -- migrate
gh variable set CONTROL_MIGRATED --repo joeflack4/multi-paas-control --body "$(scripts/schema_id.sh)"    # The deploy asks for this
HOST="${OWNER#*@}" && HOST="${HOST%%/*}"
CONTROL_OWNER_DATABASE_URL="$OWNER" npm run control -- set-role-passwords "$HOST" --app-out "$D/app-url" --intake-out "$D/intake-url"
```

**4. The keys and the made-up data (coordinator).**

```sh
openssl rand -base64 32 | tr -d '\n' > "$D/encryption-key"
npm run control -- demo-event-keys --out "$D/event-keys.json"
CONTROL_OWNER_DATABASE_URL="$OWNER" CONTROL_KEY_ENCRYPTION_KEY="$(cat "$D/encryption-key")" \
  npm run control -- demo-setup "$(var CONTROL_DEMO_URL)" --keys-out "$D/standin-keys.json" --event-keys-in "$D/event-keys.json"
```

Both commands are safe to run again. `demo-setup` refuses another encryption key than the one the nodes' keys were made with.

**5. The secrets (coordinator).**

```sh
PROJECT=$(var CONTROL_GCP_PROJECT_ID)
save() { gcloud secrets versions add "$(var "$1")" --data-file="$2" --project="$PROJECT"; }
save CONTROL_SECRET_DATABASE_URL "$D/app-url"
save CONTROL_SECRET_INTAKE_DATABASE_URL "$D/intake-url"
save CONTROL_SECRET_KEY "$D/encryption-key"
save CONTROL_SECRET_DEMO_EVENT_KEYS "$D/event-keys.json"
gh variable set CONTROL_DEMO_STANDIN_KEYS --repo joeflack4/multi-paas-control < "$D/standin-keys.json"    # Public halves only
```

**6. Switch on and deploy (coordinator).** Only after step 3: `migrate` comes before every deploy. This first time there is no old version to stop.

```sh
gh variable set CONTROL_DEPLOY --repo joeflack4/multi-paas-control --body on
gh workflow run deploy.yml --repo joeflack4/multi-paas-control -f service=all
```

The run ends by checking the three live addresses ([check_live.sh](../scripts/check_live.sh)): health, security headers, `robots.txt`, that the intake refuses requests without a pass and has nothing for people, that the app has no intake, that the server counts the sender's real address, and that the demo nodes have no test helpers. It fails loudly if one of these doesn't hold. A failed check doesn't take the service down: [switch it off](#switching-it-off) if in doubt.

If Google refuses the deploy for lack of a right such as `run.operations.get`: the deployer has `roles/run.developer` on the three services only, which hasn't been tried with a real deploy. Say which right is missing before adding one for the whole project.

**7. The first owner's link (coordinator).** Make it and give it to Joe at once: it works for 30 minutes, once, and whoever opens it first is the owner.

```sh
CONTROL_OWNER_DATABASE_URL="$OWNER" CONTROL_ORIGIN="$(var CONTROL_ORIGIN)" npm run control -- setup-link
```

**8. Make a passkey (Joe).** Open the link, and make a passkey on that address. This is Joe's only step. Simplest: `scripts/open-owner-link.sh` does step 7 and opens the link in your browser without showing it.

**9. Tidy up (coordinator).** Sign-in works and the list shows seven nodes. `CONTROL_OWNER_DATABASE_URL="$OWNER" npm run control -- check-record` says that all lines are as written. Then `rm -r "$D"; unset OWNER`. The secrets stay in Secret Manager, and the owner's address in the Keychain.

A lost passkey: step 7 with `recovery-link "<name>"` in place of `setup-link`.

### Later versions

The order is always: **`migrate` from this computer first, then deploy.** `migrate` also writes the limits of [caps.ts](../src/server/caps.ts) into the database. The deploy stops unless the variable `CONTROL_MIGRATED` matches the files of the version it deploys. That only says that somebody set it: the workflow can't look into the database.

If `migrations/` or `caps.ts` changed (step 2 first, for `$OWNER`), stop the old version before `migrate`, as it may not work with the new tables. The deploy opens the services again.

```sh
for s in "$(var CONTROL_SERVICE)" "$(var CONTROL_INTAKE_SERVICE)"; do
  gcloud run services update "$s" --ingress=internal --region="$(var CONTROL_GCP_REGION)" --project="$(var CONTROL_GCP_PROJECT_ID)"
done
CONTROL_OWNER_DATABASE_URL="$OWNER" npm run control -- migrate
gh variable set CONTROL_MIGRATED --repo joeflack4/multi-paas-control --body "$(scripts/schema_id.sh)"
gh workflow run deploy.yml --repo joeflack4/multi-paas-control
```

Otherwise only the last line. Events that nodes send while the intake is closed are lost.

A deploy opens what it deploys to the internet. So to keep a service closed, also switch deploying off.

### Settings

| Service | Name | Value |
|---|---|---|
| Control | `CONTROL_PART` | `app` |
| | `CONTROL_ORIGIN` | Variable `CONTROL_ORIGIN`: Control's address. Passkeys belong to it |
| | `CONTROL_DATABASE_URL`, `CONTROL_KEY_ENCRYPTION_KEY` | Secrets `multipaas-control-database-url`, `-key-encryption-key` |
| Intake | `CONTROL_PART` | `intake` |
| | `CONTROL_INTAKE_DATABASE_URL` | Secret `multipaas-control-intake-database-url`, its only secret |
| Both | `CONTROL_TRUSTED_PROXIES` | `1`, see below |
| Demo nodes | `STANDIN_KEYS` | Control's public key for each node, from variable `CONTROL_DEMO_STANDIN_KEYS` |
| | `STANDIN_EVENT_KEYS` | Each node's private event key. Secret `multipaas-control-demo-event-keys` |
| | `CONTROL_URL`, `STANDIN_EVENTS` | The intake's address, and `1` to send events there |

`CONTROL_OWNER_DATABASE_URL` is never given to a service: Control doesn't start with it. `STANDIN_TEST_HELPERS` and `CONTROL_DEV` must stay unset: both images refuse them.

### Why `CONTROL_TRUSTED_PROXIES` is 1

Control limits sign-in tries for each sender's address. It takes that address from `req.ip`, and Express is told how many proxies to believe (`trust proxy` in [app.ts](../src/server/app.ts)). With `1`, `req.ip` is the **last** entry of `X-Forwarded-For`. Cloud Run's front end adds the address it got the request from at the end, after whatever the sender wrote.

- **Too high** (2): `req.ip` is an entry that the sender wrote, so each try can claim a new address and the limit is gone.
- **Too low** (0): everybody looks like the front end, and one stranger can use up everybody's tries. Control doesn't start with 0 outside development.

On a direct `run.app` address, with no load balancer, `1` is right. Google's documentation that we found doesn't say what Cloud Run adds, so every deploy proves it with a real request: `/api/health` answers with a hash of the address that was counted (`X-Counted-As`), and the check compares it with the address it came from, while claiming another one. It also tries 45 sign-ins, each with a made-up address, and some must be refused. Both fail with a wrong number. With a load balancer in front it would be `2`: change it then.

### What is weaker than it should be

For the security email.

- **The intake's database user has no table,** only a few functions, but whoever takes over the intake can make up events for a node until its password is changed.
- **The address is public, with no gate in front.** Anyone can reach the sign-in page and the sign-in routes, and on its own address the intake. Only the app's own checks stand there. No firewall or bot protection.
- **The Google project is shared with other demos.** Its owners can read everything. `demo-deployer` has `run.admin` on the whole project and can be used from the `main` branch of any of Joe's repositories: it can't read our secrets through that right, but it can delete our services or put another program at the same address, where passkeys are still accepted by the browser. The default compute account has `Editor`, which can act as other accounts, ours too.
- **Node keys are not in a key service.** They are encrypted with a key in Secret Manager. Whoever takes over the running app, or can deploy to it, can read all of them.
- **Whoever can change `deploy.yml` or the code on `main` and start the workflow** can run any code with Control's secrets.
- **Free database plan:** only a short history to go back to, no backups of our own, no tried restore. No list of allowed addresses: the password is all that protects it.
- **The passwords were set with `ALTER ROLE`,** so they could be in the database's statement log at Neon.
- **The limits on tries are counted in memory,** for each address. A restart forgets them, and many addresses get many tries.
- **Strangers can cost something:** `/api/health` and the sign-in routes use the database, which wakes it and uses the free hours. Cloud Run's cost is held down by one instance for each service, two for the intake. No budget alert was set here.
- **The demo nodes are public.** Without Control's pass they give out one line of text, but anyone can keep their one instance busy. They forget every change when they sleep, and send events only while awake.
- **Nothing runs on a timer while Control sleeps:** old intake rows are cleaned only at start. Nobody is told when something breaks or is attacked.
- **One owner, one passkey.** A lost one needs the command line and the database owner's address.
- **The first owner's link passes through the coordinator's session.**
- **Images** are not scanned. Their base is pinned by digest, so its security fixes come only when somebody changes the digest.
- **The deploy check asks `checkip.amazonaws.com`** (or `api.ipify.org`) for the runner's own address.
- **Who read a secret** is not logged, unless data access logs are switched on.

### Switching it off

`scripts/setup-online.sh --undo-help` prints the commands, from gentle to complete: stop deploys, close the services to the internet, cut the database users off, remove everything. **Never delete the project or the pool `github`:** other apps use them.

## Later, for real clients

This is for real client data. It is not the MVP above, and **none of it has been run**. Before it: node keys in a key service ([hosting.md](hosting.md#where-control-itself-runs)). `deploy.yml` now deploys the open MVP and would need the gate back.

### Settings

| Name | Value | Where it lives |
|---|---|---|
| `CONTROL_ORIGIN` | The address people open, `https://`, no `/` at the end | Repository variable |
| `CONTROL_DATABASE_URL` | The `control_app` user, with `?sslmode=verify-full` | Secret `control-database-url` |
| `CONTROL_INTAKE_DATABASE_URL` | The `control_intake` user, with `?sslmode=verify-full`. May be left out: then nothing is taken in. **Leave it out until the intake is its own service** (issue 31), as nobody can reach it behind the gate | Not set yet |
| `CONTROL_KEY_ENCRYPTION_KEY` | 32 bytes | Secret `control-key-encryption-key` |
| `CONTROL_TRUSTED_PROXIES` | `1` | Set by the deploy workflow |
| `CONTROL_OWNER_DATABASE_URL` | The owner user. **Never give it to the service**: the app won't start | Joe's password manager |

`PORT`, `CONTROL_HOST` and `NODE_ENV` are set by the host and the image. `CONTROL_DEV` must stay unset. A later part that needs another setting has to add it here and to [deploy.yml](../.github/workflows/deploy.yml).

### In order

Set these in your shell first (the names are those of the old draft: use other ones than the MVP's):

```sh
PROJECT=...            # A new project for Control only
REGION=us-central1
REPO=joeflack4/multi-paas-control
```

#### 1. Project (Joe)

The business organization and billing account come first ([hosting.md](hosting.md#setting-up-the-first-client), steps 1 and 2). Then, and set a budget alert in the console:

```sh
gcloud projects create $PROJECT --organization=ORGANIZATION_ID
gcloud billing projects link $PROJECT --billing-account=BILLING_ACCOUNT_ID
NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
```

#### 2. Services and accounts (can be automated)

```sh
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com \
  iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com iap.googleapis.com --project=$PROJECT
gcloud beta services identity create --service=iap.googleapis.com --project=$PROJECT    # Google's account for the sign-in gate
gcloud artifacts repositories create control --repository-format=docker --location=$REGION --project=$PROJECT
gcloud iam service-accounts create control-deployer --project=$PROJECT
gcloud iam service-accounts create control-runtime --project=$PROJECT
DEPLOYER=control-deployer@$PROJECT.iam.gserviceaccount.com
RUNTIME=control-runtime@$PROJECT.iam.gserviceaccount.com
gcloud projects add-iam-policy-binding $PROJECT --member=serviceAccount:$DEPLOYER --role=roles/run.admin --condition=None
gcloud artifacts repositories add-iam-policy-binding control --location=$REGION --project=$PROJECT \
  --member=serviceAccount:$DEPLOYER --role=roles/artifactregistry.writer
gcloud iam service-accounts add-iam-policy-binding $RUNTIME --project=$PROJECT \
  --member=serviceAccount:$DEPLOYER --role=roles/iam.serviceAccountUser
```

#### 3. Let GitHub deploy without a key (can be automated)

Only this repository (by its number, which can't be taken over), only `main`, only started by hand:

```sh
REPO_ID=$(gh api repos/$REPO --jq .id)
gcloud iam workload-identity-pools create github --location=global --project=$PROJECT
gcloud iam workload-identity-pools providers create-oidc github --location=global --workload-identity-pool=github --project=$PROJECT \
  --issuer-uri=https://token.actions.githubusercontent.com/ \
  --attribute-mapping=google.subject=assertion.sub,attribute.repository_id=assertion.repository_id \
  --attribute-condition="assertion.repository_id=='$REPO_ID' && assertion.ref=='refs/heads/main' && assertion.event_name=='workflow_dispatch'"
gcloud iam service-accounts add-iam-policy-binding $DEPLOYER --project=$PROJECT --role=roles/iam.workloadIdentityUser \
  --member=principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/github/attribute.repository_id/$REPO_ID
```

#### 4. Database (Joe)

Which database is not decided. A paid Neon project of its own fits as the app is now: its address works with `sslmode=verify-full`. Cloud SQL's usual connection from Cloud Run (a local socket) would be refused by that rule, so it needs more work first.

In the database's console: make a database `control`, owned by an owner user that may create users (`CREATEROLE`). Use the direct address, not the pooled one. Turn on backups or point-in-time restore. Keep the owner's address in your password manager.

#### 5. Tables and the app's user (Joe, on his own computer)

From a fresh `main` with `npm ci` done. `read -rs` keeps the password out of the shell's history: paste `postgresql://OWNER:PASSWORD@HOST/control?sslmode=verify-full`.

```sh
read -rs CONTROL_OWNER_DATABASE_URL && export CONTROL_OWNER_DATABASE_URL
npm run control -- migrate
psql "$CONTROL_OWNER_DATABASE_URL&sslrootcert=system"    # sslrootcert=system is for psql only
# \password control_app      then \q
```

Give `control_app` a long random password from the password manager. Not tried: whether a hosted database accepts `\password`.

#### 6. The two secrets (Joe)

```sh
openssl rand -base64 32 | tr -d '\n' | gcloud secrets create control-key-encryption-key --data-file=- --project=$PROJECT
read -rs APP_DB    # postgresql://control_app:PASSWORD@HOST/control?sslmode=verify-full
printf '%s' "$APP_DB" | gcloud secrets create control-database-url --data-file=- --project=$PROJECT; unset APP_DB
for s in control-key-encryption-key control-database-url; do
  gcloud secrets add-iam-policy-binding $s --project=$PROJECT --member=serviceAccount:$RUNTIME --role=roles/secretmanager.secretAccessor
done
```

Keep a copy of the encryption key in the password manager, apart from the database and its backups. If it's lost, every node needs a new key.

```sh
gcloud secrets versions access latest --secret=control-key-encryption-key --project=$PROJECT | pbcopy
```

#### 7. The address (Joe decides)

Passkeys belong to this name, so changing it later ends them all. Either a domain of the business, or Cloud Run's own address:

```sh
ORIGIN=https://control-$NUMBER.$REGION.run.app
```

A domain of your own needs extra setup that isn't written here.

#### 8. Repository variables (can be automated), then switch on (Joe)

```sh
gh variable set CONTROL_GCP_PROJECT_ID --repo $REPO --body $PROJECT
gh variable set CONTROL_GCP_REGION --repo $REPO --body $REGION
gh variable set CONTROL_GCP_WIF_PROVIDER --repo $REPO --body projects/$NUMBER/locations/global/workloadIdentityPools/github/providers/github
gh variable set CONTROL_GCP_DEPLOYER_SA --repo $REPO --body $DEPLOYER
gh variable set CONTROL_GCP_RUNTIME_SA --repo $REPO --body $RUNTIME
gh variable set CONTROL_ORIGIN --repo $REPO --body $ORIGIN
# Joe, when everything above is done:
gh variable set CONTROL_DEPLOY --repo $REPO --body on
```

#### 9. First deploy (Joe)

```sh
gh workflow run deploy.yml --repo $REPO
```

#### 10. Let yourself through the gate (Joe)

```sh
gcloud run services add-iam-policy-binding control --region=$REGION --project=$PROJECT \
  --member=serviceAccount:service-$NUMBER@gcp-sa-iap.iam.gserviceaccount.com --role=roles/run.invoker
gcloud iap web add-iam-policy-binding --resource-type=cloud-run --service=control --region=$REGION --project=$PROJECT \
  --member=user:YOUR_GOOGLE_ACCOUNT --role=roles/iap.httpsResourceAccessor
```

Use a Google account of the business organization, with two-step sign-in.

#### 11. The first owner (Joe, on his own computer)

With `CONTROL_OWNER_DATABASE_URL` still set as in step 5:

```sh
CONTROL_ORIGIN=$ORIGIN npm run control -- setup-link
```

Open the link within 30 minutes and make a passkey. It works once. Then `unset CONTROL_OWNER_DATABASE_URL`. A lost passkey: the same with `recovery-link "<name>"`.

#### 12. Check (Joe)

- In a private window, the address asks for Google's sign-in first, and another Google account is refused.
- Sign in with the passkey. The list of nodes opens.
- `npm run control -- check-record` says that all lines are as written.

### Each later version

If it has a new file in `migrations/`, run step 5's `npm run control -- migrate` first. Then step 9.

### Switching it off

From gentle to complete. None of these needs a deploy.

| To | Do |
|---|---|
| Stop new deploys | `gh variable set CONTROL_DEPLOY --repo $REPO --body off` |
| Stop anyone opening it from the internet | `gcloud run services update control --ingress=internal --region=$REGION --project=$PROJECT` (back: `--ingress=all`) |
| Cut it off from its data | In the database, as the owner: `ALTER ROLE control_app NOLOGIN;` then stop open connections or restart the database (back: `LOGIN`) |
| Remove the service | `gcloud run services delete control --region=$REGION --project=$PROJECT` |
| Remove everything | Export what you need, then `gcloud projects delete $PROJECT` and delete the database in its console |

If you think Control was broken into: cut it off the internet, then have each client's node switch the connection off (only the client can, at the node), and give every node a new key.

### Not known yet

- Whether any Google or database command above works as written: none was run.
- Which database, and its monthly cost. hosting.md guesses Control costs about as much as one quiet node.
- Whether Google's sign-in gate works with Google's own sign-in screen for Joe's account, or needs one set up by hand. It depends on the account being in the organization.
- Whether `CONTROL_TRUSTED_PROXIES=1` is right behind Cloud Run with the gate. If it's wrong, the limit on sign-in tries counts the wrong address.
- How the database is backed up elsewhere, and a tried restore.
- The service sleeps when nobody uses it (`--min-instances 0`). Work on a timer needs something else then: [alerts](alerts.md) are only worked out when something arrives or somebody looks.
