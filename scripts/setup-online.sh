#!/usr/bin/env bash
# Sets up what the three services need in Google Cloud and on GitHub, once. For the owner of the accounts.
#   scripts/setup-online.sh --dry-run     # Shows each change, and makes none
#   scripts/setup-online.sh
#   scripts/setup-online.sh --undo-help   # How to switch everything off
# It asks for nothing secret, and makes no secret value: it makes empty secrets, to be filled from files (docs/going-online.md).
# Running it again changes only what is missing. A name that is a repository variable already is taken from there.
set -euo pipefail

usage() { echo "Usage: scripts/setup-online.sh [--dry-run | --undo-help]"; }
DRY=""
UNDO=""
case "${1:-}" in
  --dry-run) DRY=1 ;;
  --undo-help) UNDO=1 ;;
  "") ;;
  *) usage >&2; exit 2 ;;
esac
[ $# -le 1 ] || { usage >&2; exit 2; }

REPO=joeflack4/multi-paas-control
# The repository variable, or the default. The deploy workflow reads the variables, so no name is written down twice
setting() {
  local value
  value="$(gh variable get "$1" --repo "$REPO" 2>/dev/null || true)"
  printf '%s' "${value:-$2}"
}
P="$(setting CONTROL_GCP_PROJECT_ID "${CONTROL_GCP_PROJECT_ID:-}")"
[ -n "$P" ] || { echo "Say which Google project: set the repository variable CONTROL_GCP_PROJECT_ID, or the same name in your shell" >&2; exit 1; }
REGION="$(setting CONTROL_GCP_REGION us-central1)"
SERVICE="$(setting CONTROL_SERVICE multipaas-control)"
INTAKE_SERVICE="$(setting CONTROL_INTAKE_SERVICE multipaas-control-intake)"
DEMO_SERVICE="$(setting CONTROL_DEMO_SERVICE multipaas-control-demo-nodes)"
IMAGES="$(setting CONTROL_IMAGE_REPOSITORY multipaas-control)"
S_DB="$(setting CONTROL_SECRET_DATABASE_URL multipaas-control-database-url)"
S_INTAKE="$(setting CONTROL_SECRET_INTAKE_DATABASE_URL multipaas-control-intake-database-url)"
S_KEY="$(setting CONTROL_SECRET_KEY multipaas-control-key-encryption-key)"
S_EVENTS="$(setting CONTROL_SECRET_DEMO_EVENT_KEYS multipaas-control-demo-event-keys)"
POOL=github
PROVIDER=multipaas-control-github
account() { echo "$1@$P.iam.gserviceaccount.com"; }
RUNTIME_SA="$(setting CONTROL_GCP_RUNTIME_SA "$(account multipaas-control-runtime)")"
# Google allows 30 characters in an account's name: "multipaas-control-intake-runtime" is too long
INTAKE_SA="$(setting CONTROL_GCP_INTAKE_RUNTIME_SA "$(account multipaas-control-intake-rt)")"
DEMO_SA="$(setting CONTROL_GCP_DEMO_RUNTIME_SA "$(account multipaas-control-demo-runtime)")"
DEPLOYER_SA="$(setting CONTROL_GCP_DEPLOYER_SA "$(account multipaas-control-deployer)")"

if [ -n "$UNDO" ]; then
  cat <<TEXT
Switching it off, from gentle to complete. None of these needs a deploy.

No new deploys:
  gh variable set CONTROL_DEPLOY --repo $REPO --body off
Nobody can reach it from the internet (back: --ingress=all):
  gcloud run services update $SERVICE --ingress=internal --region=$REGION --project=$P
  gcloud run services update $INTAKE_SERVICE --ingress=internal --region=$REGION --project=$P
  gcloud run services update $DEMO_SERVICE --ingress=internal --region=$REGION --project=$P
Cut Control off from its data (in Neon's SQL editor, as the owner; then restart the endpoint in the console. Back: LOGIN):
  ALTER ROLE control_app NOLOGIN; ALTER ROLE control_intake NOLOGIN;
Remove the three services:
  gcloud run services delete $SERVICE --region=$REGION --project=$P
  gcloud run services delete $INTAKE_SERVICE --region=$REGION --project=$P
  gcloud run services delete $DEMO_SERVICE --region=$REGION --project=$P
Remove the rest. The project is shared with other apps: delete these one by one, never the project or the pool "$POOL":
  gcloud iam workload-identity-pools providers delete $PROVIDER --workload-identity-pool=$POOL --location=global --project=$P
  gcloud secrets delete $S_DB --project=$P
  gcloud secrets delete $S_INTAKE --project=$P
  gcloud secrets delete $S_KEY --project=$P
  gcloud secrets delete $S_EVENTS --project=$P
  gcloud artifacts repositories delete $IMAGES --location=$REGION --project=$P
  gcloud iam service-accounts delete $DEPLOYER_SA --project=$P
  gcloud iam service-accounts delete $RUNTIME_SA --project=$P
  gcloud iam service-accounts delete $INTAKE_SA --project=$P
  gcloud iam service-accounts delete $DEMO_SA --project=$P
And the database: npx neonctl projects list, then npx neonctl projects delete <id>
TEXT
  exit 0
fi

# A missing sign-in would otherwise look like "everything is missing"
NUMBER="$(gcloud projects describe "$P" --format='value(projectNumber)')"
REPO_ID="$(gh api "repos/$REPO" --jq .id)"

CHANGES=0
run() {
  CHANGES=$((CHANGES + 1))
  if [ -n "$DRY" ]; then echo "would run: $*"; else echo "run: $*"; "$@" > /dev/null; fi
}
exists() { "$@" > /dev/null 2>&1; }
# grant ROLE MEMBER "GCLOUD GROUP" NAME [FLAGS]: only if it isn't there
grant() {
  local role="$1" member="$2" group="$3" policy
  shift 3
  # shellcheck disable=SC2086
  policy="$(gcloud $group get-iam-policy "$@" --project "$P" --format=json 2>/dev/null || echo '{}')"
  if jq -e --arg r "$role" --arg m "$member" 'any(.bindings[]?; .role == $r and (.members | index($m)) != null)' > /dev/null <<<"$policy"; then return 0; fi
  # shellcheck disable=SC2086
  run gcloud $group add-iam-policy-binding "$@" --member "$member" --role "$role" --project "$P"
}

ENABLED="$(gcloud services list --enabled --project "$P" --format='value(config.name)')"
for api in run artifactregistry secretmanager iam iamcredentials sts; do
  grep -qx "$api.googleapis.com" <<<"$ENABLED" || run gcloud services enable "$api.googleapis.com" --project "$P"
done

NEW_ACCOUNT=""
identity() { # email, words
  exists gcloud iam service-accounts describe "$1" --project "$P" && return 0
  run gcloud iam service-accounts create "${1%@*}" --display-name "$2" --project "$P"
  NEW_ACCOUNT=1
}
identity "$RUNTIME_SA" "MultiPaaS Control"
identity "$INTAKE_SA" "MultiPaaS Control intake"
identity "$DEMO_SA" "MultiPaaS Control demo nodes"
identity "$DEPLOYER_SA" "MultiPaaS Control deploys from GitHub"
# A new account takes a moment to be known everywhere
if [ -n "$NEW_ACCOUNT" ] && [ -z "$DRY" ]; then sleep 20; fi

exists gcloud artifacts repositories describe "$IMAGES" --location "$REGION" --project "$P" ||
  run gcloud artifacts repositories create "$IMAGES" --repository-format=docker --location "$REGION" --project "$P"

# Empty secrets. Each identity may read only what it needs: the intake its one address, and no other identity that one
secret() { # name, who may read it
  exists gcloud secrets describe "$1" --project "$P" || run gcloud secrets create "$1" --replication-policy=automatic --project "$P"
  grant roles/secretmanager.secretAccessor "serviceAccount:$2" secrets "$1"
}
secret "$S_DB" "$RUNTIME_SA"
secret "$S_INTAKE" "$INTAKE_SA"
secret "$S_KEY" "$RUNTIME_SA"
secret "$S_EVENTS" "$DEMO_SA"

# The three services, with Google's "hello" page until the first deploy. Made here, by the owner, so that the deployer
# gets rights on these three only, and never the right to say who may open a service
service() { # name, identity, most instances, more flags
  local name="$1" sa="$2" most="$3"
  shift 3
  exists gcloud run services describe "$name" --region "$REGION" --project "$P" ||
    run gcloud run deploy "$name" --image us-docker.pkg.dev/cloudrun/container/hello --service-account "$sa" \
      --no-allow-unauthenticated --min-instances 0 --max-instances "$most" --memory 512Mi "$@" --region "$REGION" --project "$P" --quiet
  # Open to the internet: the app's passkey sign-in and the signed passes are the gate
  grant roles/run.invoker allUsers "run services" "$name" --region "$REGION"
  grant roles/run.developer "serviceAccount:$DEPLOYER_SA" "run services" "$name" --region "$REGION"
}
service "$SERVICE" "$RUNTIME_SA" 1
service "$INTAKE_SERVICE" "$INTAKE_SA" 2 --concurrency 20
service "$DEMO_SERVICE" "$DEMO_SA" 1

grant roles/artifactregistry.writer "serviceAccount:$DEPLOYER_SA" "artifacts repositories" "$IMAGES" --location "$REGION"
grant roles/iam.serviceAccountUser "serviceAccount:$DEPLOYER_SA" "iam service-accounts" "$RUNTIME_SA"
grant roles/iam.serviceAccountUser "serviceAccount:$DEPLOYER_SA" "iam service-accounts" "$INTAKE_SA"
grant roles/iam.serviceAccountUser "serviceAccount:$DEPLOYER_SA" "iam service-accounts" "$DEMO_SA"

# GitHub signs in without a key. Only this repository (by its number), only main, only started by hand, and only the
# deploy workflow: another workflow of this repository gets nothing
exists gcloud iam workload-identity-pools describe "$POOL" --location=global --project "$P" ||
  run gcloud iam workload-identity-pools create "$POOL" --location=global --project "$P"
CONDITION="assertion.repository_id == '$REPO_ID' && assertion.ref == 'refs/heads/main' && assertion.event_name == 'workflow_dispatch' && assertion.workflow_ref == '$REPO/.github/workflows/deploy.yml@refs/heads/main'"
# The repository's number goes into a claim of this provider's own name. The pool is shared: another provider's
# sign-in can't match the grant below, as it doesn't set that claim
MAPPING="google.subject=assertion.sub,attribute.control_repository_id=assertion.repository_id"
FOUND="$(gcloud iam workload-identity-pools providers describe "$PROVIDER" --workload-identity-pool="$POOL" --location=global --project "$P" --format='value(attributeCondition)' 2>/dev/null || true)"
if [ -z "$FOUND" ]; then
  run gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" --workload-identity-pool="$POOL" --location=global --project "$P" \
    --issuer-uri=https://token.actions.githubusercontent.com/ --attribute-mapping="$MAPPING" --attribute-condition="$CONDITION"
elif [ "$FOUND" != "$CONDITION" ]; then
  echo "The provider $PROVIDER lets in something else than expected. Look at it, and delete it to have it made again:" >&2
  echo "  is:       $FOUND" >&2
  echo "  expected: $CONDITION" >&2
  exit 1
fi
grant roles/iam.workloadIdentityUser "principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/$POOL/attribute.control_repository_id/$REPO_ID" \
  "iam service-accounts" "$DEPLOYER_SA"

# Repository variables. One that is there is left as it is
variable() {
  local found
  found="$(gh variable get "$1" --repo "$REPO" 2>/dev/null || true)"
  if [ -z "$found" ]; then run gh variable set "$1" --repo "$REPO" --body "$2"
  elif [ "$found" != "$2" ]; then echo "note: $1 is '$found', not '$2'. Left as it is"
  fi
}
variable CONTROL_GCP_PROJECT_ID "$P"
variable CONTROL_GCP_REGION "$REGION"
variable CONTROL_GCP_WIF_PROVIDER "projects/$NUMBER/locations/global/workloadIdentityPools/$POOL/providers/$PROVIDER"
variable CONTROL_GCP_DEPLOYER_SA "$DEPLOYER_SA"
variable CONTROL_GCP_RUNTIME_SA "$RUNTIME_SA"
variable CONTROL_GCP_INTAKE_RUNTIME_SA "$INTAKE_SA"
variable CONTROL_GCP_DEMO_RUNTIME_SA "$DEMO_SA"
variable CONTROL_SERVICE "$SERVICE"
variable CONTROL_INTAKE_SERVICE "$INTAKE_SERVICE"
variable CONTROL_DEMO_SERVICE "$DEMO_SERVICE"
variable CONTROL_IMAGE_REPOSITORY "$IMAGES"
variable CONTROL_SECRET_DATABASE_URL "$S_DB"
variable CONTROL_SECRET_INTAKE_DATABASE_URL "$S_INTAKE"
variable CONTROL_SECRET_KEY "$S_KEY"
variable CONTROL_SECRET_DEMO_EVENT_KEYS "$S_EVENTS"
# Cloud Run's address that is known before the first deploy. Passkeys belong to it
variable CONTROL_ORIGIN "https://$SERVICE-$NUMBER.$REGION.run.app"
variable CONTROL_INTAKE_URL "https://$INTAKE_SERVICE-$NUMBER.$REGION.run.app"
variable CONTROL_DEMO_URL "https://$DEMO_SERVICE-$NUMBER.$REGION.run.app"

if [ "$CHANGES" = 0 ]; then echo "Everything is there already."
elif [ -n "$DRY" ]; then echo "Nothing was changed. $CHANGES changes would be made."
else echo "Done: $CHANGES changes. Next: the database and the secrets (docs/going-online.md)."
fi
