# Putting Control online

Nothing here has been done. No project, database or secret exists, and the commands for Google and the database **have not been run**. The container itself is checked on every pull request ([image.yml](../.github/workflows/image.yml)). Where it runs, and why: [hosting.md](hosting.md#where-control-itself-runs).

## Know this first

- **Nodes and the public site can't reach Control yet.** Everything sits behind Google's sign-in gate. The `intake` part is built and has its own database user, but isn't its own open service yet (issue 31). Until it is, no requests or node events arrive.
- **Node keys are not in a key service.** hosting.md advises Cloud KMS. Today the app reads one encryption key, kept in Secret Manager. Whoever takes over the running app can copy the node keys.

## Settings

| Name | Value | Where it lives |
|---|---|---|
| `CONTROL_ORIGIN` | The address people open, `https://`, no `/` at the end | Repository variable |
| `CONTROL_DATABASE_URL` | The `control_app` user, with `?sslmode=verify-full` | Secret `control-database-url` |
| `CONTROL_INTAKE_DATABASE_URL` | The `control_intake` user, with `?sslmode=verify-full`. May be left out: then nothing is taken in. **Leave it out until the intake is its own service** (issue 31), as nobody can reach it behind the gate | Not set yet |
| `CONTROL_KEY_ENCRYPTION_KEY` | 32 bytes | Secret `control-key-encryption-key` |
| `CONTROL_TRUSTED_PROXIES` | `1` | Set by the deploy workflow |
| `CONTROL_OWNER_DATABASE_URL` | The owner user. **Never give it to the service**: the app won't start | Joe's password manager |

`PORT`, `CONTROL_HOST` and `NODE_ENV` are set by the host and the image. `CONTROL_DEV` must stay unset. A later part that needs another setting has to add it here and to [deploy.yml](../.github/workflows/deploy.yml).

## In order

Set these in your shell first:

```sh
PROJECT=...            # A new project for Control only
REGION=us-central1
REPO=joeflack4/multi-paas-control
```

### 1. Project (Joe)

The business organization and billing account come first ([hosting.md](hosting.md#setting-up-the-first-client), steps 1 and 2). Then, and set a budget alert in the console:

```sh
gcloud projects create $PROJECT --organization=ORGANIZATION_ID
gcloud billing projects link $PROJECT --billing-account=BILLING_ACCOUNT_ID
NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
```

### 2. Services and accounts (can be automated)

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

### 3. Let GitHub deploy without a key (can be automated)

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

### 4. Database (Joe)

Which database is not decided. A paid Neon project of its own fits as the app is now: its address works with `sslmode=verify-full`. Cloud SQL's usual connection from Cloud Run (a local socket) would be refused by that rule, so it needs more work first.

In the database's console: make a database `control`, owned by an owner user that may create users (`CREATEROLE`). Use the direct address, not the pooled one. Turn on backups or point-in-time restore. Keep the owner's address in your password manager.

### 5. Tables and the app's user (Joe, on his own computer)

From a fresh `main` with `npm ci` done. `read -rs` keeps the password out of the shell's history: paste `postgresql://OWNER:PASSWORD@HOST/control?sslmode=verify-full`.

```sh
read -rs CONTROL_OWNER_DATABASE_URL && export CONTROL_OWNER_DATABASE_URL
npm run control -- migrate
psql "$CONTROL_OWNER_DATABASE_URL&sslrootcert=system"    # sslrootcert=system is for psql only
# \password control_app      then \q
```

Give `control_app` a long random password from the password manager. Not tried: whether a hosted database accepts `\password`.

### 6. The two secrets (Joe)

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

### 7. The address (Joe decides)

Passkeys belong to this name, so changing it later ends them all. Either a domain of the business, or Cloud Run's own address:

```sh
ORIGIN=https://control-$NUMBER.$REGION.run.app
```

A domain of your own needs extra setup that isn't written here.

### 8. Repository variables (can be automated), then switch on (Joe)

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

### 9. First deploy (Joe)

```sh
gh workflow run deploy.yml --repo $REPO
```

### 10. Let yourself through the gate (Joe)

```sh
gcloud run services add-iam-policy-binding control --region=$REGION --project=$PROJECT \
  --member=serviceAccount:service-$NUMBER@gcp-sa-iap.iam.gserviceaccount.com --role=roles/run.invoker
gcloud iap web add-iam-policy-binding --resource-type=cloud-run --service=control --region=$REGION --project=$PROJECT \
  --member=user:YOUR_GOOGLE_ACCOUNT --role=roles/iap.httpsResourceAccessor
```

Use a Google account of the business organization, with two-step sign-in.

### 11. The first owner (Joe, on his own computer)

With `CONTROL_OWNER_DATABASE_URL` still set as in step 5:

```sh
CONTROL_ORIGIN=$ORIGIN npm run control -- setup-link
```

Open the link within 30 minutes and make a passkey. It works once. Then `unset CONTROL_OWNER_DATABASE_URL`. A lost passkey: the same with `recovery-link "<name>"`.

### 12. Check (Joe)

- In a private window, the address asks for Google's sign-in first, and another Google account is refused.
- Sign in with the passkey. The list of nodes opens.
- `npm run control -- check-record` says that all lines are as written.

## Each later version

If it has a new file in `migrations/`, run step 5's `npm run control -- migrate` first. Then step 9.

## Switching it off

From gentle to complete. None of these needs a deploy.

| To | Do |
|---|---|
| Stop new deploys | `gh variable set CONTROL_DEPLOY --repo $REPO --body off` |
| Stop anyone opening it from the internet | `gcloud run services update control --ingress=internal --region=$REGION --project=$PROJECT` (back: `--ingress=all`) |
| Cut it off from its data | In the database, as the owner: `ALTER ROLE control_app NOLOGIN;` then stop open connections or restart the database (back: `LOGIN`) |
| Remove the service | `gcloud run services delete control --region=$REGION --project=$PROJECT` |
| Remove everything | Export what you need, then `gcloud projects delete $PROJECT` and delete the database in its console |

If you think Control was broken into: cut it off the internet, then have each client's node switch the connection off (only the client can, at the node), and give every node a new key.

## Not known yet

- Whether any Google or database command above works as written: none was run.
- Which database, and its monthly cost. hosting.md guesses Control costs about as much as one quiet node.
- Whether Google's sign-in gate works with Google's own sign-in screen for Joe's account, or needs one set up by hand. It depends on the account being in the organization.
- Whether `CONTROL_TRUSTED_PROXIES=1` is right behind Cloud Run with the gate. If it's wrong, the limit on sign-in tries counts the wrong address.
- How the database is backed up elsewhere, and a tried restore.
- The service sleeps when nobody uses it (`--min-instances 0`). Work on a timer, such as future alerts, needs something else then.
